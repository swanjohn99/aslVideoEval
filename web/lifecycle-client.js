import {createOrdinarySubmissionController} from './ordinary-submission-controller.js';
import {ordinaryWritingSnapshot} from './written-response.js';
import {createStudentSubmissionController} from './student-submission-controller.js';
import {canonicalLifecycleJson,assertContentLifecycleCapabilities} from './lifecycle-contracts.js';
import {createLocalReviewStore,chooseReviewWinner} from './review-local-store.js';
import {studioConnectivity} from './studio-connectivity.js';
import {localThumbnailUrl} from './local-thumbnails.js';
import {createTeacherFeedbackController,createReviewDraftStore,reviewDocument,reviewPendingWorkflowIds,hasPublicFeedback} from './teacher-feedback-controller.js';
import {mountStudentAssignmentReview,clearStudentAssignmentReview} from './student-assignment-review.js';

// The page facade owns one coordinator per authenticated account. Controllers
// keep local acceptance, server acknowledgement, and media completion distinct.
// Publication is authoritative even when the saved review document still
// contains its pre-publication workflow status (for example, In progress).
export function applyPublishedReview(item, remote) {
  Object.assign(item, remote.review || {}, {
    publication: remote.publication,
    published: true,
    status: 'Published'
  });
  return item;
}

