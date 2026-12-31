// Shared local-first class-blob write controller used by both Classes and Teacher Studio.
// Enforces one pipeline for all class_blobs mutations:
//   Edit -> IndexedDB (working + dirty) -> Prepare outbox (freezeClassSave) -> Sync to D1 -> Acknowledge in IndexedDB
// Uses per-class Web Locks (with an in-process fallback) and a shared BroadcastChannel so
// Classes and Studio tabs stay strictly serialized and synchronized in both directions.
import {definitionRevision} from '../../shared/classes-data/model.js';
import {collectLocalMediaRefs} from '../local-media.js';
import {
  classSyncChannelName,
  namespaceKey,
  workspaceError
} from './workspace-store.js';
import {RELEASE_ID} from '../release-id.js';

const localClassLocks=new Map();

export function withClassLock(namespace,classId,fn){
  const lockName='clipresponse:class-blob:'+namespaceKey(namespace)+':'+String(classId);
  const runLocal=()=>{
    const prev=localClassLocks.get(lockName)||Promise.resolve();
    const next=prev.catch(()=>{}).then(fn);
    const cleanup=next.then(()=>{
      if(localClassLocks.get(lockName)===cleanup)localClassLocks.delete(lockName);
    },()=>{
      if(localClassLocks.get(lockName)===cleanup)localClassLocks.delete(lockName);
    });
    localClassLocks.set(lockName,cleanup);
    return next;
  };
  if(typeof globalThis.navigator?.locks?.request==='function'){
    return globalThis.navigator.locks.request(lockName,()=>runLocal());
  }
  return runLocal();
}

function normalizeCommitReceipt(receipt,request){
  const validRev=value=>Number.isSafeInteger(value)&&value>=0;
  const revision=validRev(receipt?.revision)
    ?receipt.revision
    :validRev(receipt?.committed_revision)
      ?receipt.committed_revision
      :request.base_revision+1;
  return {
    ...(receipt||{}),
    save_id:receipt?.save_id||request.save_id,
    revision,
    active:receipt?.active===0||receipt?.active===1
      ?receipt.active
      :(request.active===0?0:1),
    student_revision:validRev(receipt?.student_revision)?receipt.student_revision:undefined
  };
}

function hasLocalVideoRefs(course){
  if(!course||typeof course!=='object')return false;
  return collectLocalMediaRefs(course).localVideos.size>0;
}

function hasPendingMediaRefs(course){
  if(!course||typeof course!=='object')return false;
  const refs=collectLocalMediaRefs(course);
  return refs.localVideos.size>0||refs.attachments.size>0;
}

/** @returns {Promise<{ready: boolean, changed?: boolean, course: any, status?: string, mediaFailure?: any}>} */
async function refreshCourseAssignmentDefinitions(course){
  for(const u of course.units||[]){
    for(const item of u.items||[]){
      if(item&&item.type==='assignment'){
        item.definition_revision=await definitionRevision(item);
      }
    }
  }
}

async function resolveCourseMediaCandidate(course,resolveMedia){
  if(!course||typeof course!=='object')return {ready:true,changed:false,course};
  if(!hasPendingMediaRefs(course))return {ready:true,changed:false,course};
  if(typeof resolveMedia!=='function')return {ready:false,status:'pending-media',course};
  const resolved=await resolveMedia(course,{wait:false});
  if(!resolved||!resolved.ready){
    if(resolved&&resolved.status==='failed'){
      const firstVideo=resolved.failedVideos&&resolved.failedVideos[0];
      const firstAttachment=resolved.failedAttachments&&resolved.failedAttachments[0];
      const mediaFailure=firstVideo||firstAttachment||{
        code:'MEDIA_UPLOAD_FAILED',
        message:'Media upload failed.'
      };
      return {ready:false,status:'media-failed',course,mediaFailure};
    }
    return {ready:false,status:'pending-media',course};
  }
  const nextCourse=resolved.changed?resolved.entry:course;
  if(hasLocalVideoRefs(nextCourse)){
    return {ready:false,status:'pending-media',course};
  }
  if(resolved.changed)await refreshCourseAssignmentDefinitions(nextCourse);
  return {ready:true,changed:Boolean(resolved.changed),course:nextCourse};
}

/** @returns {Promise<{ready: boolean, record: any, status?: string, mediaFailure?: any}>} */
async function resolveWorkingCourseMedia(classId,rec,classStore,resolveMedia){
  if(!rec?.working||rec.marked_for_deletion)return {ready:true,record:rec};
  const mediaState=await resolveCourseMediaCandidate(rec.working,resolveMedia);
  if(!mediaState.ready){
    return {
      ready:false,
      status:mediaState.status,
      record:rec,
      ...(mediaState.mediaFailure?{mediaFailure:mediaState.mediaFailure}:{})
    };
  }
  if(!mediaState.changed)return {ready:true,record:rec};
  const updated=await classStore.editClass(classId,mediaState.course,rec.serial,{
    awaitingParticipationVerification:rec.awaiting_participation_verification
  });
  return {ready:true,record:updated};
}

