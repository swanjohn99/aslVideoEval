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
export async function mountWrittenResponse(root,{assignment,accountId,request}){
 const key=JSON.stringify(['written-response',accountId,assignment.id,assignment.content_revision_id]);
 if(panels.has(key)){const panel=panels.get(key);root.append(panel);void panel.refreshWriting?.();return;}
 const pane=node('section');pane.assignmentId=assignment.id;pane.accountId=accountId;pane.contentRevisionId=assignment.content_revision_id;panels.set(key,pane);root.append(pane);
 const caps=await request('/api/lifecycle/capabilities',{method:'GET'}).catch(()=>null);
 const ordinary=!!caps?.assignment_submission?.active&&assignment.extra_time_seconds==null&&!assignment.quiz_question_count;
 const input=node('textarea');input.rows=8;input.maxLength=10000;input.setAttribute('aria-label','Written response');
 const status=node('p');status.setAttribute('role','status');
 const submit=node('button','Submit written response');submit.type='button';submit.dataset.writtenSubmit='true';
 submit.hidden=ordinary;
 const copy=node('button','Download local writing');copy.type='button';
 copy.onclick=()=>{const a=node('a');a.href=URL.createObjectURL(new Blob([input.value],{type:'text/plain'}));a.download='written-response.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
 pane.append(node('h2','Written response'),input,status,submit,copy);
 const accepted=node('section');accepted.hidden=true;pane.append(accepted);
 const showAccepted=response=>{accepted.hidden=!response?.submitted_at;if(!accepted.hidden)accepted.replaceChildren(node('h3','Accepted writing'),node('p',response.submitted_text||''));};
 const path='/api/student/assignments/'+encodeURIComponent(assignment.id)+'/written-response';
 let saved,revision=0,timer,dirty=false,conflicted=false,flight=Promise.resolve(),pending=null;
 const retain=()=>{try{localStorage.setItem(key,input.value);}catch{status.textContent='Local storage is unavailable. Download your writing before leaving.';}};
 try{saved=await request(path,{method:'GET'});revision=saved.response?.draft_revision||0;showAccepted(saved.response);let local;try{local=localStorage.getItem(key);}catch{}input.value=local??saved.response?.draft_text??'';dirty=input.value!==(saved.response?.draft_text||'');if(saved.feedback?.published_feedback){const published=node('section');published.dataset.writtenFeedback='true';published.append(node('h3','Teacher feedback'),node('p',saved.feedback.published_feedback));pane.append(published);}if(saved.response?.submitted_at)status.textContent='Written response submitted.';if(dirty)status.textContent='Local writing restored. Review it before submitting; the server draft differs.';if(saved.response_policy?.can_respond===false){input.readOnly=true;submit.disabled=true;status.textContent='This response is read-only. Your local writing is retained.';}}
 catch(error){try{input.value=localStorage.getItem(key)||'';}catch{}status.textContent=error.message+' Local writing remains available.';submit.disabled=true;return;}
 const save=(submitting=false)=>{
  retain();const text=input.value;
  flight=flight.catch(()=>{}).then(async()=>{
   if(conflicted)return;
   const body={text,expected_draft_revision:revision,content_revision_id:saved.content_revision_id,client_request_id:requestId()};
   // An uncertain request is retried with its exact identity before a new edit.
   const send=async operation=>request(path+(operation.submitting?'/submit':''),{method:operation.submitting?'POST':'PUT',body:JSON.stringify(operation.body)});
   status.textContent='Saving...';submit.disabled=true;
   try{if(pending){const replay=await send(pending);revision=replay.response.draft_revision;pending=null;body.expected_draft_revision=revision;}pending={body,submitting};const result=await send(pending);pending=null;revision=result.response.draft_revision;dirty=input.value!==text;status.textContent=dirty?'Draft changes not submitted.':submitting?'Written response submitted.':'Saved. Submit when ready.';}
   catch(error){if([400,403,409].includes(error.status)){conflicted=true;pending=null;}status.textContent=error.message+' Your local writing is retained. Reload to reconcile changes.';}
   finally{submit.disabled=conflicted;}
  });return flight;
 };
 pane.submissionSnapshot=async()=>{clearTimeout(timer);const text=input.value;retain();await flight;if(conflicted)throw new Error('Reconcile the writing draft before submitting.');return {text,revision};};
 input.oninput=()=>{dirty=true;retain();status.textContent='Draft changes not submitted.';clearTimeout(timer);timer=setTimeout(()=>void save(),revision?500:0);};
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
  const privateNote=node('textarea');privateNote.rows=2;privateNote.value=response.private_note||'';privateNote.setAttribute('aria-label','Private note for '+response.display_name);
  const status=node('p');status.setAttribute('role','status');let revision=response.edit_revision||0;
  const draftKey=JSON.stringify(['written-feedback',accountId,response.id,response.submission_revision]);
  if(!response.published_at){try{const local=JSON.parse(localStorage.getItem(draftKey)||'null');if(local){feedback.value=local.feedback;privateNote.value=local.private_note;status.textContent=local.revision===revision?'Local feedback draft restored.':'Local feedback draft restored; server feedback changed. Review before saving.';}}catch{}}
  feedback.readOnly=privateNote.readOnly=!!response.published_at;
  const retainFeedback=()=>{try{localStorage.setItem(draftKey,JSON.stringify({feedback:feedback.value,private_note:privateNote.value,revision}));}catch{status.textContent='Local storage is unavailable. Save feedback before navigating away.';}};
  feedback.oninput=privateNote.oninput=retainFeedback;

  pane.append(node('h3',response.display_name),node('p',response.submitted_text),node('label','Student-visible feedback'),feedback,node('label','Private note'),privateNote,status);
  for(const [action,label] of [['start','Start evaluation'],['save','Save written feedback'],['publish','Publish written feedback']]){
   const button=node('button',label);button.type='button';button.disabled=!!response.published_at;
   button.onclick=async()=>{for(const control of pane.querySelectorAll('button,textarea'))control.disabled=true;try{const result=await request('/api/teacher/written-responses/'+encodeURIComponent(response.id)+'/'+action,{method:'POST',body:JSON.stringify({expected_bundle_id:response.accepted_bundle_id,source_submission_revision:response.submission_revision,source_video_asset_id:response.source_video_asset_id||null,source_video_request_id:response.source_video_request_id||null,expected_edit_revision:revision,feedback:feedback.value,private_note:privateNote.value,client_request_id:requestId()})});revision=result.edit_revision;if(action==='start')retainFeedback();else try{localStorage.removeItem(draftKey);}catch{}status.textContent=result.published_at?'Written feedback published.':action==='start'?'Evaluation started.':'Saved.';if(result.published_at){feedback.readOnly=privateNote.readOnly=true;for(const control of pane.querySelectorAll('button'))control.disabled=true;feedback.disabled=privateNote.disabled=false;return;}}catch(error){status.textContent=error.message;retainFeedback();}for(const control of pane.querySelectorAll('button,textarea'))control.disabled=false;};pane.append(button);
  }
  root.append(pane);
 }
}
