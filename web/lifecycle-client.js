import {createStudentSubmissionController} from './student-submission-controller.js';
import {canonicalLifecycleJson} from './lifecycle-contracts.js';
import {studioConnectivity} from './studio-connectivity.js';
import {createTeacherFeedbackController,createReviewDraftStore,reviewDocument,reviewPendingWorkflowIds,hasPublicFeedback} from './teacher-feedback-controller.js';

// The page facade owns one coordinator per authenticated account. Controllers
// keep local acceptance, server acknowledgement, and media completion distinct.
export function createLifecycleClient(storage) {
  const accountId=storage.user.id, students=new Map(), reviews=new Map(), urls=new Map();
  const draftStore=createReviewDraftStore();
  let disposed=false, recovering=false, panel=null, lastData=null;
  const session=storage.mediaSession;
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
  async function student(assignmentId) {
    await session.ready;
    if(students.has(assignmentId)) return students.get(assignmentId);
    const assignment=lastData?.state.assignments.find(a=>a.id===assignmentId)||{id:assignmentId};
    const controller=createStudentSubmissionController({journal:session.store,uploads:session.uploadManager,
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
      let remote,confirmed=true;
      try {remote=await json(`/api/student/assignments/${assignmentId}/final`);}
      catch(error){if(error.status)throw error;remote={final_intent:null};confirmed=false;}
      const local=await session.store.readFinalIntent({accountId,assignmentId});
      if(local?.acknowledged && !remote.final_intent && confirmed)
        await session.store.clearResetFinalIntent({accountId,assignmentId},local.requestId);
      await controller.open({accountId,assignmentId,timed:assignment.extra_time_seconds!=null,
        maxAttempts:assignment.max_attempts||1,serverSubmission:remote});
      await controller.recover();
      return controller;
    } catch(error){students.delete(assignmentId);throw error;}
  }
  async function stageStudent(file,details) {
    details={...details,kind:'submission'};
    const controller=await student(details.assignment_id);
    if(controller.snapshot().final)throw new Error('Final Submit is already queued or acknowledged.');
    const takeId=file.timedTakeId||crypto.randomUUID();
    const saved=await session.saveLocal({blob:file,kind:'submission',context:{...details,takeId}});
    const receipt=await session.acceptMedia({mediaId:saved.media.id,destination:details,
      target:{accountId,assignmentId:details.assignment_id},mutation:{client_request_id:crypto.randomUUID(),
        filename:details.filename,recordingSource:details.recording_source}});
    await controller.setDraft({takeId,mediaId:receipt.mediaId,jobId:receipt.jobId,attemptId:details.evaluation_attempt_id});
    // These uploads finish asynchronously. Use the original browser Blob,
    // never fetch the committed R2 video just to create thumbnail images.
    storage.queueThumbnailsForJob(receipt.jobId, file);
    if(details.evaluation_attempt_id) {
      const assignment=lastData?.state.assignments.find(a=>a.id===details.assignment_id);
      const dashboard=await json('/api/lms/dashboard');
      const remote=dashboard.classes_participating.flatMap(c=>c.units.flatMap(u=>u.assignments)).find(a=>a.id===details.assignment_id);
      if(remote?.evaluation_attempt?.attempt_count >= (assignment?.max_attempts||1))
        await controller.submit({expectedTakeId:takeId,automatic:true});
    }
    notify();
    return {...receipt,draft:true,pending:true,job_id:receipt.jobId};
  }
  async function stageFeedback(file) {
    const saved=await session.saveLocal({blob:file,kind:'correction'});
    const receipt=await session.acceptMedia({mediaId:saved.media.id,destination:{kind:'correction',filename:file.name||'feedback.webm'},
      target:{accountId,kind:'clip',id:saved.media.id},mutation:{client_request_id:crypto.randomUUID(),filename:file.name||'feedback.webm'}});
    storage.queueThumbnailsForJob(receipt.jobId, file);
    const measured=await storage.inspectUploadMetadata(file);
    const asset={id:'local:'+saved.media.id,job_id:receipt.jobId,kind:'correction',filename:file.name||'feedback.webm',
      mime:file.type,size:file.size,...measured};
    storage.records.set(asset.id,asset);await localUrl(asset.id);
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
      ensureWorkflow:id=>session.ensureWorkflow(id),
      async sendDone(payload) {
        await session.requestDone({...target(item),payload});
        let receipt;
        try {receipt=await json(reviewPath(item)+'/done'+kindQuery(item),payload);}
        catch(error) {
          if(['REVIEW_CONFLICT','SOURCE_CHANGED'].includes(error.code))
            await session.store.acknowledgeAction('done',target(item),payload.client_request_id,{rejected:true,code:error.code});
          throw error;
        }
        await session.store.acknowledgeAction('done',target(item),payload.client_request_id,receipt);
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
    const entry=review(item);
    if(!entry?.controller.snapshot().canPublish)throw new Error(entry?.controller.snapshot().publishDisabledReason||'Press Done first.');
    const payload={protocol_version:2,client_request_id:crypto.randomUUID(),source_asset_id:item.asset_id,
      review_edit_revision:entry.controller.snapshot().editRevision};
    await session.requestPublish({...target(item),payload});
    // The durable publication journal now owns retry; remove the offline marker.
    localStorage.removeItem(offlinePublishKey(item));
    entry.controller.onWorkspaceUpdate({publicationState:publicationState({status:'local_pending'})});notify();
    return replayPublication(item,payload);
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
    const drafts=await session.store.listDrafts(accountId);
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
      const assignmentId=record.target.slice(11);
      if(!data.state.assignments.some(a=>a.id===assignmentId))continue;
      if(!record.studentDraft && !record.finalIntent && record.attachments?.media) {
        const attachment=record.attachments.media,job=jobs.find(j=>j.id===attachment.jobId);
        const media=localMedia.find(m=>m.id===attachment.mediaId);
        if(job&&media)await session.store.saveDraft({accountId,assignmentId},{takeId:media.metadata?.takeId||job.id,
          jobId:job.id,mediaId:media.id,attemptId:job.destination?.evaluation_attempt_id||null});
      }
      let controller=await student(assignmentId);
      try {
        const remote=await json(`/api/student/assignments/${assignmentId}/final`),intent=controller.snapshot().intent;
        if(intent?.acknowledged && !remote.final_intent) {
          await session.store.clearResetFinalIntent({accountId,assignmentId},intent.requestId);
          students.delete(assignmentId);controller=await student(assignmentId);
        }
        controller.applyServerUpdate(remote);
      }catch{}
      const snapshot=controller.snapshot(),draft=snapshot.draft;
      if(!draft)continue;
      const existing=data.state.submissions.find(s=>s.assignment_id===assignmentId);
      if(!existing || !existing.media_ready) {
        if(existing && !existing.media_ready) existing.local_preview_id='local:'+draft.mediaId;
        else data.state.submissions.push({id:'draft:'+assignmentId,assignment_id:assignmentId,asset_id:'local:'+draft.mediaId,
          name:'Your draft',feedback:[],position:0,status:snapshot.label,local_draft:true,
          submission_locked:snapshot.final,read_only:true});
      }
    }
    if(storage.view==='teaching')for(const item of data.state.submissions) {
      if(item.published){reviews.delete(item.id);continue;}
      if(!item.asset_id)continue;
      let remote=await json(reviewPath(item)+kindQuery(item));
      const identity={accountId,reviewId:item.id,sourceAssetId:item.asset_id};
      const saved=draftStore.load(identity);
      if(saved?.pendingDone && reviewPendingWorkflowIds(saved.pendingDone.payload.review).length===0) {
        try {
          await session.requestDone({...target(item),payload:saved.pendingDone.payload});
          const receipt=await json(reviewPath(item)+'/done'+kindQuery(item),saved.pendingDone.payload);
          await session.store.acknowledgeAction('done',target(item),saved.pendingDone.payload.client_request_id,receipt);
          remote=await json(reviewPath(item)+kindQuery(item));
          if(receipt.edit_revision===remote.review_edit_revision)draftStore.remove(identity);
          item.review_edit_revision=remote.review_edit_revision;
          Object.assign(item,remote.review);
          const fresh=await json('/api/state?view=teaching');data.revision=fresh.revision;
        }catch(error){if(!['REVIEW_CONFLICT','SOURCE_CHANGED'].includes(error.code))console.warn('Done remains queued:',error.message);}
      }
      item.publication=remote.publication;
      let entry=reviews.get(item.id);
      if(entry)entry.controller.onWorkspaceUpdate({canonicalReview:remote.review,editRevision:remote.review_edit_revision,
        sourceAssetId:remote.source_asset_id,publicationState:publicationState(remote.publication)});
      else entry=review(item);
      if(entry) {
        entry.item=item;
        entry.remote=remote;
        Object.assign(item,entry.controller.snapshot().draft);
        const project=clip=>{
          const binding=remote.media_bindings.find(b=>b.attachment_token===clip?.attachment_token && b.state==='ready');
          if(binding?.asset_id)clip.asset_id=binding.asset_id;
          else if(clip?.job_id){const job=jobs.find(j=>j.id===clip.job_id);if(job)clip.asset_id='local:'+job.mediaId;}
          else if(clip?.workflow_id){const job=jobs.find(j=>j.workflowId===clip.workflow_id);if(job)clip.asset_id='local:'+job.mediaId;}
        };
        item.feedback?.forEach(row=>row.clips?.forEach(project));project(item.correction);project(item.whole_video_correction);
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
      if(!String(entry.asset_id).startsWith('local:')){library.push(entry);continue;}
      const asset=storage.records.get(entry.asset_id);
      const committed=await session.awaitSynced(asset.job_id);
      library.push({...entry,asset_id:committed.asset_id||committed.asset?.id});
    }
    return json('/api/teacher/workspace-metadata',{protocol_version:2,client_request_id:crypto.randomUUID(),
      revision,state:{library,session:state.session}});
  }
  async function recover() {
    if(disposed||recovering||studioConnectivity.isOffline())return;recovering=true;
    try {
      await session.ready;
      for(const [id,c] of students) {
        const before=c.snapshot();
        if(!before.intent || before.intent.acknowledged && before.intent.mediaReady)continue;
        await c.recover();
        c.applyServerUpdate(await json(`/api/student/assignments/${id}/final`));
        if(c.snapshot().state!==before.state)window.dispatchEvent(new Event('still-media-synced'));
      }
      for(const {item,controller} of reviews.values()) {
        const before=controller.snapshot();
        if(before.pendingDone && !before.conflicted) {
          if(await controller.done())window.dispatchEvent(new Event('still-media-synced'));
        }
        if(localStorage.getItem(offlinePublishKey(item)) && controller.snapshot().canPublish)
          await publish(item);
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
    finally {recovering=false;}
  }
  function renderControls() {
    if(disposed)return;
    if(!panel) {
      panel=document.createElement('section');panel.id='lifecycle-actions';panel.setAttribute('aria-label','Submission and publication');
      panel.style.cssText='padding:12px 22px;display:flex;gap:12px;flex-wrap:wrap;align-items:center';
      (document.querySelector('.topbar')||document.body.firstElementChild)?.after(panel);
    }
    panel.replaceChildren();
    const addButton=(label,action)=>{
      const b=document.createElement('button');b.type='button';b.textContent=label;
      b.onclick=async()=>{b.disabled=true;try{await action();notify();window.dispatchEvent(new Event('still-media-synced'));}
        catch(error){const e=document.createElement('span');e.setAttribute('role','alert');e.textContent=error.message;panel.append(e);}
        finally{b.disabled=false;}};panel.append(b);
    };
    for(const [id,c] of students) {
      const snap=c.snapshot();if(!snap.draft&&!snap.final)continue;
      const label=document.createElement('span');label.setAttribute('role','status');
      label.textContent=(lastData?.state.assignments.find(a=>a.id===id)?.title||'Assignment')+': '+snap.label;
      panel.append(label);
      if(snap.error){const error=document.createElement('span');error.setAttribute('role','alert');error.textContent=snap.error;panel.append(error);}
      if(snap.canSubmit)addButton('Submit final video',()=>c.submit().then(ok=>{if(!ok)throw new Error(c.snapshot().error);}));
      if(snap.error)addButton('Retry final Submit',()=>c.resumeSubmit());
      if(snap.draft)addButton('Play saved take',async()=>{
        const {openVideoPopup}=await import('./student-recorder.js');
        openVideoPopup({src:await localUrl('local:'+snap.draft.mediaId),title:'Your saved take'});
      });
    }
    for(const {item,controller} of reviews.values()) {
      const entry=reviews.get(item.id),snap=controller.snapshot();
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
  const online=()=>void recover();
  window.addEventListener('still-studio-online',online);
  const pagehide=()=>{disposed=true;};window.addEventListener('pagehide',pagehide,{once:true});
  return {json,student,stageStudent,stageFeedback,localBlob,localUrl,hydrate,saveWorkspace,captureReview,deferDone,done,publish,
    review,recover,deferPublish,renderControls,dispose(){disposed=true;window.removeEventListener('pagehide',pagehide);window.removeEventListener('still-studio-online',online);panel?.remove();
      for(const url of urls.values())URL.revokeObjectURL(url);urls.clear();}};
}