export function createClassBlobController({
  namespace,
  classStore,
  transport,
  prepareSave,
  resolveMedia=null,
  revalidateSyncOps=null,
  onAcknowledged=null,
  releaseId=RELEASE_ID,
  online=()=>globalThis.navigator?.onLine!==false,
  onUpdate=()=>{},
  onError=()=>{}
}){
  const activeReleaseId=typeof releaseId==='string'&&releaseId?releaseId:null;
  const isStaleOutbox=outbox=>Boolean(activeReleaseId&&outbox&&outbox.release_id!==activeReleaseId);
  const listeners=new Set();
  if(typeof onUpdate==='function')listeners.add(onUpdate);
  let closed=false;
  let syncChannel=null;

  const emitUpdate=detail=>{
    if(closed)return;
    for(const listener of listeners){
      try{listener(detail);}catch{}
    }
  };

  try{
    if(typeof globalThis.BroadcastChannel==='function'){
      syncChannel=new globalThis.BroadcastChannel(classSyncChannelName(namespace));
      syncChannel.unref?.();
      syncChannel.onmessage=event=>{
        if(closed)return;
        if(event?.data?.type==='class-updated'){
          emitUpdate({
            type:'class-updated',
            classId:event.data.classId||null,
            reason:event.data.reason||'remote',
            source:'broadcast'
          });
        }else if(event?.data?.type==='sync-completed'){
          emitUpdate({
            type:'sync-completed',
            classId:null,
            reason:'sync-completed',
            syncedAt:Number(event.data.syncedAt||0),
            origin:event.data.origin||null,
            source:'broadcast'
          });
        }
      };
    }
  }catch{syncChannel=null;}

  const notify=(classId,reason='updated')=>{
    try{syncChannel?.postMessage({type:'class-updated',classId,reason});}catch{}
  };

  const notifySync=(detail={})=>{
    try{
      syncChannel?.postMessage({
        type:'sync-completed',
        syncedAt:Number(detail.syncedAt||Date.now()),
        origin:detail.origin||null
      });
    }catch{}
  };

  async function readRecord(classId){
    if(typeof classStore.readClass==='function')return classStore.readClass(classId);
    const data=await classStore.hydrate();
    return data.classes?.[classId]||null;
  }

  /** @returns {Promise<{status: string, record: any, mediaFailure?: any, receipt?: any, error?: any}>} */
  const unreadyMediaOutcome=(mediaState,record)=>({
    status:mediaState.status,
    record,
    ...(mediaState.mediaFailure?{mediaFailure:mediaState.mediaFailure}:{})
  });

  async function revalidatePendingMediaSyncOps(classId,rec,course){
    let effectiveSyncOps=rec.outbox.sync_ops||[];
    if(typeof revalidateSyncOps!=='function')return {done:false,effectiveSyncOps};
    const check=await revalidateSyncOps(classId,rec,course,effectiveSyncOps);
    if(check&&check.status==='conflict'){
      const latestForConflict=await readRecord(classId);
      const serial=(latestForConflict&&latestForConflict.serial)??rec.serial;
      const conflicted=await classStore.markPendingSyncConflict(classId,check.failure,serial);
      notify(classId,'conflict');
      return {done:true,outcome:{status:'conflict',record:conflicted,error:check.error}};
    }
    if(check&&check.status==='awaiting-verification'){
      return {done:true,outcome:{status:'awaiting-verification',record:rec}};
    }
    if(check&&Array.isArray(check.syncOps))effectiveSyncOps=check.syncOps;
    return {done:false,effectiveSyncOps};
  }

  async function finalizePendingMediaOutbox(classId,initialRec){
    let rec=initialRec;
    let mediaState=await resolveCourseMediaCandidate(rec.outbox.proposed,resolveMedia);
    if(!mediaState.ready)return {done:true,outcome:unreadyMediaOutcome(mediaState,rec)};
    const reval=await revalidatePendingMediaSyncOps(classId,rec,mediaState.course);
    if(reval.done)return reval;
    const latestRec=await readRecord(classId);
    const latestOutbox=latestRec&&latestRec.outbox;
    if(!latestOutbox||!latestOutbox.pending_media||['conflict','rejected'].includes(latestOutbox.status)){
      return {done:true,outcome:{status:(latestOutbox&&latestOutbox.status)||'clean',record:latestRec}};
    }
    if(latestRec.serial!==rec.serial){
      rec=latestRec;
      mediaState=await resolveCourseMediaCandidate(rec.outbox.proposed,resolveMedia);
      if(!mediaState.ready)return {done:true,outcome:unreadyMediaOutcome(mediaState,rec)};
    }
    const request=await prepareSave({...rec,working:mediaState.course});
    if(reval.effectiveSyncOps.length)request.sync_ops=reval.effectiveSyncOps;
    rec=await classStore.finalizePendingLibrarySync(classId,mediaState.course,request,rec.serial,activeReleaseId);
    return {done:false,rec};
  }

  async function freezeWorkingOutbox(classId,initialRec,rehashAll){
    const mediaState=await resolveWorkingCourseMedia(classId,initialRec,classStore,resolveMedia);
    if(!mediaState.ready)return {done:true,outcome:unreadyMediaOutcome(mediaState,mediaState.record)};
    const rec=mediaState.record;
    if(rec.working&&!rec.marked_for_deletion&&hasLocalVideoRefs(rec.working)){
      return {done:true,outcome:{status:'pending-media',record:rec}};
    }
    const prepareWithCurrentCode=async current=>{
      if(current.working&&!current.marked_for_deletion){
        for(const u of current.working.units||[]){
          for(const item of u.items||[]){
            if(item.type==='assignment'&&(rehashAll||!item.definition_revision)){
              item.definition_revision=await definitionRevision(item);
            }
          }
        }
      }
      return prepareSave(current);
    };
    const frozen=await classStore.freezeClassSave(classId,prepareWithCurrentCode,{releaseId:activeReleaseId});
    if(!frozen)return {done:true,outcome:{status:'clean',record:null}};
    return {done:false,rec:frozen};
  }

  async function sendCommittedOutbox(classId,rec,box,{onSending,beforeCommit,afterCommit}){
    if(onSending)onSending(classId,rec);
    if(beforeCommit)beforeCommit(classId,rec);
    try{
      const rawReceipt=await transport.commitClass(box.request);
      if(afterCommit)afterCommit(classId,rec);
      const receipt=normalizeCommitReceipt(rawReceipt,box.request);
      const updated=await classStore.acknowledgeClassSave(classId,receipt,rec.serial);
      notify(classId,'saved');
      if(typeof onAcknowledged==='function'){
        try{await onAcknowledged(classId,updated);}catch{ /* Best-effort pin cleanup after durable ack. */ }
      }
      return {status:'saved',record:updated,receipt};
    }catch(error){
      if(box.proposed&&!box.deferred_split&&error.status>=400&&error.status<500){
        const restored=await classStore.discardOutbox(classId,rec.serial);
        return {status:'deferred',record:restored,error};
      }
      const nextStatus=error.code==='WORKSPACE_CHANGED'||error.code==='ASSIGNMENT_LOCKED'||error.code==='SPLIT_CONFLICT'
        ?'conflict'
        :[400,413,415,422].includes(error.status)
          ?'rejected'
          :'pending';
      let marked=rec;
      try{
        marked=await classStore.markClassOutbox(
          classId,
          box.request.save_id,
          nextStatus,
          {code:error.code,message:error.message},
          rec.serial
        );
      }catch{ /* Keep prior record snapshot if outbox moved concurrently. */ }
      notify(classId,nextStatus);
      if(onError)onError(error);
      return {status:nextStatus,record:marked,error};
    }
  }

  async function loadCommitCandidateRecord(classId){
    let rec=await readRecord(classId);
    if(!rec)return {rec:null,rehashAll:false};
    const rehashAll=isStaleOutbox(rec.outbox);
    if(rehashAll&&typeof classStore.discardOutbox==='function'){
      rec=await classStore.discardOutbox(classId,rec.serial);
    }
    return {rec,rehashAll};
  }

  async function commitClassUnlocked(classId,{onSending,beforeCommit,afterCommit}={}){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    let {rec,rehashAll}=await loadCommitCandidateRecord(classId);
    if(!rec)return {status:'clean',record:null};
    const outbox=rec.outbox;
    if(outbox&&['conflict','rejected'].includes(outbox.status))return {status:outbox.status,record:rec};
    if(!rec.dirty&&!outbox)return {status:'clean',record:rec};
    if(!online())return {status:'pending-offline',record:rec};
    if(!transport||!transport.commitClass||!prepareSave){
      const msg=prepareSave
        ?'Saving class changes is unavailable in this environment.'
        :'Preparing class changes is unavailable in this environment.';
      throw workspaceError('UNSUPPORTED',msg);
    }
    if(outbox&&outbox.pending_media){
      const step=await finalizePendingMediaOutbox(classId,rec);
      if(step.done)return step.outcome;
      rec=step.rec;
    }else if(!outbox){
      const step=await freezeWorkingOutbox(classId,rec,rehashAll);
      if(step.done)return step.outcome;
      rec=step.rec;
    }
    const box=rec.outbox;
    if(!box||!box.request)return {status:'clean',record:rec};
    return sendCommittedOutbox(classId,rec,box,{onSending,beforeCommit,afterCommit});
  }

  async function flushOutboxBeforeEdit(classId,initialRec){
    let rec=initialRec;
    if(!rec||!rec.outbox)return rec;
    const outbox=rec.outbox;
    if((outbox.status==='pending'||outbox.pending_media)&&online()&&transport&&transport.commitClass&&prepareSave){
      const flushed=await commitClassUnlocked(classId);
      rec=flushed.record;
    }
    if(rec&&rec.outbox){
      if(rec.outbox.status==='conflict'){
        const msg=rec.outbox.failure&&rec.outbox.failure.message;
        throw workspaceError('WORKSPACE_CHANGED',msg||'This class changed elsewhere. Refresh before editing.');
      }
      throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
    }
    return rec;
  }

  async function commitSyncOpsMutation(classId,rec,mutation,deferCommit){
    if(deferCommit){
      const staged=await classStore.stagePendingLibrarySync(classId,mutation.course,mutation.sync_ops,rec.serial,activeReleaseId);
      const status=hasPendingMediaRefs(mutation.course)?'pending-media':'pending';
      notify(classId,status);
      return {status,record:staged};
    }
    const mediaState=await resolveCourseMediaCandidate(mutation.course,resolveMedia);
    if(!mediaState.ready){
      const staged=await classStore.stagePendingLibrarySync(classId,mutation.course,mutation.sync_ops,rec.serial,activeReleaseId);
      notify(classId,mediaState.status);
      return {
        status:mediaState.status,
        record:staged,
        ...(mediaState.mediaFailure?{mediaFailure:mediaState.mediaFailure}:{})
      };
    }
    const request=await prepareSave({...rec,working:mediaState.course});
    if(mutation.sync_ops.length)request.sync_ops=mutation.sync_ops;
    await classStore.freezeLibrarySync(classId,mediaState.course,request,rec.serial,activeReleaseId);
    return commitClassUnlocked(classId);
  }

  return {
    withClassLock:(classId,fn)=>withClassLock(namespace,classId,fn),

    subscribe(listener){
      if(typeof listener!=='function')return ()=>{};
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    },

    notify,
    notifySync,

    commitClass(classId,options={}){
      return withClassLock(namespace,classId,()=>commitClassUnlocked(classId,options));
    },

    editAndCommitClass(classId,mutator,{autosave=true,cleanOnly=false,deferCommit=false}={}){
      return withClassLock(namespace,classId,async()=>{
        if(closed)throw workspaceError('CLOSED','Workspace closed.');
        let rec=await readRecord(classId);
        if(cleanOnly&&rec&&(rec.dirty||rec.outbox))throw workspaceError('LOCAL_CHANGED','Save or discard class changes before applying Library updates.');
        rec=await flushOutboxBeforeEdit(classId,rec);
        const mutation=await mutator(rec);
        if(!mutation||!mutation.course){
          throw workspaceError('INVALID_EDIT','Invalid class update.');
        }
        if(mutation.unchanged)return {status:'clean',record:rec,result:mutation.result};
        if(mutation.sync_ops)return commitSyncOpsMutation(classId,rec,mutation,deferCommit);
        const edited=await classStore.editClass(classId,mutation.course,rec&&rec.serial);
        notify(classId,'edited');
        if(!autosave){
          return {status:'dirty',record:edited,result:mutation.result};
        }
        const committed=await commitClassUnlocked(classId);
        if(committed.status==='saved'){
          return {
            status:'saved',
            record:committed.record,
            receipt:committed.receipt,
            result:mutation.result
          };
        }
        if(committed.status==='pending-offline'||committed.status==='pending'||committed.status==='pending-media'){
          return {
            status:committed.status,
            record:committed.record,
            result:mutation.result,
            offline:true
          };
        }
        throw committed.error||workspaceError(
          committed.status==='conflict'?'WORKSPACE_CHANGED':'SAVE_REJECTED',
          'Could not save class changes.'
        );
      });
    },

    async flushPending({classIds}={}){
      if(closed||!online()||!transport?.commitClass||!prepareSave)return [];
      let targetIds;
      if(Array.isArray(classIds)){
        targetIds=classIds;
      }else{
        const local=await classStore.hydrate();
        targetIds=Object.keys(local.classes||{}).filter(id=>{
          const rec=local.classes[id];
          return rec&&(rec.dirty||rec.outbox)&&!['conflict','rejected'].includes(rec.outbox?.status);
        });
      }
      const outcomes=[];
      for(const classId of targetIds){
        if(closed)break;
        outcomes.push({classId,...(await withClassLock(namespace,classId,()=>commitClassUnlocked(classId)))});
      }
      return outcomes;
    },

    close(){
      closed=true;
      listeners.clear();
      try{syncChannel?.close();}catch{}
      syncChannel=null;
    }
  };
}
