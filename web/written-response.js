import {commentDisplayText} from '../shared/classes-data/studio-records.js';
// Concrete identities isolate drafts; replacing a task never retargets writing.
const panels=new Map();
export async function ordinaryWritingSnapshot({assignmentId,accountId,request,fallback,contentRevisionId}){
 const pane=[...panels.values()].find(p=>p.assignmentId===assignmentId&&p.accountId===accountId&&(!contentRevisionId||p.contentRevisionId===contentRevisionId));
 if(pane){if(!pane.submissionSnapshot)throw new Error('Wait for your writing draft to load before submitting.');return pane.submissionSnapshot();}
 if(fallback)return fallback;
 const saved=await request('/api/student/assignments/'+encodeURIComponent(assignmentId)+'/written-response',{method:'GET'});
 return {text:saved.response?.draft_text??null,revision:saved.response?.draft_revision||0};
}
const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const requestId=()=>crypto.randomUUID();
function buildWrittenCopyButton(input){
 const copy=node('button','Download local writing');copy.type='button';
 copy.onclick=()=>{
  const a=node('a');a.href=URL.createObjectURL(new Blob([input.value],{type:'text/plain'}));
  a.download='written-response.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 };
 return copy;
}

function renderSavedWrittenFeedback(pane,feedback){
 if(!feedback||!feedback.published_feedback)return;
 const published=node('section');published.dataset.writtenFeedback='true';
 published.append(node('h3','Teacher feedback'),node('p',feedback.published_feedback));
 pane.append(published);
}

function applyInitialWrittenResponse({saved,key,input,status,submit,showAccepted,pane}){
 const resp=saved.response;
 const revision=(resp&&resp.draft_revision)||0;
 showAccepted(resp);
 let local;
 try{local=localStorage.getItem(key);}catch{/* ignore */}
 const draftText=(resp&&resp.draft_text)||'';
 input.value=local!==null&&local!==undefined?local:draftText;
 const dirty=input.value!==draftText;
 renderSavedWrittenFeedback(pane,saved.feedback);
 if(resp&&resp.submitted_at)status.textContent='Written response submitted.';
 if(dirty)status.textContent='Local writing restored. Review it before submitting; the server draft differs.';
 if(saved.response_policy&&saved.response_policy.can_respond===false){
  input.readOnly=true;submit.disabled=true;
  status.textContent='This response is read-only. Your local writing is retained.';
 }
 return {revision,dirty};
}

function resolvePendingWrittenStatus(pending){
 if(pending.sync_state==='failed')return 'Synchronization failed. Your writing is saved on this device.';
 if(globalThis.navigator&&globalThis.navigator.onLine===false)return 'Saved on this device. Will synchronize when online.';
 if(pending.sync_state==='synchronizing')return 'Saved on this device. Synchronizing…';
 return 'Saved on this device. Waiting to synchronize.';
}

function resolveWrittenConstraintStatus(server,assignment,assignmentVersion){
 if(server&&server.assignment_version&&server.assignment_version!==assignmentVersion){
  return 'This assignment was updated. Your local draft is preserved so you can review and copy your work.';
 }
 if(server&&server.locked){
  return 'Your teacher has locked this assignment for evaluation. Your local draft is preserved.';
 }
 if(assignment.scheduled)return 'Participation has not opened yet.';
 if(assignment.closed)return 'This assignment is closed for new submissions.';
 return null;
}

function applyLocalWrittenText({input,status,local,acceptedText,typingInInput}){
 if(typingInInput&&local!==null)return;
 if(local===null){
  input.value=acceptedText;
  if(acceptedText)status.textContent='Written response submitted.';
  return;
 }
 input.value=local;
 status.textContent=local!==acceptedText
  ?'Local draft saved on this device. Click Submit written response when ready.'
  :(acceptedText?'Written response submitted.':'');
}

function findLatestWrittenOp(list){
 if(!Array.isArray(list))return null;
 for(let i=list.length-1;i>=0;i--){
  const patch=list[i]?.patch;
  const target=patch?.appendComment||patch?.updateComment;
  if(target?.purpose==='writtenSubmission')return list[i];
 }
 return null;
}

function applyBlobWrittenText({input,status,local,acceptedText,typingInInput,record}){
 applyLocalWrittenText({input,status,local,acceptedText,typingInInput});
 if(local!==null)return;
 const pending=findLatestWrittenOp(record?.pending_patches);
 const preserved=findLatestWrittenOp(record?.review);
 if(pending){
  if(!typingInInput){
   const pendingText=commentDisplayText(pending.patch.appendComment||pending.patch.updateComment);
   if(pendingText)input.value=pendingText;
  }
  status.textContent=resolvePendingWrittenStatus(pending);
 }else if(preserved){
  status.textContent='Written submission preserved for review. Open Saved work to compare.';
 }else if(!acceptedText){
  status.textContent='';
 }
}

export async function mountWrittenResponse(root,{assignment,accountId,request,studentResponseStore=null}){
 if(studentResponseStore&&assignment&&assignment.class_blobs){
  return mountBlobWrittenResponse(root,{assignment,accountId,studentResponseStore});
 }
 const key=JSON.stringify(['written-response',accountId,assignment.id,assignment.content_revision_id]);
 if(panels.has(key)){const panel=panels.get(key);root.append(panel);void (panel.refreshWriting&&panel.refreshWriting());return;}
 const pane=node('section');pane.assignmentId=assignment.id;pane.accountId=accountId;pane.contentRevisionId=assignment.content_revision_id;panels.set(key,pane);root.append(pane);
 const caps=await request('/api/lifecycle/capabilities',{method:'GET'}).catch(()=>null);
 const ordinary=Boolean(caps&&caps.assignment_submission&&caps.assignment_submission.active)&&assignment.extra_time_seconds==null&&!assignment.quiz_question_count;
 const input=node('textarea');input.rows=8;input.maxLength=10000;input.setAttribute('aria-label','Written response');
 const status=node('p');status.setAttribute('role','status');
 const submit=node('button','Submit written response');submit.type='button';submit.dataset.writtenSubmit='true';
 submit.hidden=ordinary;
 const copy=buildWrittenCopyButton(input);
 pane.append(node('h2','Written response'),input,status,submit,copy);
 const accepted=node('section');accepted.hidden=true;pane.append(accepted);
 const showAccepted=response=>{accepted.hidden=!response||!response.submitted_at;if(!accepted.hidden)accepted.replaceChildren(node('h3','Accepted writing'),node('p',response.submitted_text||''));};
 const path='/api/student/assignments/'+encodeURIComponent(assignment.id)+'/written-response';
 let saved,revision=0,timer,dirty=false,sessionDirty=false,conflicted=false,flight=Promise.resolve(),pending=null;
 const syncPending=()=>{if(sessionDirty||pending)pane.dataset.pendingWork='1';else delete pane.dataset.pendingWork;};
 const retain=()=>{try{localStorage.setItem(key,input.value);}catch{status.textContent='Local storage is unavailable. Download your writing before leaving.';}};
 try{
  saved=await request(path,{method:'GET'});
  const initial=applyInitialWrittenResponse({saved,key,input,status,submit,showAccepted,pane});
  revision=initial.revision;dirty=initial.dirty;
 }catch(error){try{input.value=localStorage.getItem(key)||'';}catch{/* ignore */}status.textContent=error.message+' Local writing remains available.';submit.disabled=true;return;}
 const save=(submitting=false)=>{
  retain();const text=input.value;
  flight=flight.catch(()=>{}).then(async()=>{
   if(conflicted)return;
   const body={text,expected_draft_revision:revision,content_revision_id:saved.content_revision_id,client_request_id:requestId()};
   // An uncertain request is retried with its exact identity before a new edit.
   const send=async operation=>request(path+(operation.submitting?'/submit':''),{method:operation.submitting?'POST':'PUT',body:JSON.stringify(operation.body)});
   status.textContent='Saving...';submit.disabled=true;syncPending();
   try{if(pending){const replay=await send(pending);revision=replay.response.draft_revision;pending=null;body.expected_draft_revision=revision;}pending={body,submitting};syncPending();const result=await send(pending);pending=null;revision=result.response.draft_revision;dirty=input.value!==text;sessionDirty=dirty;status.textContent=dirty?'Draft changes not submitted.':submitting?'Written response submitted.':'Saved. Submit when ready.';}
   catch(error){if([400,403,409].includes(error.status)){conflicted=true;pending=null;}status.textContent=error.message+' Your local writing is retained. Reload to reconcile changes.';}
   finally{submit.disabled=conflicted;syncPending();}
  });return flight;
 };
 pane.submissionSnapshot=async()=>{clearTimeout(timer);const text=input.value;retain();await flight;if(conflicted)throw new Error('Reconcile the writing draft before submitting.');return {text,revision};};
 input.oninput=()=>{dirty=true;sessionDirty=true;syncPending();retain();status.textContent='Draft changes not submitted.';clearTimeout(timer);timer=setTimeout(()=>void save(),revision?500:0);};
 submit.onclick=()=>{clearTimeout(timer);void save(true);};
 pane.refreshWriting=async()=>{
  try{const latest=await request(path,{method:'GET'});showAccepted(latest.response);if(pending)return;
    if(!dirty&&latest.response?.draft_revision!==revision){input.value=latest.response?.draft_text||'';revision=latest.response?.draft_revision||0;retain();}
    input.readOnly=latest.response_policy?.can_respond===false;submit.disabled=input.readOnly||conflicted;
    let published=pane.querySelector('[data-written-feedback]');
    if(latest.feedback?.published_feedback){if(!published){published=node('section');published.dataset.writtenFeedback='true';pane.append(published);}published.replaceChildren(node('h3','Teacher feedback'),node('p',latest.feedback.published_feedback));}
  }catch{}
 };

}
export async function mountWrittenReviews(root,{assignmentId,accountId,request}){
 const listPath='/api/teacher/assignments/'+encodeURIComponent(assignmentId)+'/written-responses';
 root.append(node('h2','Written responses'));
 let payload;try{payload=await request(listPath,{method:'GET'});}catch(error){root.append(node('p',error.message));return;}
 if(!root.isConnected||(root.dataset.assignmentId&&root.dataset.assignmentId!==String(assignmentId)))return;
 if(!payload.responses.length){root.append(node('p','No written responses submitted.'));return;}
 if(payload.evaluation_open_until!=null)root.append(node('p','This assignment is still open, including any grace period. Evaluating locks this student’s accepted work; other students can still submit.'));
 for(const response of payload.responses){
  const pane=node('article');pane.className='written-review';
  const feedback=node('textarea');feedback.rows=4;feedback.value=response.feedback||'';feedback.setAttribute('aria-label','Feedback for '+response.display_name);
  const status=node('p');status.setAttribute('role','status');let revision=response.edit_revision||0;
  const draftKey=JSON.stringify(['written-feedback',accountId,response.id,response.submission_revision]);
  if(!response.published_at){try{const local=JSON.parse(localStorage.getItem(draftKey)||'null');if(local){feedback.value=local.feedback;status.textContent=local.revision===revision?'Local feedback draft restored.':'Local feedback draft restored; server feedback changed. Review before saving.';}}catch{ /* Keep server feedback when the local draft cannot be read. */ }}
  feedback.readOnly=!!response.published_at;
  const retainFeedback=()=>{try{localStorage.setItem(draftKey,JSON.stringify({feedback:feedback.value,revision}));}catch{status.textContent='Local storage is unavailable. Save feedback before navigating away.';}};
  feedback.oninput=retainFeedback;

  pane.append(node('h3',response.display_name),node('p',response.submitted_text),node('label','Student-visible feedback'),feedback,status);
  for(const [action,label] of [['start','Start evaluation'],['save','Save written feedback'],['publish','Publish written feedback']]){
   const button=node('button',label);button.type='button';button.disabled=!!response.published_at;
   button.onclick=async()=>{for(const control of pane.querySelectorAll('button,textarea'))control.disabled=true;try{const result=await request('/api/teacher/written-responses/'+encodeURIComponent(response.id)+'/'+action,{method:'POST',body:JSON.stringify({expected_bundle_id:response.accepted_bundle_id,source_submission_revision:response.submission_revision,source_video_asset_id:response.source_video_asset_id||null,source_video_request_id:response.source_video_request_id||null,expected_edit_revision:revision,feedback:feedback.value,client_request_id:requestId()})});revision=result.edit_revision;if(action==='start')retainFeedback();else try{localStorage.removeItem(draftKey);}catch{ /* Local cleanup cannot undo a confirmed server save. */ }status.textContent=result.published_at?'Written feedback published.':action==='start'?'Evaluation started.':'Saved.';if(result.published_at){feedback.readOnly=true;for(const control of pane.querySelectorAll('button'))control.disabled=true;feedback.disabled=false;return;}}catch(error){status.textContent=error.message;retainFeedback();}for(const control of pane.querySelectorAll('button,textarea'))control.disabled=false;};pane.append(button);
  }
  root.append(pane);
 }
}

async function mountBlobWrittenResponse(root,{assignment,accountId,studentResponseStore}){
 const assignmentVersion=String(assignment.definition_revision||assignment.content_revision_id||assignment.version||'v1');
 const draftKey=JSON.stringify(['written-response-blob',accountId,assignment.id,assignmentVersion]);
 const pane=node('section');
 pane.assignmentId=assignment.id;pane.accountId=accountId;pane.contentRevisionId=assignmentVersion;
 root.append(pane);

 const input=node('textarea');
 input.rows=8;input.maxLength=20000;input.setAttribute('aria-label','Written response');
 const status=node('p');status.setAttribute('role','status');
 const submit=node('button','Submit written response');
 submit.type='button';submit.dataset.writtenSubmit='true';
 const copy=buildWrittenCopyButton(input);
 pane.append(node('h2','Written response'),input,status,submit,copy);

 const accepted=node('section');accepted.hidden=true;pane.append(accepted);
 const feedbackSection=node('section');feedbackSection.dataset.writtenFeedback='true';feedbackSection.hidden=true;pane.append(feedbackSection);

 let studentRevision=0,locked=false,submitting=false,pendingRequestId=null,pendingText=null;
 const canParticipate=assignment.can_submit!==false&&!assignment.scheduled&&!assignment.closed;

 const readLocal=()=>{try{return localStorage.getItem(draftKey);}catch{return null;}};
 const writeLocal=value=>{try{localStorage.setItem(draftKey,value);}catch{status.textContent='Local storage is unavailable. Download your writing before leaving.';}};
 const clearLocal=()=>{try{localStorage.removeItem(draftKey);}catch{}};

 const latestWrittenComment=server=>{
  const comments=Array.isArray(server?.submitted_data?.comments)?server.submitted_data.comments:[];
  const written=comments.filter(c=>c&&c.purpose==='writtenSubmission');
  return written.length?written[written.length-1]:null;
 };

 const renderServerState=(server)=>{
  const written=latestWrittenComment(server);
  studentRevision=server?.student_revision??0;
  locked=Boolean(server?.locked)||!canParticipate;
  accepted.hidden=!written;
  if(!accepted.hidden){
   accepted.replaceChildren(node('h3','Submitted writing'),node('p',commentDisplayText(written)));
  }
  feedbackSection.hidden=true;
  input.readOnly=locked;
  submit.disabled=locked||submitting;
 };

 let hydrateGeneration=0;
 const hydrate=async(refresh=true)=>{
  const generation=++hydrateGeneration;
  let record;
  try{record=await studentResponseStore.getResponse(assignment.id,{refresh});}
  catch(error){if(pane.isConnected&&generation===hydrateGeneration)status.textContent=error.message+' Local draft remains available.';return;}
  if(!pane.isConnected||generation!==hydrateGeneration)return;
  const server=record&&record.server?record.server:null;
  renderServerState(server);
  const local=readLocal();
  const acceptedText=commentDisplayText(latestWrittenComment(server));
  const typingInInput=(pane.ownerDocument?pane.ownerDocument.activeElement:null)===input;
  applyBlobWrittenText({input,status,local,acceptedText,typingInInput,record});
  const constraint=resolveWrittenConstraintStatus(server,assignment,assignmentVersion);
  if(constraint)status.textContent=constraint;
 };

 // Clicking into the written response records that the student started working
 // on this assignment version without sending any draft text to the server.
 input.onfocus=()=>{
  if(locked||!canParticipate)return;
  void studentResponseStore.markStarted({
   assignment_id:assignment.id,
   class_id:assignment.class_id,
   assignment_version:assignmentVersion
  }).catch(()=>{});
 };

 // Drafts remain strictly local on this device until explicit Submit.
 input.oninput=()=>{
  if(locked)return;
  pane.dataset.sessionDirty='1';
  writeLocal(input.value);
  pendingRequestId=null;pendingText=null;
  status.textContent='Draft saved locally on this device. Click Submit written response when ready.';
 };

 submit.onclick=async()=>{
  if(locked||submitting)return;
  const text=input.value;
  if(!text.trim()){status.textContent='Enter a written response before submitting.';return;}
  writeLocal(text);
  if(pendingText!==text||!pendingRequestId){
   pendingText=text;
   pendingRequestId=requestId();
  }
  submitting=true;pane.dataset.submitting='1';submit.disabled=true;status.textContent='Submitting written response…';
  try{
   const receipt=await studentResponseStore.submitWritten({
    assignment_id:assignment.id,
    class_id:assignment.class_id,
    assignment_version:assignmentVersion,
    text,
    expected_student_revision:studentRevision,
    client_request_id:pendingRequestId
   });
   pendingRequestId=null;pendingText=null;
   delete pane.dataset.sessionDirty;
   clearLocal();
   if(receipt?.queued){
    status.textContent=globalThis.navigator?.onLine===false
     ?'Saved on this device. Will synchronize when online.'
     :'Saved on this device. Synchronizing…';
    void hydrate(false);
   }else{
    renderServerState({
     ...receipt,
     published_feedback_data:(await studentResponseStore.getResponse(assignment.id))?.server?.published_feedback_data??null
    });
    status.textContent='Written response submitted.';
   }
  }catch(error){
   if(error.code==='PRESERVED_FOR_REVIEW'){
    pendingRequestId=null;pendingText=null;
    status.textContent='Written submission preserved for review. Open Saved work to compare.';
   }else if(error.code==='REVISION_CONFLICT'||error.code==='VERSION_MISMATCH'||error.code==='SUBMISSION_LOCKED'){
    pendingRequestId=null;pendingText=null;
    status.textContent=error.message+' Refresh to compare your local draft with the latest version.';
   }else{
    status.textContent=(error.message||'Could not submit right now.')+' Your draft is saved locally; retry when online.';
   }
  }finally{
   submitting=false;
   delete pane.dataset.submitting;
   submit.disabled=locked;
  }
 };

 let unsubscribeResponse=null;
 if(typeof studentResponseStore.subscribe==='function'){
  unsubscribeResponse=studentResponseStore.subscribe(event=>{
   if(!pane.isConnected){unsubscribeResponse?.();unsubscribeResponse=null;return;}
   if(event?.assignmentIds&&!event.assignmentIds.includes(assignment.id))return;
   if(submitting&&event?.reason==='mutation')return;
   void hydrate(false);
  });
 }
 pane.refreshWriting=()=>hydrate(true);
 await hydrate(true);
}