export function createLifecycleClient(storage) {
  const accountId=storage.user.id, students=new Map(), reviews=new Map(), urls=new Map();
  const draftStore=createReviewDraftStore();
  const localReviews=createLocalReviewStore({accountId});
  const cloudWrites=new Map();
  let disposed=false, recovering=false, panel=null, lastData=null, activeAssignmentId=null, retainedDrafts=[];
  let reviewRetryTimer=null, reviewRetryDelay=2000;
  const scheduleReviewRetry=()=>{
    if(disposed||studioConnectivity.isOffline()||reviewRetryTimer)return;
    reviewRetryTimer=setTimeout(()=>{reviewRetryTimer=null;void recover();},reviewRetryDelay);
    reviewRetryDelay=Math.min(reviewRetryDelay*2,60000);
  };
  const session=storage.mediaSession;
  let submissionActive=null,capabilityRefresh=null;
  async function refreshCapabilities(){
    if(!capabilityRefresh)capabilityRefresh=storage.request('/api/lifecycle/capabilities').then(c=>{
      assertContentLifecycleCapabilities(c);
      const active=!!c.assignment_submission?.active;
      // Discard controllers, never IndexedDB drafts or immutable pending commands.
      if(submissionActive!==null&&active!==submissionActive)students.clear();
      submissionActive=active;return active;
    }).finally(()=>{capabilityRefresh=null;});
    return capabilityRefresh;
  }
  const json=(path,body)=>storage.request(path,{method:body?'POST':'GET',
    headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const notify=()=>{
    if(disposed)return;
    renderControls();
    window.dispatchEvent(new Event('still-lifecycle-change'));
  };
  const target=item=>({accountId,reviewId:item.id});
  const reviewPath=item=>`/api/teacher/reviews/${encodeURIComponent(item.id)}`;
  const offlinePublishKey=item=>`clipresponse:offline-publish:v1:${accountId}:${item.id}:${item.asset_id}`;
  const kindQuery=item=>'?kind='+(item.generic?'inbox':'submission');
  const publicationState=pub=>pub?{...pub,frozen:['local_pending','pending','blocked'].includes(pub.status),published:pub.status==='published'}:null;
  async function localBlob(id) {
    await session.ready;
    const blob=await session.store.readBlob(String(id).slice(6),accountId);
    if(!blob || disposed || storage.user?.id!==accountId) throw new Error('Local recording is unavailable for this account.');
    return blob;
  }
  async function localUrl(id) {
    if(disposed || storage.user?.id!==accountId)throw new Error('This account session ended.');
    if(!urls.has(id)) urls.set(id,URL.createObjectURL(await localBlob(id)));
    storage.mediaUrls.set(id,urls.get(id));
    return urls.get(id);
  }
  const isBlobAssignment=id=>lastData?.state.assignments.some(a=>a.id===id&&a.class_blobs);
  async function student(assignmentId, {localOnly = false} = {}) {
    if(isBlobAssignment(assignmentId))throw new Error('This assignment uses the Classes response workflow.');
    await session.ready;
    if(students.has(assignmentId)) return students.get(assignmentId);
    const assignment=lastData?.state.assignments.find(a=>a.id===assignmentId)||{id:assignmentId};
    const ordinary=(submissionActive??await refreshCapabilities())&&assignment.extra_time_seconds==null&&!assignment.quiz_question_count;
    const controller=(ordinary?createOrdinarySubmissionController:createStudentSubmissionController)({journal:session.store,uploads:session.uploadManager,
      onChange:notify,api:{
        async submitFinal(body) {
          try {return await json(`/api/student/assignments/${assignmentId}/submit`,body);}
          catch(error) {
            if(error.code!=='SUBMISSION_FINALIZED')throw error;
            const remote=await json(`/api/student/assignments/${assignmentId}/final`);
            if(remote.final_intent?.workflow_id!==body.workflow_id || remote.final_intent?.workflow_generation!==body.workflow_generation)throw error;
            return {intent:{...remote.final_intent,generation:remote.final_intent.workflow_generation},ready:remote.media_ready};
          }
        },getFinal:()=>json(`/api/student/assignments/${assignmentId}/final`)
      }});
    students.set(assignmentId,controller);
    try {
      if (localOnly) {
        if(ordinary){
          let remote=null;try{remote=await json(`/api/student/assignments/${assignmentId}/final`);}catch{}
          await controller.open({accountId,assignmentId,contentRevisionId:assignment.content_revision_id,serverSubmission:remote});return controller;
        }
        await controller.open({accountId,assignmentId,timed:false,
          maxAttempts:assignment.max_attempts||1});
        return controller;
      }
      let remote,confirmed=true;
      try {remote=await json(`/api/student/assignments/${assignmentId}/final`);}
      catch(error){if(error.status)throw error;remote={final_intent:null};confirmed=false;}
      const local=await session.store.readFinalIntent({accountId,assignmentId});
      if(local?.acknowledged && !local.ordinary && !remote.final_intent && confirmed)
        await session.store.clearResetFinalIntent({accountId,assignmentId},local.requestId);
      await controller.open({accountId,assignmentId,timed:assignment.extra_time_seconds!=null,
        contentRevisionId:assignment.content_revision_id,
        maxAttempts:assignment.max_attempts||1,serverSubmission:remote});
      await controller.recover();
      return controller;
    } catch(error){students.delete(assignmentId);throw error;}
  }
  async function stageStudent(file,details) {
    details={...details,kind:'submission'};
    const controller=await student(details.assignment_id,{localOnly:!details.evaluation_attempt_id});
    if(!controller.snapshot().canReplace){await storage.savePendingEvaluation(details.assignment_id,file);throw new Error('This response is locked. Your recording is saved on this device.');}
    const takeId=file.timedTakeId||crypto.randomUUID();
    const saved=await session.saveLocal({blob:file,kind:'submission',context:{...details,takeId}});
    const receipt=await session.acceptMedia({mediaId:saved.media.id,destination:details,
      target:controller.snapshot().ordinary?controller.snapshot().identity:{accountId,assignmentId:details.assignment_id},mutation:{client_request_id:crypto.randomUUID(),
        filename:details.filename,recordingSource:details.recording_source}});
    const take={takeId,mediaId:receipt.mediaId,jobId:receipt.jobId,attemptId:details.evaluation_attempt_id};
    // Activated ordinary Save retains a private candidate. Timed attempts
    // keep their existing controlled finalization path.
    if(details.evaluation_attempt_id||controller.snapshot().ordinary)await controller.setDraft(take);
    else await controller.saveAndSubmit(take);
    // These uploads finish asynchronously. Use the original browser Blob,
    // never fetch the committed R2 video just to create thumbnail images.
    storage.queueThumbnailsForJob(receipt.jobId, file);
    notify();
    return {...receipt,pending:true,draft:controller.snapshot().ordinary,submitted:!details.evaluation_attempt_id&&!controller.snapshot().ordinary,job_id:receipt.jobId};
  }
  async function stageFeedback(file) {
    const saved=await session.saveLocal({blob:file,kind:'correction'});
    const receipt=await session.acceptMedia({mediaId:saved.media.id,destination:{kind:'correction',filename:file.name||'feedback.webm'},
      target:{accountId,kind:'clip',id:saved.media.id},mutation:{client_request_id:crypto.randomUUID(),filename:file.name||'feedback.webm'}});
    storage.queueThumbnailsForJob(receipt.jobId, file);
    const asset={id:'local:'+saved.media.id,job_id:receipt.jobId,kind:'correction',filename:file.name||'feedback.webm',
      mime:file.type,size:file.size};
    storage.records.set(asset.id,asset);
    // Library cards can show a thumbnail of this same local Blob before R2
    // finishes. Only a small thumbnail is cached; the video is not copied.
    if (typeof document !== 'undefined') {
      void localThumbnailUrl(storage.thumbnailKey(asset.id),file).then(() => {
        if (!disposed && storage.user?.id === accountId)
          window.dispatchEvent(new CustomEvent('still-library-thumbnail-ready',
            {detail:{assetId:asset.id}}));
      }).catch(error => console.warn('Local feedback thumbnail:',error.message));
    }
    void storage.inspectUploadMetadata(file).then(measured => Object.assign(asset,measured)).catch(() => {});
    return asset;
  }
  function documentFor(item) {
    const doc=reviewDocument(item);
    const convert=clip=>{
      if(clip?.library_id===null)delete clip.library_id;
      if(clip?.workflow_id){delete clip.asset_id;delete clip.job_id;return;}
      if(!String(clip?.asset_id||'').startsWith('local:'))return;
      const record=storage.records.get(clip.asset_id);
      if(!record?.job_id)throw new Error('The feedback recording is not durably queued.');
      clip.job_id=record.job_id;delete clip.asset_id;
    };
    doc.feedback.forEach(row=>row.clips?.forEach(convert));convert(doc.correction);convert(doc.whole_video_correction);
    return doc;
  }
  function review(item) {
    if(!item?.asset_id || item.published)return null;
    if(reviews.has(item.id))return reviews.get(item.id);
    const controller=createTeacherFeedbackController({store:draftStore,onChange:()=>renderControls(),
      onSaved:({acknowledgement})=>{
        const workspaceRevision=acknowledgement?.workspace_revision;
        if(Number.isSafeInteger(workspaceRevision))
          window.dispatchEvent(new CustomEvent('still-review-cloud-saved',{detail:{workspaceRevision}}));
      },
      ensureWorkflow:id=>session.ensureWorkflow(id),
      async sendDone(payload) {
        // The explicit Save sends the complete local review (never Done).
        const local=await localReviews.read(item);
        if(!local)throw new Error('The review must be saved on this device first.');
        const body={...payload,review_updated_at_ms:local.updatedAtMs,expected_bundle_id:item.accepted_bundle_id,expected_written_revision:item.written_response_submission_revision||0};
        await session.requestDone({...target(item),payload:body});
        let receipt;
        try {receipt=await json(reviewPath(item)+'/save'+kindQuery(item),body);}
        catch(error) {
          if(['REVIEW_CONFLICT','SOURCE_CHANGED','REVIEW_PUBLISHED'].includes(error.code))
            await session.store.acknowledgeAction('done',target(item),payload.client_request_id,{rejected:true,code:error.code});
          throw error;
        }
        await session.store.acknowledgeAction('done',target(item),body.client_request_id,receipt);
        return receipt;
      }});
    reviews.set(item.id,{controller,item});
    controller.open({accountId,reviewId:item.id,sourceAssetId:item.asset_id,canonicalReview:item,
      editRevision:item.review_edit_revision||0,publicationState:publicationState(item.publication)});
    return reviews.get(item.id);
  }
  function captureReview(item) {
    const entry=review(item);if(!entry)return;
    const next=documentFor(item),snapshot=entry.controller.snapshot();
    if(canonicalLifecycleJson(next)!==canonicalLifecycleJson(documentFor(snapshot.draft||{})))entry.controller.edit(()=>next);
  }
  function deferDone(item) {
    captureReview(item);
    const entry = review(item);
    if (!entry) throw new Error('No review is open.');
    return entry.controller.deferDone();
  }
  async function done(item) {
    captureReview(item);
    const entry=review(item);
    if(!entry || !await entry.controller.done()) throw new Error(entry?.controller.snapshot().lastError||'Done could not be saved.');
    item.review_edit_revision=entry.controller.snapshot().editRevision;
  }

  // Media-binding readiness is a playback projection, not a second
  // timestamp/feedback merge. Bind only the server's matching attachment token.
  const projectCloudBindings=(reviewDocument,bindings=[])=>{
    const document=structuredClone(reviewDocument);
    const attach=clip=>{
      if(!clip?.attachment_token)return;
      const resolved=bindings.find(b=>b.attachment_token===clip.attachment_token&&b.state==='ready');
      if(resolved?.asset_id)clip.asset_id=resolved.asset_id;
    };
    document.feedback?.forEach(row=>row.clips?.forEach(attach));
    attach(document.correction);attach(document.whole_video_correction);
    return document;
  };
  const refreshClipAssets=document=>{
    const attach=clip=>{
      if(!clip?.job_id)return;
      for(const asset of storage.records.values())
        if(asset.job_id===clip.job_id){clip.asset_id=asset.id;return;}
    };
    document.feedback?.forEach(row=>row.clips?.forEach(attach));
    attach(document.correction);attach(document.whole_video_correction);
    return document;
  };
  function applyWinner(item,row) {
    if(!row || item.published)return;
    const entry=review(item);
    const document=structuredClone(row.document);
    entry?.controller.adoptWinner({document,editRevision:row.serverRevision,
      local:row.updatedAtMs>row.serverUpdatedAtMs,firstDone:row.firstDone});
    Object.assign(item,refreshClipAssets(document),{review_edit_revision:row.serverRevision});
    if(row.firstDone && !item.generic && !item.published){
      item.in_progress_locked=true;
      if(!['Ready','Exported'].includes(item.status))item.status='In progress';
    }
    if(row.needsPublish)item.publication={status:'local_pending'};
  }
  async function syncTile(item) {
    if(!item?.asset_id)return {winner:'none'};
    // A pending destructive Save must settle before the next D1 comparison.
    if(cloudWrites.has(item.id))await cloudWrites.get(item.id);
    let local=await localReviews.read(item);
    // Legacy localStorage drafts (including edits that occurred after an
    // earlier IndexedDB Done) must not disappear when the teacher reloads
    // before finishing an open editor. Import only actual document changes.
    const legacy=review(item)?.controller.snapshot();
    if(legacy?.dirty && legacy.draft &&
       (!local || canonicalLifecycleJson(legacy.draft)!==canonicalLifecycleJson(local.document))){
      local=await localReviews.localDone(item,legacy.draft);
      review(item)?.controller.localDone();
    }
    if(studioConnectivity.isOffline()){
      if(local)applyWinner(item,local);
      return {winner:'local',offline:true};
    }
    try {
      // A stalled Wi-Fi connection must not leave the feedback editor inert forever.
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),6000);
      let remote;
      try {remote=await storage.request(reviewPath(item)+kindQuery(item),{signal:controller.signal});}
      finally {clearTimeout(timeout);}
      const newest=await localReviews.read(item);
      // A confirmed replacement is not an offline/cache conflict. The old
      // asset must never be offered to the feedback editor after D1 accepts it.
      if(remote.replacement_pending || remote.source_asset_id!==item.asset_id ||
        item.accepted_bundle_id&&remote.accepted_bundle?.id!==item.accepted_bundle_id) {
        item.replacement_pending=!!remote.replacement_pending;
        item.replacement_asset_id=remote.replacement_asset_id||remote.source_asset_id||null;
        await localReviews.acknowledgeCheck(item);
        return {winner:'replacement',pending:item.replacement_pending,
          assetId:item.replacement_asset_id};
      }
      item.evaluation_open_until=remote.evaluation_open_until??null;
      item.replacement_pending=false;
      item.replacement_asset_id=null;
      remote.review=projectCloudBindings(remote.review,remote.media_bindings||[]);
      if(remote.published){
        applyPublishedReview(item,remote);
        await localReviews.acknowledgeCheck(item);
        return {winner:'published'};
      }
      const winner=chooseReviewWinner(newest,remote);
      const chosen=winner==='cloud' ? await localReviews.acceptCloud(item,remote) : newest;
      if(chosen)applyWinner(item,chosen);
      else if(remote.review)Object.assign(item,remote.review);
      await localReviews.acknowledgeCheck(item);
      item.publication=remote.publication;
      review(item)?.controller.onWorkspaceUpdate({publicationState:publicationState(remote.publication)});
      return {winner};
    }catch(error) {
      if(local)applyWinner(item,await localReviews.read(item));
      if(error.code!=='FORBIDDEN'&&error.status!==401) {
        await localReviews.queueCheck(item);
        scheduleReviewRetry();
      }
      if(error.code!=='OFFLINE')console.warn('Review D1 check deferred:',error.message);
      return {winner:'local',deferred:true};
    }
  }
  async function localDone(item) {
    if(!item)return null;
    if(!item.published){
      // First Done moves Unreviewed to In progress, but repeated Done or Save
      // must not regress an explicitly Ready/Exported review.
      if(!['Ready','Exported'].includes(item.status))item.status='In progress';
      if(!item.generic)item.in_progress_locked=true;
    }
    captureReview(item);
    const entry=review(item);
    if(!entry)throw new Error('No review is available.');
    entry.controller.localDone();
    const record=await localReviews.localDone(item,entry.controller.snapshot().draft);
    if(record.needsStart && !studioConnectivity.isOffline())
      void flushStart(item).catch(error=>{
        console.warn('First Done status queued:',error.message);
        scheduleReviewRetry();
      });
    notify();
    return record;
  }
  async function flushStart(item) {
    if(studioConnectivity.isOffline())return false;
    const record=await localReviews.read(item);
    if(!record?.needsStart)return true;
    await json(reviewPath(item)+'/start'+kindQuery(item),
      {protocol_version:2,client_request_id:crypto.randomUUID(),source_asset_id:item.asset_id,expected_bundle_id:item.accepted_bundle_id,expected_written_revision:item.written_response_submission_revision||0});
    await localReviews.acknowledgeStart(item);
    return true;
  }
  async function hasUnsaved(item) {
    if(!item)return false;
    const row=await localReviews.read(item);
    const editorDirty=reviews.get(item.id)?.controller.snapshot().dirty||false;
    return editorDirty||!!row&&(row.needsSave||row.needsPublish||row.updatedAtMs>row.serverUpdatedAtMs);
  }
  async function flushReview(item) {
    const key=item.id;
    if(cloudWrites.has(key))return cloudWrites.get(key);
    const operation=(async()=>{
      if(studioConnectivity.isOffline())return {queued:true};
      let record=await localReviews.read(item);
      if(!record)return {unchanged:true};
      if(record.needsStart)await flushStart(item);
      if(record.needsSave) {
        // A Save is a complete replacement of the D1 document, with no merge.
        // Controller.done is the existing validated workflow-binding transport.
        const entry=review(item);
        entry.controller.adoptWinner({document:record.document,editRevision:record.serverRevision,
          local:true,firstDone:record.firstDone});
        if(!await entry.controller.done())
          throw new Error(entry.controller.snapshot().lastError||'Cloud Save could not complete.');
        const newRevision=entry.controller.snapshot().editRevision;
        await localReviews.acknowledgeSave(item,record.updatedAtMs,newRevision);
        item.review_edit_revision=newRevision;
        record=await localReviews.read(item);
      }
      if(record?.needsPublish && !record.needsSave){
        const entry=review(item);
        const requestId=record.publishRequestId||crypto.randomUUID();
        const payload={protocol_version:2,client_request_id:requestId,source_asset_id:item.asset_id,
          review_edit_revision:record.serverRevision};
        await session.requestPublish({...target(item),payload});
        entry.controller.onWorkspaceUpdate({publicationState:publicationState({status:'local_pending'})});
        const receipt=await replayPublication(item,payload);
        await localReviews.acknowledgePublish(item);
        item.publication={status:receipt.status||'pending',id:receipt.publication_id};
      }
      notify();
      return {saved:true};
    })().finally(()=>cloudWrites.delete(key));
    cloudWrites.set(key,operation);
    return operation;
  }
  async function saveCloud(item,{publish=false,onlyIfUnsaved=false}={}) {
    if(!item||item.published)return {unchanged:true};
    const pending=await hasUnsaved(item);
    if(onlyIfUnsaved&&!pending)return {unchanged:true};
    const previous=await localReviews.read(item);
    if(!publish&&!pending&&previous?.firstDone)return {unchanged:true};
    await localDone(item);
    if(publish){
      await localReviews.queuePublish(item);
      item.publication={status:'local_pending'};
    }else await localReviews.queueSave(item);
    if(studioConnectivity.isOffline())return {queued:true};
    try{return await flushReview(item);}
    catch(error){
      scheduleReviewRetry();
      if(studioConnectivity.isOffline()||error.code==='OFFLINE'||error.name==='TypeError')
        return {queued:true};
      throw error;
    }
  }

  function deferPublish(item) {
    const entry=review(item);
    if (!entry || item.published) throw new Error('Select an unpublished review.');
    const snapshot=entry.controller.snapshot();
    if (!hasPublicFeedback(snapshot.draft)) throw new Error('Add public feedback before publishing.');
    if (snapshot.dirty && !snapshot.pendingDone) entry.controller.deferDone();
    // The intent is a local journal entry, not a claim that D1 has published.
    localStorage.setItem(offlinePublishKey(item),'1');
    entry.controller.onWorkspaceUpdate({publicationState:{status:'local_pending'}});
    notify();
    return {pending:true};
  }
  async function publish(item) {
    return saveCloud(item,{publish:true});
  }
  async function replayPublication(item,payload) {
    let receipt;
    try {receipt=await json(reviewPath(item)+'/publication'+kindQuery(item),payload);}
    catch(error) {
      if(['REVIEW_CONFLICT','SOURCE_CHANGED','UNSAVED_REVIEW','INCOMPLETE_REVIEW'].includes(error.code)) {
        await session.store.acknowledgeAction('publish',target(item),payload.client_request_id,{rejected:true,code:error.code});
        reviews.get(item.id)?.controller.onWorkspaceUpdate({publicationState:{status:'rejected'}});
      }
      throw error;
    }
    await session.store.acknowledgeAction('publish',target(item),payload.client_request_id,receipt);
    reviews.get(item.id)?.controller.onWorkspaceUpdate({publicationState:publicationState({...receipt,id:receipt.publication_id})});
    notify();return receipt;
  }
  async function hydrate(data) {
    await session.ready;
    if(!session.store || !session.queueAvailable)throw new Error('Durable video storage could not start. Reload in current Chrome or Edge.');
    lastData=data;
    // BLOB assignments have their own response/comment stores. The retired
    // final-intent API must not block startup or reconcile/delete their drafts.
    for(const id of students.keys())if(isBlobAssignment(id))students.delete(id);
    const legacyAssignments=data.state.assignments.filter(a=>!a.class_blobs);
    if(storage.view==='participating'&&legacyAssignments.length&&await refreshCapabilities())for(const assignment of legacyAssignments){
      if(assignment.extra_time_seconds==null&&!assignment.quiz_question_count){
        const existing=students.get(assignment.id)?.snapshot();
        if(existing?.ordinary&&existing.identity.contentRevisionId!==assignment.content_revision_id)students.delete(assignment.id);
        const controller=await student(assignment.id);
        if(existing&&controller.snapshot().identity.contentRevisionId===assignment.content_revision_id){
          try{controller.applyServerUpdate(await json(`/api/student/assignments/${assignment.id}/final`));}catch{}
        }
      }
    }
    const drafts=await session.store.listDrafts(accountId);
    retainedDrafts=drafts;
    const localMedia=await session.store.listMedia(accountId),jobs=await session.store.listJobs(accountId);
    for(const media of localMedia) {
      const job=jobs.find(j=>j.mediaId===media.id);
      if(!job)continue;
      const id='local:'+media.id;
      if(!data.assets.some(a=>a.id===id))data.assets.push({id,kind:media.kind,job_id:job?.id,
        filename:job?.filename||'Local recording',...job?.metadata});
    }
    for(const asset of data.assets)storage.records.set(asset.id,asset);
    if(storage.view==='participating') for(const record of drafts) {
      if(!record.target.startsWith('assignment:'))continue;
      const assignmentId=record.target.slice(11).split(':revision:')[0];
      if(!legacyAssignments.some(a=>a.id===assignmentId))continue;
      // Unsubmitted legacy attachments and timed-attempt candidates must
      // never become visible submissions just because media was cached.
      if(!record.finalIntent && !record.studentDraft)continue;
      let controller=await student(assignmentId);
      try {
        const remote=await json(`/api/student/assignments/${assignmentId}/final`),intent=controller.snapshot().intent;
        if(intent?.acknowledged && !intent.ordinary && !remote.final_intent) {
          await session.store.clearResetFinalIntent({accountId,assignmentId},intent.requestId);
          students.delete(assignmentId);controller=await student(assignmentId);
        }
        controller.applyServerUpdate(remote);
      }catch{}
      const snapshot=controller.snapshot(),selected=snapshot.intent;
      if(snapshot.ordinary&&record.target!=='assignment:'+assignmentId+':revision:'+snapshot.identity.contentRevisionId)continue;
      if(!selected?.mediaId)continue;
      // Pending command B and private draft B never replace accepted snapshot A.
      if(snapshot.ordinary&&!selected.acknowledged)continue;
      // A receipt from this device cannot replace a newer accepted remote head.
      if(snapshot.ordinary&&selected.acknowledged&&snapshot.server?.bundle&&selected.receipt?.bundle_id!==(snapshot.server.bundle.id||snapshot.server.bundle.bundle_id))continue;
      const existing=data.state.submissions.find(s=>s.assignment_id===assignmentId);
      // The submitted local take is visible immediately, even before R2 finishes.
      // Never mask a teacher-locked or published review with stale local media.
      if(existing && (existing.published || existing.in_progress_locked || existing.submission_locked))continue;
      const newLocalSelection=!!snapshot.intent?.requestId &&
        snapshot.server?.final_intent?.client_request_id!==snapshot.intent.requestId;
      if(!existing || !existing.media_ready || newLocalSelection) {
        if(existing) {
          existing.asset_id='local:'+selected.mediaId;
          existing.local_preview_id=existing.asset_id;
          existing.name='Your submission';
          existing.feedback=[];
          existing.status=snapshot.label;
          existing.local_pending=true;
          existing.read_only=true;
          existing.submission_locked=!snapshot.canReplace;
        } else data.state.submissions.push({id:'local-submission:'+assignmentId,assignment_id:assignmentId,asset_id:'local:'+selected.mediaId,
          name:'Your submission',feedback:[],position:0,status:snapshot.label,local_pending:true,
          submission_locked:!snapshot.canReplace,read_only:true});
      }
    }
    if(storage.view==='teaching')for(const item of data.state.submissions) {
      if(item.published){reviews.delete(item.id);continue;}
      if(!item.asset_id)continue;
      // Do not fetch every D1 review on workspace hydration. Each teacher
      // tile click alone triggers a whole-document timestamp comparison.
      const local=await localReviews.read(item);
      const entry=review(item);
      if(entry) {
        entry.item=item;
        if(local)applyWinner(item,local);
        item.lifecycle_dirty=entry.controller.snapshot().dirty;
      }
    }
    renderControls();
    void recover();
  }
  async function saveWorkspace(state,revision) {
    for(const item of state.submissions)if(!item.read_only)captureReview(item);
    const library=[];
    for(const entry of state.library) {
      if(!String(entry.asset_id).startsWith('local:')){const {job_id,...safe}=entry;library.push(safe);continue;}
      const asset=storage.records.get(entry.asset_id);
      const jobId=asset?.job_id || entry.job_id;
      if(!jobId)throw new Error('The library video is not in the durable upload queue.');
      const committed=await session.awaitSynced(jobId);
      const {job_id,...safe}=entry;
      library.push({...safe,asset_id:committed.asset_id||committed.asset?.id});
    }
    const result=await json('/api/teacher/workspace-metadata',{protocol_version:2,client_request_id:crypto.randomUUID(),
      revision,state:{library,session:state.session}});
    return {...result,library};
  }
  async function recover() {
    if(disposed||recovering||studioConnectivity.isOffline())return;recovering=true;
    try {
      await session.ready;
      await refreshCapabilities();
      for(const [id,c] of students) {
        if(isBlobAssignment(id))continue;
        const before=c.snapshot();
        if(!before.intent || before.intent.acknowledged && before.intent.mediaReady)continue;
        await c.recover();
        c.applyServerUpdate(await json(`/api/student/assignments/${id}/final`));
        if(c.snapshot().state!==before.state)window.dispatchEvent(new Event('still-media-synced'));
      }
      for(const pending of await localReviews.pending()) {
        const item=lastData?.state.submissions.find(s=>s.id===pending.id && s.asset_id===pending.assetId);
        if(!item||item.published)continue;
        // Never replace an open editor through background recovery.
        if(lastData?.state.session.submission_id===item.id &&
          document.getElementById('feedback-panel')?.hidden===false)continue;
        if(pending.needsSave||pending.needsPublish)await flushReview(item);
        else if(pending.needsStart)await flushStart(item);
        // Do not apply a deferred read to the currently selected review
        // behind the teacher's back; the next explicit tile click checks it.
        if(pending.needsCheck&&lastData?.state.session.submission_id!==item.id)
          await syncTile(item);
      }
      for(const {item,controller} of reviews.values()) {
        const before=controller.snapshot();
        if(['pending','blocked'].includes(before.publication?.status)) {
          const remote=await json(reviewPath(item)+kindQuery(item));
          controller.onWorkspaceUpdate({publicationState:publicationState(remote.publication)});
          if(remote.publication?.status!==before.publication.status)window.dispatchEvent(new Event('still-media-synced'));
        }
      }
      for(const record of await session.store.listDrafts(accountId)) {
        const action=record.pendingActions?.publish;
        if(action?.status==='local_pending') {
          const item=lastData?.state.submissions.find(s=>'review:'+s.id===record.target);
          if(item)await replayPublication(item,action.payload);
        }
      }
    } catch(error){if(panel)panel.dataset.error=error.message;}
    finally {
      recovering=false;
      if(!disposed&&!studioConnectivity.isOffline()){
        const pending=await localReviews.pending().catch(()=>[]);
        if(pending.length)scheduleReviewRetry();
        else {reviewRetryDelay=2000;if(reviewRetryTimer){clearTimeout(reviewRetryTimer);reviewRetryTimer=null;}}
      }
    }
  }
  function renderControls(selection) {
    if(selection)activeAssignmentId=selection.assignmentId;
    if(disposed)return;
    if(!panel) {
      panel=document.createElement('section');panel.id='lifecycle-actions';panel.setAttribute('aria-label','Submission and publication');
      panel.style.cssText='padding:12px 22px;display:flex;gap:12px;flex-wrap:wrap;align-items:center';
      (document.querySelector('.topbar')||document.body.firstElementChild)?.after(panel);
    }
    for(const root of panel.querySelectorAll('[data-accepted-review]'))clearStudentAssignmentReview(root);
    for(const player of panel.querySelectorAll('video'))player.pause();
    panel.replaceChildren();
    const addButton=(label,action,mutates=true)=>{
      const b=document.createElement('button');b.type='button';b.textContent=label;
      b.onclick=async()=>{b.disabled=true;try{await action();if(mutates){notify();window.dispatchEvent(new Event('still-media-synced'));}}
        catch(error){const e=document.createElement('span');e.setAttribute('role','alert');e.textContent=error.message;panel.append(e);}
        finally{b.disabled=false;}};panel.append(b);
    };
    // Accepted tiles stay separate from explicit private-draft preview/recovery.
    for(const [,controller] of students) {
      const snap=controller.snapshot();
      if(snap.identity?.assignmentId!==(activeAssignmentId||lastData?.state.session.assignment_id))continue;
      if(snap.ordinary){
        if(snap.newerDraft||snap.error||snap.state==='submit-queued-local'||snap.state==='submitted-synchronizing'){
          const status=document.createElement('span');status.setAttribute('role','status');
          status.textContent=[snap.state==='submit-queued-local'?'Submission pending on this device':snap.state==='submitted-synchronizing'?'Video synchronizing':'',snap.newerDraft?'New recording draft not submitted':'',snap.error].filter(Boolean).join(' · ');panel.append(status);
        }
        if(snap.terminal)addButton('Reconcile retained work',()=>controller.reconcile());
        if(snap.canSubmit)addButton(snap.server?.bundle?'Resubmit assignment':'Submit assignment',async()=>{
          const contract=controller.snapshot().server?.submission_contract;
          const writing=await ordinaryWritingSnapshot({assignmentId:snap.identity.assignmentId,accountId,contentRevisionId:contract?.content_revision_id,request:(...args)=>storage.request(...args),fallback:{text:contract?.draft_text??null,revision:contract?.writing_draft_revision||0}});
          if(!contract)throw new Error('Reconnect to load the assignment revision before submitting. Your draft is retained.');
          await controller.submit({writing,contract});
        });
        if(snap.server?.bundle)addButton('View accepted work',async()=>{
          let root=panel.querySelector('[data-accepted-review]');
          if(!root){root=document.createElement('section');root.dataset.acceptedReview='true';root.style.width='100%';panel.append(root);}
          await mountStudentAssignmentReview(root,{id:snap.identity.assignmentId},storage);
        },false);
        if(snap.draft?.mediaId)addButton('Preview private recording',async()=>{
          const player=document.createElement('video');player.controls=true;player.playsInline=true;player.style.cssText='width:100%;max-height:45vh';
          panel.append(player);player.src=await localUrl('local:'+snap.draft.mediaId);
        },false);
        const downloadable=snap.draft||snap.intent;
        if(downloadable?.mediaId)addButton('Download local video',async()=>{
          const blob=await session.store.readBlob(downloadable.mediaId,accountId);
          if(!blob)throw new Error('This local recording is unavailable.');
          const url=URL.createObjectURL(blob);
          const a=document.createElement('a');a.href=url;a.download='assignment-draft.webm';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
        },false);
        if(snap.intent?.payload?.text!=null)addButton('Download selected writing',async()=>{const url=URL.createObjectURL(new Blob([snap.intent.payload.text],{type:'text/plain'}));const a=document.createElement('a');a.href=url;a.download='selected-writing.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},false);
      }
      if(snap.final && snap.error&&!snap.terminal)addButton('Retry submission sync',()=>controller.resumeSubmit());
    }
    if(storage.view==='participating')for(const record of retainedDrafts){
      const selectedId=activeAssignmentId||lastData?.state.session.assignment_id;
      if(!record.target.startsWith('assignment:'+selectedId+':revision:'))continue;
      const current=students.get(selectedId)?.snapshot().identity;
      if(record.target==='assignment:'+selectedId+':revision:'+current?.contentRevisionId)continue;
      const retained=record.studentDraft||record.finalIntent;
      if(!retained)continue;
      const note=document.createElement('span');note.textContent='Previous assignment revision · local work retained for recovery';panel.append(note);
      if(retained.mediaId)addButton('Download previous revision recording',async()=>{
        const blob=await session.store.readBlob(retained.mediaId,accountId);
        if(!blob)throw new Error('This local recording is unavailable.');
        const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='previous-assignment-draft.webm';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      },false);
      if(record.finalIntent?.payload?.text!=null)addButton('Download previous revision writing',async()=>{
        const url=URL.createObjectURL(new Blob([record.finalIntent.payload.text],{type:'text/plain'})),a=document.createElement('a');a.href=url;a.download='previous-assignment-writing.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      },false);
    }
    for(const {item,controller} of reviews.values()) {
      const entry=reviews.get(item.id),snap=controller.snapshot();
      if(lastData?.state.session.submission_id!==item.id)continue;
      const cutoff=item.evaluation_open_until;
      if(item.accepted_bundle_id&&cutoff!=null&&cutoff>Date.now()){
        const warning=document.createElement('span');warning.setAttribute('role','note');
        warning.textContent='This assignment is still open, including any grace period. Evaluating locks this student’s accepted work; other students can still submit.';
        panel.append(warning);
      }
      if(snap.conflicted && entry.remote) {
        const label=document.createElement('span');label.textContent='Review changed on another device. Your local feedback is retained.';panel.append(label);
        const update={canonicalReview:entry.remote.review,editRevision:entry.remote.review_edit_revision};
        addButton('Load saved server feedback',()=>controller.reloadServer(update));
        addButton('Keep local feedback',()=>controller.retainDraft(update));
      }
      const publication=controller.snapshot().publication;
      if(publication?.status==='local_pending') {
        const label=document.createElement('span');label.setAttribute('role','status');label.textContent='Publish queued on this device · waiting for server acknowledgement';panel.append(label);continue;
      }
      if(!['pending','blocked'].includes(publication?.status))continue;
      const label=document.createElement('span');label.textContent='Publication '+publication.status+' · waiting for video synchronization';panel.append(label);
      addButton('Cancel publication',async()=>{
        await json(reviewPath(item)+`/publication/${publication.id}/cancel`+kindQuery(item),{protocol_version:2,client_request_id:crypto.randomUUID()});
        const record=await session.store.getDraft(target(item),accountId),action=record?.pendingActions?.publish;
        if(action)await session.store.acknowledgeAction('publish',target(item),action.requestId,{status:'cancelled'});
        controller.onWorkspaceUpdate({publicationState:{status:'cancelled'}});
      });
    }
    panel.hidden=!panel.childNodes.length;
  }
  const online=()=>{
    if(reviewRetryTimer){clearTimeout(reviewRetryTimer);reviewRetryTimer=null;}
    reviewRetryDelay=2000;
    void recover();
  };
  window.addEventListener('still-studio-online',online);
  const clearPanel=()=>{for(const root of panel?.querySelectorAll('[data-accepted-review]')||[])clearStudentAssignmentReview(root);};
  const pagehide=()=>{disposed=true;clearPanel();if(reviewRetryTimer)clearTimeout(reviewRetryTimer);};window.addEventListener('pagehide',pagehide,{once:true});
  return {json,student,stageStudent,stageFeedback,localBlob,localUrl,hydrate,saveWorkspace,captureReview,deferDone,done,localDone,syncTile,hasUnsaved,saveCloud,publish,
    review,recover,deferPublish,renderControls,dispose(){disposed=true;clearPanel();if(reviewRetryTimer)clearTimeout(reviewRetryTimer);window.removeEventListener('pagehide',pagehide);window.removeEventListener('still-studio-online',online);panel?.remove();
      for(const url of urls.values())URL.revokeObjectURL(url);urls.clear();}};
}
