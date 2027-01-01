import {workspaceFetch} from '../studio-connectivity.js';
// Local-first IndexedDB store and revision-based sync client for student
// assignment_response_blobs (canonical writtenSubmission, videoSubmission,
// studentTimedComment, and published teacher feedback).
import {createIndexedClassStorage,classSyncChannelName} from './workspace-store.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  createPendingMediaResolver,
  subscribePendingMediaSync,
  isLocalMediaId
} from '../local-media.js';
import {reportActivity} from '../background-activity.js';
import {
  createStableOperationId,
  isValidRevision,
  extractReviewContent,
  computeQueuedRevisionLink,
  advanceRevisionedQueue,
  detectLostAcknowledgement,
  partitionConflictedChain,
  preservedReviewError,
  resolveQueuedEntryMedia,
  releaseMediaAttachmentIfUnused,
  recoverStudioMediaIntents
} from './local-first-sync.js';

const API_PREFIX='/api/classes-data/student/responses';
const stableId=createStableOperationId;

async function apiJson(fetchImpl,path,options={}){
  const res=await fetchImpl(path,{
    credentials:'same-origin',
    cache:'no-store',
    ...options,
    headers:{'Content-Type':'application/json',...(options.headers||{})}
  });
  const body=await res.json().catch(()=>({}));
  if(!res.ok){
    const errObj=body?.error&&typeof body.error==='object'?body.error:{message:body?.error||'Request failed'};
    throw Object.assign(new Error(errObj.message||'Student response request failed'),errObj,{status:res.status});
  }
  return body;
}

export function createStudentResponseTransport({fetchImpl=workspaceFetch}={}){
  return {
    async readRevisions(classId=null,{knownRevision=null}={}){
      const query=classId?'?class_id='+encodeURIComponent(classId):
        '?known_revision='+ (Number.isSafeInteger(knownRevision)&&knownRevision>=0?knownRevision:-1);
      const data=await apiJson(fetchImpl,API_PREFIX+'/revisions'+query,{method:'GET'});
      if(data?.unchanged===true&&Number.isSafeInteger(data.sync_revision)&&data.sync_revision===knownRevision){
        const list=[];
        list.sync_revision=data.sync_revision;
        list.unchanged=true;
        return list;
      }
      if(!Array.isArray(data?.responses))throw Error('Invalid student response revision list');
      const list=data.responses;
      if(Number.isSafeInteger(data.sync_revision)&&data.sync_revision>=0)list.sync_revision=data.sync_revision;
      return list;
    },
    async readResponse(assignmentId){
      const data=await apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignmentId),{method:'GET'});
      return data?.response||null;
    },
    async markStarted({assignment_id,class_id,assignment_version}){
      const data=await apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignment_id)+'/start',{
        method:'POST',
        body:JSON.stringify({class_id,assignment_version})
      });
      return data?.response||null;
    },
    async saveResponse(assignmentId,payload){
      return apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignmentId),{
        method:'POST',
        body:JSON.stringify(payload)
      });
    }
  };
}

function resolveStudentStoreConfig(options){
  const loc=globalThis.location;
  const origin=options.origin||(loc&&loc.origin)||'http://localhost';
  const defaultChannelFactory=typeof globalThis.BroadcastChannel==='function'
    ?name=>new globalThis.BroadcastChannel(name):null;
  return {
    accountId:options.accountId,
    origin,
    storage:options.storage,
    transport:options.transport||createStudentResponseTransport(),
    resolveMedia:options.resolveMedia??null,
    mediaStorage:options.mediaStorage??null,
    mediaSession:options.mediaSession??null,
    eventTarget:options.eventTarget===undefined?globalThis.window:options.eventTarget,
    online:options.online||(()=>(globalThis.navigator?globalThis.navigator.onLine!==false:true)),
    autoFlush:options.autoFlush===undefined?true:Boolean(options.autoFlush),
    channelFactory:options.channelFactory===undefined?defaultChannelFactory:options.channelFactory
  };
}

function openStudentResponseChannel(channelFactory,namespace,isClosed,emitLocal){
  try{
    const channel=channelFactory?channelFactory(classSyncChannelName(namespace)):null;
    if(channel&&channel.unref)channel.unref();
    if(channel){
      channel.onmessage=event=>{
        if(isClosed()||!event||!event.data||event.data.type!=='student-responses-changed')return;
        emitLocal({...event.data,source:'broadcast'});
      };
    }
    return channel;
  }catch{return null;}
}

export function createStudentResponseStore(options={}){
  const {
    accountId,origin,storage,transport,resolveMedia,
    mediaStorage,mediaSession,eventTarget,online,autoFlush,channelFactory
  }=resolveStudentStoreConfig(options);
  const ownerId=String(accountId);
  const namespace={environment:'student-responses',origin,accountId:ownerId,fixture:'response-blobs',schema:3};
  const db=storage||createIndexedClassStorage(namespace);
  const startedInSession=new Set();
  const listeners=new Set();
  const inFlightFlushes=new Map();
  const rescheduleFlushes=new Set();
  let syncTail=Promise.resolve(),closed=false;
  let mediaSyncSub=null;

  const activeMediaSession=()=>mediaSession||(mediaStorage?mediaStorage.mediaSession:null);
  const activeMediaResolver=typeof resolveMedia==='function'
    ? resolveMedia
    : (mediaSession||mediaStorage)
      ? createPendingMediaResolver({
          storage:mediaStorage,
          session:mediaSession,
          owner:ownerId,
          eventTarget,
          missingJobMessage:'Local video upload job is unavailable. Re-record or re-upload the video.'
        })
      : null;

  const emitLocal=detail=>{
    for(const listener of [...listeners]){
      try{listener(detail);}catch(error){console.warn('Student response sync listener:',(error&&error.message)||error);}
    }
  };
  const emitChange=detail=>{
    if(closed)return;
    const payload={type:'student-responses-changed',...detail};
    emitLocal({...payload,source:'local'});
    try{if(channel&&channel.postMessage)channel.postMessage(payload);}catch{/* ignore */}
  };
  const channel=openStudentResponseChannel(channelFactory,namespace,()=>closed,emitLocal);

  const reportSubmissionActivity=(requestId,status,title,message)=>{
    if(!requestId||!globalThis.indexedDB)return;
    void reportActivity(ownerId,{
      id:'student-submission:'+String(requestId),
      status,
      title:title||'Student submission',
      message
    });
  };

  async function readRecord(assignmentId){
    if(db.readClass)return db.readClass(assignmentId);
    const all=await db.readAll();
    return all.classes?.[assignmentId]||null;
  }

  async function writeRecord(assignmentId,updater){
    return db.updateClass(assignmentId,updater);
  }

  function acceptRefresh(prev,remote,baseline){
    if(closed)return prev;
    const current=prev?.server;
    if(current&&(
      current.student_revision>remote.student_revision||
      current.teacher_revision>remote.teacher_revision||
      (current.assignment_version!==remote.assignment_version&&current.assignment_version!==baseline?.assignment_version)
    ))return prev;
    return {...(prev||{}),server:remote,pending_start:remote.started_at?null:(prev?.pending_start??null)};
  }

  async function flushPendingStart(assignmentId){
    const record=await readRecord(assignmentId);
    const pending=record?.pending_start;
    if(!pending||!pending.class_id||!pending.assignment_version)return {flushed:false,record};
    if(record?.server?.started_at){
      const updated=await writeRecord(assignmentId,prev=>({...(prev||{}),pending_start:null}));
      return {flushed:false,record:updated};
    }
    try{
      const row=await transport.markStarted({
        assignment_id:assignmentId,
        class_id:pending.class_id,
        assignment_version:pending.assignment_version
      });
      const updated=await writeRecord(assignmentId,prev=>({
        ...(prev||{}),
        server:row?{...(prev?.server||{}),...row}:(prev?.server||null),
        pending_start:null
      }));
      return {flushed:Boolean(row),record:updated};
    }catch(error){
      // Clear permanently rejected starts (e.g. version mismatch, closed window,
      // or ineligible student) while preserving any local drafts.
      if(error?.status&&error.status<500){
        const updated=await writeRecord(assignmentId,prev=>({...(prev||{}),pending_start:null}));
        return {flushed:false,rejected:true,error,record:updated};
      }
      throw error;
    }
  }

  function formatPreservedReviewError(error){
    const err=error||{};
    return {
      code:err.code||null,
      status:err.status||409,
      message:err.message||'Submission could not be synchronized.'
    };
  }

  function buildPreservedReview(item,patchToSend,error){
    const p=patchToSend||{};
    const comment=p.appendComment||p.updateComment||null;
    const fallbackKind=p.submitQuiz===true?'Quiz submission':(p.quizAnswer?'Quiz answer':'Submission edit');
    const extracted=extractReviewContent(comment,fallbackKind);
    const body=extracted.body||(p.quizAnswer&&p.quizAnswer.textAnswer)||null;
    const optional={};
    if(body)optional.body=body;
    if(extracted.assetId)optional.assetId=extracted.assetId;
    if(extracted.localAssetId)optional.localAssetId=extracted.localAssetId;
    if(item.media_job_id)optional.jobId=item.media_job_id;
    if(item.media_attachment)optional.media_attachment=structuredClone(item.media_attachment);
    if(p.recordingSource)optional.recording_source=p.recordingSource;
    return {
      type:'patch_rejected',
      kind:extracted.kind,
      ...optional,
      client_request_id:item.client_request_id,
      class_id:item.class_id,
      assignment_version:item.assignment_version,
      expected_student_revision:isValidRevision(item.expected_student_revision)?item.expected_student_revision:null,
      depends_on_request_id:item.depends_on_request_id||null,
      patch:patchToSend,
      error:formatPreservedReviewError(error),
      failed_at:Date.now()
    };
  }

  function submissionTitle(patch){
    if(patch?.submitQuiz)return 'Quiz submission';
    if(patch?.quizAnswer)return 'Quiz answer';
    const comment=patch?.appendComment||patch?.updateComment||null;
    if(comment?.purpose==='videoSubmission')return 'Video submission';
    if(comment?.purpose==='writtenSubmission')return 'Written submission';
    return 'Student submission';
  }

  function advanceQueuedPatch(prev,acknowledgedRequestId,nextBaseRevision){
    const {changed,queue}=advanceRevisionedQueue(
      prev?.pending_patches,
      acknowledgedRequestId,
      nextBaseRevision,
      {revisionField:'expected_student_revision'}
    );
    return changed?{...(prev||{}),pending_patches:queue}:prev;
  }

  function mergeSavedReceipt(prev,receipt,extra={},requestId=null){
    return {
      ...(prev||{}),
      server:{
        ...(prev?.server||{}),
        assignment_id:receipt.assignment_id,
        class_id:receipt.class_id,
        assignment_version:receipt.assignment_version,
        started_at:receipt.started_at,
        submitted_at:receipt.submitted_at,
        student_revision:receipt.student_revision,
        ...(receipt.last_student_request_id||requestId
          ?{last_student_request_id:receipt.last_student_request_id||requestId}
          :{}),
        locked:receipt.locked,
        submitted_data:receipt.submitted_data,
        ...(receipt.quiz_correctness?{quiz_correctness:receipt.quiz_correctness}:{})
      },
      pending_start:null,
      ...extra
    };
  }

  function pendingVideoAsset(patch){
    const comment=patch?.appendComment||patch?.updateComment||null;
    const video=Array.isArray(comment?.content?.videos)?comment.content.videos[0]:null;
    return video&&typeof video.assetId==='string'&&isLocalMediaId(video.assetId)?video:null;
  }

  function attachmentStillReferenced(record,attachmentToken,excludeRequestId=null){
    if(!attachmentToken||!record)return false;
    const pending=(record.pending_patches||[]).some(item=>
      item?.client_request_id!==excludeRequestId&&
      item?.media_attachment?.attachmentToken===attachmentToken
    );
    if(pending)return true;
    return (record.review||[]).some(item=>
      item?.client_request_id!==excludeRequestId&&
      item?.media_attachment?.attachmentToken===attachmentToken
    );
  }

  async function releaseSubmissionAttachment(assignmentId,attachment,excludeRequestId=null){
    await releaseMediaAttachmentIfUnused({
      session:activeMediaSession(),
      ownerId,
      attachment,
      defaultTarget:{accountId:ownerId,kind:'student-submission',id:assignmentId},
      isStillReferenced:async token=>{
        const all=(await db.readAll()).classes||{};
        return Object.values(all).some(rec=>attachmentStillReferenced(rec,token,excludeRequestId));
      }
    });
  }

  function matchExistingQueuedOrCommitted(prev,client_request_id,patch){
    const prevQueue=Array.isArray(prev&&prev.pending_patches)?prev.pending_patches:[];
    const isQuizSubmit=Boolean(patch&&patch.submitQuiz===true);
    const dupPending=prevQueue.find(item=>
      item&&(item.client_request_id===client_request_id||(isQuizSubmit&&item.patch&&item.patch.submitQuiz===true))
    );
    if(dupPending)return {kind:'pending',item:dupPending};
    const server=prev&&prev.server;
    const appendId=patch&&patch.appendComment?patch.appendComment.id:null;
    const submittedComments=(server&&server.submitted_data&&server.submitted_data.comments)||[];
    if(server&&(
      server.last_student_request_id===client_request_id||
      (isQuizSubmit&&server.submitted_at!=null)||
      (appendId&&submittedComments.some(c=>c&&c.id===appendId))
    )){
      return {kind:'committed',server};
    }
    const dupReview=((prev&&prev.review)||[]).find(item=>item&&item.client_request_id===client_request_id);
    if(dupReview)return {kind:'review',item:dupReview};
    return null;
  }

  async function queuePendingPatch({
    assignment_id,
    class_id,
    assignment_version,
    client_request_id,
    patch,
    media_job_id=null,
    media_attachment=null,
    expected_student_revision=null,
    depends_on_request_id=null,
    attempted=false
  }){
    let persistedExpected=null;
    let persistedDependsOn=null;
    let existingItem=null;
    let preservedItem=null;
    let alreadyCommitted=null;
    await writeRecord(assignment_id,prev=>{
      const match=matchExistingQueuedOrCommitted(prev,client_request_id,patch);
      if(match){
        if(match.kind==='pending')existingItem=match.item;
        else if(match.kind==='committed')alreadyCommitted=match.server;
        else preservedItem=match.item;
        return prev;
      }
      const prevQueue=Array.isArray(prev&&prev.pending_patches)?prev.pending_patches:[];
      const server=prev&&prev.server;
      const linked=computeQueuedRevisionLink({
        queue:prevQueue,
        expectedRevision:expected_student_revision,
        serverRevision:server?server.student_revision:undefined,
        dependsOnRequestId:depends_on_request_id
      });
      persistedDependsOn=linked.dependsOnRequestId;
      persistedExpected=linked.expectedRevision;
      return {
        ...(prev||{}),
        pending_patches:[...prevQueue,{
          client_request_id,
          class_id,
          assignment_version,
          expected_student_revision:persistedExpected,
          depends_on_request_id:persistedDependsOn,
          attempted:Boolean(attempted),
          sync_state:'local_saved',
          sync_error:null,
          patch,
          media_job_id,
          ...(media_attachment?{media_attachment}:{}),
          queued_at:Date.now()
        }]
      };
    });
    if(alreadyCommitted){
      if(media_attachment){
        await releaseSubmissionAttachment(assignment_id,media_attachment,client_request_id);
      }
      return alreadyCommitted;
    }
    if(preservedItem)throw preservedReviewError(preservedItem);
    if(existingItem){
      return {
        queued:true,
        local_saved:true,
        deduped:true,
        assignment_id,
        class_id:existingItem.class_id||class_id,
        assignment_version:existingItem.assignment_version||assignment_version,
        client_request_id:existingItem.client_request_id,
        expected_student_revision:existingItem.expected_student_revision??null,
        depends_on_request_id:existingItem.depends_on_request_id??null,
        patch:existingItem.patch||patch,
        media_job_id:existingItem.media_job_id??media_job_id
      };
    }
    reportSubmissionActivity(
      client_request_id,
      online()?'queued':'waiting',
      submissionTitle(patch),
      online()?'Saved on this device. Synchronizing…':'Saved on this device. Will synchronize when online.'
    );
    emitChange({assignmentIds:[assignment_id],reason:'queued'});
    return {
      queued:true,
      local_saved:true,
      assignment_id,
      class_id,
      assignment_version,
      client_request_id,
      expected_student_revision:persistedExpected,
      depends_on_request_id:persistedDependsOn,
      patch,
      media_job_id
    };
  }

  async function updateHeadSyncState(assignmentId,requestId,syncState,syncError=null){
    let changed=false;
    await writeRecord(assignmentId,prev=>{
      const list=Array.isArray(prev?.pending_patches)?[...prev.pending_patches]:[];
      if(!list.length||list[0]?.client_request_id!==requestId)return prev;
      const cur=list[0];
      const sameState=cur.sync_state===syncState;
      const sameErr=JSON.stringify(cur.sync_error||null)===JSON.stringify(syncError||null);
      if(sameState&&sameErr)return prev;
      changed=true;
      list[0]={...cur,sync_state:syncState,sync_error:syncError};
      return {...(prev||{}),pending_patches:list};
    });
    if(changed)emitChange({assignmentIds:[assignmentId],reason:'status'});
  }

  async function pauseRejectedChain(assignmentId,headItem,headPatch,error){
    const newlyPreserved=[];
    await writeRecord(assignmentId,prev=>{
      const {preserved,remaining}=partitionConflictedChain(
        prev?.pending_patches,
        headItem.client_request_id,
        error,
        (item,itemErr,isHead)=>buildPreservedReview(item,isHead?headPatch:item.patch,itemErr)
      );
      if(!preserved.length)return prev;
      newlyPreserved.push(...preserved);
      return {
        ...(prev||{}),
        pending_patches:remaining,
        review:[...(prev?.review||[]),...preserved]
      };
    });
    for(const preserved of newlyPreserved){
      reportSubmissionActivity(
        preserved.client_request_id,
        'warning',
        preserved.kind||'Student submission',
        'Preserved for review: '+(preserved.error?.message||'Could not synchronize.')
      );
    }
    return newlyPreserved.map((preserved,idx)=>({
      assignment_id:assignmentId,
      error:idx===0?error:Object.assign(new Error(preserved.error.message),preserved.error),
      preserved
    }));
  }

  async function resolveQueuedMedia(assignmentId,next){
    let patchToSend=next.patch;
    if(activeMediaResolver){
      const resolved=await resolveQueuedEntryMedia({
        resolver:activeMediaResolver,
        entry:patchToSend,
        onResolved:async nextPatch=>{
          await writeRecord(assignmentId,prev=>{
            const list=Array.isArray(prev?.pending_patches)?[...prev.pending_patches]:[];
            if(list[0]?.client_request_id===next.client_request_id){
              list[0]={...list[0],patch:nextPatch};
            }
            return {...(prev||{}),pending_patches:list};
          });
        }
      });
      return {ready:resolved.ready,status:resolved.status,patch:resolved.entry,failure:resolved.failure};
    }
    const localVideo=pendingVideoAsset(patchToSend);
    if(localVideo){
      if(typeof activeMediaResolver!=='function'){
        return {
          ready:false,
          status:'unavailable',
          failure:{code:'MEDIA_UNAVAILABLE',message:'Local media resolver is unavailable.',recoverable:true}
        };
      }
      let resolvedAssetId;
      try{
        resolvedAssetId=await activeMediaResolver({
          jobId:next.media_job_id||null,
          localAssetId:localVideo.assetId
        });
      }catch(error){
        return {
          ready:false,
          status:'failed',
          failure:{code:error?.code||'MEDIA_UPLOAD_FAILED',message:error?.message||'Video upload failed.',recoverable:true}
        };
      }
      if(!resolvedAssetId||isLocalMediaId(String(resolvedAssetId))){
        return {ready:false,status:'uploading',failure:null};
      }
      patchToSend=structuredClone(patchToSend);
      const targetVideo=pendingVideoAsset(patchToSend);
      if(targetVideo)targetVideo.assetId=resolvedAssetId;
      await writeRecord(assignmentId,prev=>{
        const list=Array.isArray(prev?.pending_patches)?[...prev.pending_patches]:[];
        if(list[0]?.client_request_id===next.client_request_id){
          list[0]={...list[0],patch:patchToSend};
        }
        return {...(prev||{}),pending_patches:list};
      });
    }
    return {ready:true,status:'ready',patch:patchToSend};
  }

  function queuedServerState(record) {
    const serverRev=isValidRevision(record?.server?.student_revision)?record.server.student_revision:0;
    const serverLastReq=typeof record?.server?.last_student_request_id==='string'&&record.server.last_student_request_id
      ?record.server.last_student_request_id
      :null;
    return {serverRev,serverLastReq};
  }

  async function markPatchAttempted(assignmentId,next) {
    if(!next.attempted){
      await writeRecord(assignmentId,prev=>{
        const list=Array.isArray(prev?.pending_patches)?[...prev.pending_patches]:[];
        if(list[0]?.client_request_id===next.client_request_id){
          list[0]={...list[0],attempted:true};
        }
        return {...(prev||{}),pending_patches:list};
      });
    }
  }

  async function checkQueuedHeadPreconditions(assignmentId,next,record,rejected){
    if(next.depends_on_request_id||!isValidRevision(next.expected_student_revision)){
      const err=Object.assign(
        new Error('An offline submission is missing its base revision and was preserved for manual review.'),
        {code:'MISSING_BASE_REVISION',status:409}
      );
      rejected.push(...await pauseRejectedChain(assignmentId,next,next.patch,err));
      return {action:'continue',flushed:false};
    }
    const {serverRev,serverLastReq}=queuedServerState(record);
    const ackCheck=detectLostAcknowledgement({
      serverLastRequestId:serverLastReq,
      clientRequestId:next.client_request_id,
      serverRevision:serverRev,
      expectedRevision:next.expected_student_revision,
      attempted:next.attempted
    });
    if(ackCheck.alreadyCommitted){
      await writeRecord(assignmentId,prev=>advanceQueuedPatch(prev,next.client_request_id,serverRev));
      if(next.media_attachment)await releaseSubmissionAttachment(assignmentId,next.media_attachment,next.client_request_id);
      reportSubmissionActivity(next.client_request_id,'success',submissionTitle(next.patch),'Submitted successfully.');
      return {action:'continue',flushed:true};
    }
    if(ackCheck.revisionMismatch){
      const err=Object.assign(
        new Error('A newer submission was saved from another device or tab. Your local draft is preserved.'),
        {code:'REVISION_CONFLICT',status:409,student_revision:serverRev}
      );
      rejected.push(...await pauseRejectedChain(assignmentId,next,next.patch,err));
      return {action:'continue',flushed:false};
    }
    return {action:'proceed',flushed:false};
  }

  async function resolveReadyPatchForSend(assignmentId,next){
    const mediaResult=await resolveQueuedMedia(assignmentId,next);
    if(!mediaResult.ready){
      if(mediaResult.status==='failed'||mediaResult.status==='unavailable'){
        const errInfo=mediaResult.failure||{code:'MEDIA_UPLOAD_FAILED',message:'Media synchronization failed.',recoverable:true};
        await updateHeadSyncState(assignmentId,next.client_request_id,'failed',errInfo);
        reportSubmissionActivity(
          next.client_request_id,'error',submissionTitle(next.patch),
          errInfo.message||'Media upload failed. Your local recording is preserved.'
        );
      }else{
        await updateHeadSyncState(assignmentId,next.client_request_id,online()?'synchronizing':'local_saved',null);
      }
      return null;
    }
    if(!online()){
      await updateHeadSyncState(assignmentId,next.client_request_id,'local_saved',null);
      return null;
    }
    return mediaResult.patch;
  }

  async function flushPendingPatches(assignmentId){
    let flushed=false;
    const rejected=[];
    while(!closed){
      const record=await readRecord(assignmentId);
      const queue=Array.isArray(record&&record.pending_patches)?record.pending_patches:[];
      if(!queue.length)return {flushed,rejected};
      const next=queue[0];

      const pre=await checkQueuedHeadPreconditions(assignmentId,next,record,rejected);
      if(pre.action==='continue'){
        if(pre.flushed)flushed=true;
        continue;
      }

      const patchToSend=await resolveReadyPatchForSend(assignmentId,next);
      if(!patchToSend)return {flushed,rejected};
      await updateHeadSyncState(assignmentId,next.client_request_id,'synchronizing',null);
      await markPatchAttempted(assignmentId,next);
      const expected=next.expected_student_revision;
      try{
        const receipt=await transport.saveResponse(assignmentId,{
          class_id:next.class_id,
          assignment_version:next.assignment_version,
          expected_student_revision:expected,
          client_request_id:next.client_request_id,
          patch:patchToSend
        });
        await writeRecord(assignmentId,prev=>advanceQueuedPatch(
          mergeSavedReceipt(prev,receipt,{},next.client_request_id),
          next.client_request_id,
          receipt.student_revision
        ));
        if(next.media_attachment){
          await releaseSubmissionAttachment(assignmentId,next.media_attachment,next.client_request_id);
        }
        reportSubmissionActivity(next.client_request_id,'success',submissionTitle(patchToSend),'Submitted successfully.');
        flushed=true;
      }catch(error){
        // Attachments still uploading are transient: keep in queue for next sync.
        if(error?.code==='ATTACHMENT_NOT_READY'){
          await updateHeadSyncState(assignmentId,next.client_request_id,'synchronizing',null);
          return {flushed,rejected};
        }
        // 4xx rejection (including 409 conflicts/locks): never discard pending
        // student work; preserve it and any dependent queued patches in review[].
        if(error?.status&&error.status<500){
          rejected.push(...await pauseRejectedChain(assignmentId,next,patchToSend,error));
          continue;
        }
        // Offline or transient 5xx: preserve remaining patches for next sync.
        await updateHeadSyncState(assignmentId,next.client_request_id,'local_saved',null);
        return {flushed,rejected};
      }
    }
    return {flushed,rejected};
  }

  function flushAssignment(assignmentId){
    if(closed||!assignmentId)return Promise.resolve({flushed:false,rejected:[]});
    const existing=inFlightFlushes.get(assignmentId);
    if(existing){
      rescheduleFlushes.add(assignmentId);
      return existing;
    }
    const run=(async()=>{
      let flushed=false;
      const rejected=[];
      try{
        const record=await readRecord(assignmentId);
        if(record?.pending_start){
          try{
            const startRes=await flushPendingStart(assignmentId);
            if(startRes.flushed)flushed=true;
            else if(startRes.rejected){flushed=true;rejected.push({assignment_id:assignmentId,error:startRes.error});}
          }catch{}
        }
        const patchRes=await flushPendingPatches(assignmentId);
        if(patchRes.flushed)flushed=true;
        if(patchRes.rejected.length)rejected.push(...patchRes.rejected);
        if(flushed||rejected.length){
          emitChange({assignmentIds:[assignmentId],reason:'sync'});
        }
        return {flushed,rejected};
      }finally{
        inFlightFlushes.delete(assignmentId);
        if(!closed&&rescheduleFlushes.delete(assignmentId)){
          void flushAssignment(assignmentId).catch(()=>{});
        }
      }
    })();
    inFlightFlushes.set(assignmentId,run);
    return run;
  }

  function isIntentAlreadyRecorded(record,clientRequestId,intent){
    if(!record)return {onServer:false,queued:false};
    const server=record.server;
    const serverComments=(server&&server.submitted_data&&server.submitted_data.comments)||[];
    const onServer=Boolean(server&&(
      server.last_student_request_id===clientRequestId||
      (intent.mode!=='update'&&serverComments.some(c=>c&&c.id===intent.comment.id))
    ));
    const queued=(record.pending_patches||[]).some(p=>p&&p.client_request_id===clientRequestId)||
      (record.review||[]).some(r=>r&&r.client_request_id===clientRequestId);
    return {onServer,queued};
  }

  async function recoverSingleMediaIntent({attachmentToken,entry,intent,recoveredIds}){
    if(!intent.assignment_id||!intent.comment)return false;
    const assignmentId=String(intent.assignment_id);
    const clientRequestId=String(intent.client_request_id||entry.jobId||attachmentToken);
    const record=await readRecord(assignmentId);
    const state=isIntentAlreadyRecorded(record,clientRequestId,intent);
    const target={accountId:ownerId,kind:'student-submission',id:assignmentId};
    const mediaAttachment={target,attachmentToken,mediaId:entry.mediaId};
    if(state.onServer){
      await releaseSubmissionAttachment(assignmentId,mediaAttachment,clientRequestId);
      return false;
    }
    if(state.queued)return false;
    const payload={recordingSource:intent.recordingSource||'uploaded',attemptId:intent.attemptId??null};
    const patch=intent.mode==='update'
      ? {updateComment:intent.comment,...payload}
      : {appendComment:intent.comment,...payload};
    await queuePendingPatch({
      assignment_id:assignmentId,
      class_id:intent.class_id,
      assignment_version:intent.assignment_version||'v1',
      client_request_id:clientRequestId,
      patch,
      media_job_id:entry.jobId||clientRequestId,
      media_attachment:mediaAttachment,
      expected_student_revision:isValidRevision(intent.expected_student_revision)?intent.expected_student_revision:null,
      attempted:false
    });
    recoveredIds.add(assignmentId);
    return true;
  }

  async function recoverAcceptedMediaIntents(){
    if(closed)return {recovered:0,assignmentIds:[]};
    const recoveredIds=new Set();
    const recovered=await recoverStudioMediaIntents({
      session:activeMediaSession(),
      ownerId,
      intentType:'student-submission',
      onIntent:({attachmentToken,entry,intent})=>recoverSingleMediaIntent({attachmentToken,entry,intent,recoveredIds})
    });
    return {recovered,assignmentIds:[...recoveredIds]};
  }

  function matchesResponseRevision(localMap,meta) {
    const existing=localMap[meta.assignment_id]?.server;
    const upToDate=existing&&
      existing.student_revision===meta.student_revision&&
      (meta.published_feedback_revision===undefined
        ? existing.teacher_revision===meta.teacher_revision
        : existing.published_feedback_revision===meta.published_feedback_revision)&&
      existing.class_id===meta.class_id&&
      (existing.started_at??null)===(meta.started_at??null)&&
      (existing.submitted_at??null)===(meta.submitted_at??null)&&
      (existing.published_at??null)===(meta.published_at??null)&&
      Boolean(existing.locked)===Boolean(meta.locked)&&
      existing.assignment_version===meta.assignment_version;
    return upToDate;
  }

  async function flushLocalResponses(classId,changedIds,rejected) {
    let changed=false;
    await recoverAcceptedMediaIntents().catch(()=>{});
    const latestMap=(await db.readAll()).classes||{};
    const targets=[];
    for(const [assignmentId,record] of Object.entries(latestMap)){
      const hasStart=Boolean(record?.pending_start&&(!classId||record.pending_start.class_id===classId));
      const pendingPatches=Array.isArray(record?.pending_patches)?record.pending_patches:[];
      const hasPatches=pendingPatches.length>0&&(!classId||pendingPatches.some(p=>p.class_id===classId));
      if(hasStart||hasPatches)targets.push(assignmentId);
    }
    const results=await Promise.allSettled(targets.map(id=>flushAssignment(id)));
    results.forEach((settled,idx)=>{
      if(settled.status!=='fulfilled')return;
      const res=settled.value;
      const id=targets[idx];
      if(res.flushed){changed=true;changedIds.add(id);}
      if(res.rejected.length){changed=true;changedIds.add(id);rejected.push(...res.rejected);}
    });
    return changed;
  }

  async function flushAllPending(classId=null){
    if(closed)return {changed:false,rejected:[]};
    const changedIds=new Set();
    const rejected=[];
    const changed=await flushLocalResponses(classId,changedIds,rejected);
    return {changed,assignmentIds:[...changedIds],rejected};
  }

  async function pruneServerSnapshots(remoteList,changedIds) {
    let changed=false;
    // Clear locally cached server snapshots when an assignment response was
    // permanently deleted on the server, while keeping unsent written drafts
    // and unstarted offline pending starts and submissions for flush below.
    const remoteIds=new Set(remoteList.map(meta=>meta.assignment_id));
    const pruneMap=(await db.readAll()).classes||{};
    for(const [assignmentId,record] of Object.entries(pruneMap)){
      if(remoteIds.has(assignmentId))continue;
      if(record?.server){
        await writeRecord(assignmentId,prev=>{
          if(!prev)return null;
          const {server,...localWork}=prev;
          return Object.keys(localWork).length?localWork:null;
        });
        changed=true;
        changedIds.add(assignmentId);
      }
    }
    if(Number.isSafeInteger(remoteList.sync_revision)&&remoteList.sync_revision>=0){
      await db.updateMeta(meta=>({...meta,response_sync_revision:remoteList.sync_revision}));
    }
    return changed;
  }

  if(mediaSession||mediaStorage){
    mediaSyncSub=subscribePendingMediaSync({
      storage:mediaStorage,
      session:mediaSession,
      owner:ownerId,
      eventTarget,
      onEvent:()=>{
        if(!closed)void flushAllPending().catch(()=>{});
      }
    });
  }

  return {
    subscribe(listener){
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    },

    async trackUpload(assignmentId,upload){
      await writeRecord(assignmentId,prev=>({...prev,uploads:[...(prev?.uploads||[]),upload]}));
    },

    async finishUpload(assignmentId,jobId,work){
      await writeRecord(assignmentId,prev=>({...prev,
        uploads:(prev?.uploads||[]).filter(upload=>upload.jobId!==jobId),
        ...(work?{review:[...(prev?.review||[]),work]}:{})}));
      if(work)emitChange({assignmentIds:[assignmentId],reason:'review'});
    },

    async keepForReview(assignmentId,work){
      await writeRecord(assignmentId,prev=>({...prev,review:[...(prev?.review||[]),work]}));
      emitChange({assignmentIds:[assignmentId],reason:'review'});
    },

    async discardReviewItem(assignmentId,clientRequestId){
      let removed=null;
      await writeRecord(assignmentId,prev=>{
        const list=Array.isArray(prev?.review)?prev.review:[];
        const next=list.filter(item=>{
          if(item?.client_request_id===clientRequestId&&!removed){removed=item;return false;}
          return true;
        });
        return removed?{...(prev||{}),review:next}:prev;
      });
      if(removed?.media_attachment){
        await releaseSubmissionAttachment(assignmentId,removed.media_attachment,clientRequestId);
      }
      if(removed)emitChange({assignmentIds:[assignmentId],reason:'review'});
      return Boolean(removed);
    },

    async getKnownSyncRevision(){
      const local=await db.readAll();
      const rev=local.meta?.response_sync_revision;
      return Number.isSafeInteger(rev)&&rev>=0?rev:null;
    },

    async hydrate(){
      const raw=await db.readAll();
      return raw.classes||{};
    },

    async recover(){
      const recovered=await recoverAcceptedMediaIntents();
      const flushed=online()?await flushAllPending():{changed:false,assignmentIds:[],rejected:[]};
      return {recovered,flushed};
    },

    flushPending(assignmentId=null){
      return assignmentId?flushAssignment(assignmentId):flushAllPending();
    },

    async getResponse(assignmentId,{refresh=false}={}){
      if(refresh){
        try{
          const previous=await readRecord(assignmentId);
          const remote=await transport.readResponse(assignmentId);
          if(remote){
            await writeRecord(assignmentId,prev=>acceptRefresh(prev,remote,previous?.server));
            if(JSON.stringify(previous?.server||null)!==JSON.stringify(remote)){
              emitChange({assignmentIds:[assignmentId],reason:'refresh'});
            }
          }
        }catch(error){
          if(error?.status&&error.status<500)throw error;
        }
      }
      return readRecord(assignmentId);
    },

    sync(classId=null){
      // Serialize overlapping focus/navigation syncs; a queued sync can cheaply
      // short-circuit after the preceding sync persists its revision.
      const task=syncTail.then(async()=>{
      await recoverAcceptedMediaIntents().catch(()=>{});
      const local=await db.readAll();
      const localMap=local.classes||{};
      const knownRevision=classId?null:local.meta?.response_sync_revision;
      const remoteList=await transport.readRevisions(classId,{knownRevision});
      if(!Array.isArray(remoteList))throw Error('Invalid student response revision list');
      let changed=false,complete=true;
      const changedIds=new Set();
      const rejected=[];

      for(const meta of remoteList){
        const upToDate = matchesResponseRevision(localMap,meta);
        if(upToDate){
          if(meta.started_at&&localMap[meta.assignment_id]?.pending_start){
            await writeRecord(meta.assignment_id,prev=>({...(prev||{}),pending_start:null}));
          }
          continue;
        }
        const full=await transport.readResponse(meta.assignment_id);
        if(full){
          await writeRecord(meta.assignment_id,prev=>acceptRefresh(prev,full,localMap[meta.assignment_id]?.server));
          changed=true;
          changedIds.add(meta.assignment_id);
        }else{
          // The list changed concurrently, or the blob could not be retrieved.
          // Do not acknowledge the revision; retry next sync.
          complete=false;
        }
      }

      if(!classId&&complete&&!remoteList.unchanged){
        if(await pruneServerSnapshots(remoteList,changedIds))changed=true;
      }

      if(await flushLocalResponses(classId,changedIds,rejected))changed=true;
      const resultMap=(await db.readAll()).classes||{};
      if(changed&&changedIds.size){
        emitChange({assignmentIds:[...changedIds],reason:'sync'});
      }
      return {responses:resultMap,changed,rejected};
      });
      syncTail=task.catch(()=>{});
      return task;
    },

    async markStarted({assignment_id,class_id,assignment_version}){
      if(!assignment_id||!class_id||!assignment_version)return null;
      const key=`${assignment_id}:${assignment_version}`;
      const existing=await readRecord(assignment_id);
      if(existing?.server?.started_at)return existing.server;
      if(startedInSession.has(key))return existing?.server||null;
      startedInSession.add(key);
      try{
        const row=await transport.markStarted({assignment_id,class_id,assignment_version});
        if(row){
          await writeRecord(assignment_id,prev=>({
            ...(prev||{}),
            server:{...(prev?.server||{}),...row},
            pending_start:null
          }));
          emitChange({assignmentIds:[assignment_id],reason:'mutation'});
        }
        return row;
      }catch(error){
        startedInSession.delete(key);
        // Offline or transient 5xx: persist pending_start in IndexedDB so sync()
        // flushes it automatically upon reconnect.
        if(!error?.status||error.status>=500){
          await writeRecord(assignment_id,prev=>{
            if(prev?.server?.started_at)return prev;
            return {
              ...(prev||{}),
              pending_start:{
                class_id,
                assignment_version,
                started_at:prev?.pending_start?.started_at||Date.now()
              }
            };
          });
          return null;
        }
        throw error;
      }
    },

    async saveStudentPatch({
      assignment_id,
      class_id,
      assignment_version,
      patch,
      media_job_id=null,
      media_attachment=null,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      const record=await readRecord(assignment_id);
      const expected=isValidRevision(expected_student_revision)
        ?expected_student_revision
        :(isValidRevision(record?.server?.student_revision)?record.server.student_revision:0);
      const hasQueued=Array.isArray(record?.pending_patches)&&record.pending_patches.length>0;
      const queued=await queuePendingPatch({
        assignment_id,
        class_id,
        assignment_version,
        client_request_id,
        patch,
        media_job_id,
        media_attachment,
        expected_student_revision:hasQueued?null:expected,
        attempted:false
      });
      if(autoFlush&&queued?.queued&&online()){
        void flushAssignment(assignment_id).catch(()=>{});
      }
      return queued;
    },

    async appendSubmissionComment({
      assignment_id,
      class_id,
      assignment_version,
      comment,
      recordingSource='uploaded',
      attemptId=null,
      mediaJobId=null,
      mediaAttachment=null,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      return this.saveStudentPatch({
        assignment_id,
        class_id,
        assignment_version,
        patch:{appendComment:comment,recordingSource,attemptId},
        media_job_id:mediaJobId,
        media_attachment:mediaAttachment,
        expected_student_revision,
        client_request_id
      });
    },

    async updateSubmissionComment({
      assignment_id,
      class_id,
      assignment_version,
      comment,
      recordingSource='uploaded',
      attemptId=null,
      mediaJobId=null,
      mediaAttachment=null,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      return this.saveStudentPatch({
        assignment_id,
        class_id,
        assignment_version,
        patch:{updateComment:comment,recordingSource,attemptId},
        media_job_id:mediaJobId,
        media_attachment:mediaAttachment,
        expected_student_revision,
        client_request_id
      });
    },

    async submitQuizAnswer({
      assignment_id,
      class_id,
      assignment_version,
      quizAnswer,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      if(!quizAnswer||typeof quizAnswer!=='object'||!quizAnswer.questionId){
        throw Object.assign(new Error('Invalid quiz answer payload.'),{code:'INVALID_REQUEST'});
      }
      const existing=await readRecord(assignment_id);
      if(existing?.server?.submitted_at!=null||(existing?.pending_patches||[]).some(p=>p?.patch?.submitQuiz===true)){
        throw Object.assign(new Error('This quiz has already been submitted.'),{code:'QUIZ_ALREADY_SUBMITTED',status:409});
      }
      if(quizAnswer.format==='written'){
        const trimmed=typeof quizAnswer.textAnswer==='string'?quizAnswer.textAnswer.trim():'';
        if(!trimmed||trimmed.length>4000){
          throw Object.assign(new Error('Written quiz answer must be between 1 and 4000 characters.'),{code:'INVALID_REQUEST'});
        }
        quizAnswer={...quizAnswer,textAnswer:trimmed,selectedOptionId:null};
      }else if(quizAnswer.format==='multiple_choice'){
        if(!quizAnswer.selectedOptionId){
          throw Object.assign(new Error('Select a valid answer option.'),{code:'INVALID_REQUEST'});
        }
        quizAnswer={...quizAnswer,textAnswer:null};
      }
      return this.saveStudentPatch({
        assignment_id,
        class_id,
        assignment_version,
        patch:{quizAnswer},
        expected_student_revision,
        client_request_id
      });
    },

    async submitQuiz({
      assignment_id,
      class_id,
      assignment_version,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      if(!assignment_id||!class_id||!assignment_version){
        throw Object.assign(new Error('Invalid quiz submission request.'),{code:'INVALID_REQUEST',status:400});
      }
      return this.saveStudentPatch({
        assignment_id,
        class_id,
        assignment_version,
        patch:{submitQuiz:true},
        expected_student_revision,
        client_request_id
      });
    },

    async deleteSubmissionComment({
      assignment_id,
      class_id,
      assignment_version,
      commentId,
      expected_student_revision=null,
      client_request_id=stableId()
    }){
      return this.saveStudentPatch({
        assignment_id,
        class_id,
        assignment_version,
        patch:{deleteCommentId:commentId},
        expected_student_revision,
        client_request_id
      });
    },

    async submitWritten({assignment_id,class_id,assignment_version,text,richText=null,commentId=stableId(),expected_student_revision=null,client_request_id=stableId()}){
      const now=Date.now();
      return this.appendSubmissionComment({
        assignment_id,
        class_id,
        assignment_version,
        expected_student_revision,
        client_request_id,
        comment:{
          id:commentId,
          owner:{scope:'class',classId:String(class_id),itemId:String(assignment_id),studentId:ownerId},
          authorId:ownerId,
          authorRole:'student',
          purpose:'writtenSubmission',
          content:{
            richText:Array.isArray(richText)?richText:createRichTextParagraph(text),
            videos:[]
          },
          status:'published',
          parentId:null,
          videoInstanceId:null,
          timestampMs:null,
          createdAt:now,
          updatedAt:now
        }
      });
    },

    async submitVideo({assignment_id,class_id,assignment_version,asset_id,richText=[],commentId=stableId(),videoInstanceId=stableId(),recording_source='uploaded',attemptId=null,mediaJobId=null,mediaAttachment=null,expected_student_revision=null,client_request_id=stableId()}){
      const now=Date.now();
      return this.appendSubmissionComment({
        assignment_id,
        class_id,
        assignment_version,
        expected_student_revision,
        client_request_id,
        mediaJobId,
        mediaAttachment,
        recordingSource:recording_source==='camera'||recording_source==='recorded'?'camera':'uploaded',
        attemptId,
        comment:{
          id:commentId,
          owner:{scope:'class',classId:String(class_id),itemId:String(assignment_id),studentId:ownerId},
          authorId:ownerId,
          authorRole:'student',
          purpose:'videoSubmission',
          content:{
            richText:Array.isArray(richText)?richText:[],
            videos:[{instanceId:videoInstanceId,assetId:asset_id}]
          },
          status:'published',
          parentId:null,
          videoInstanceId:null,
          timestampMs:null,
          createdAt:now,
          updatedAt:now
        }
      });
    },

    close(){
      if(closed)return;
      closed=true;
      mediaSyncSub?.unsubscribe?.();
      mediaSyncSub=null;
      listeners.clear();
      inFlightFlushes.clear();
      rescheduleFlushes.clear();
      channel?.close?.();
      db.close?.();
    }
  };
}
