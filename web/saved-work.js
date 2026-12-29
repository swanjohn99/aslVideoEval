import {copyTextWithFeedback} from './clipboard-feedback.js';

function parseLocalStorageRow(key,accountId,versions,local){
  if(key.startsWith('["written-response-blob",')){
    const [,owner,id,version]=JSON.parse(key);
    return owner===accountId&&version!==versions.get(id)&&local.getItem(key)
      ? {id,kind:'Writing',body:local.getItem(key)}
      : null;
  }
  if(key.startsWith('clipresponse:comment-edit:')){
    const [owner,,id]=JSON.parse(key.slice('clipresponse:comment-edit:'.length));
    const edit=owner===accountId?JSON.parse(local.getItem(key)):null;
    return edit?.assignmentVersion&&edit.assignmentVersion!==versions.get(id)
      ? {id,kind:'Comment edit',body:edit.value.body}
      : null;
  }
  for(const prefix of ['clipresponse:pending-comment:','clipresponse:studio-composer-draft:']){
    const start=prefix+accountId+':assignment:';
    if(!key.startsWith(start))continue;
    const id=key.slice(start.length),work=JSON.parse(local.getItem(key));
    if(work&&(work.paused||!versions.has(id)||work.assignmentVersion!==versions.get(id)))
      return {...work,id,kind:'Comment'};
  }
  return null;
}

function collectLocalStorageRows(accountId,versions,local,rows){
  for(let i=0;i<local.length;i++){
    const key=local.key(i);
    if(!key)continue;
    try{
      const row=parseLocalStorageRow(key,accountId,versions,local);
      if(row)rows.push(row);
    }catch{/* Ignore malformed local records without removing them. */}
  }
}

function collectExtraReviewRows(reviewItems,rows){
  const commentItems=Array.isArray(reviewItems)?reviewItems:(reviewItems?.commentReviewItems||[]);
  const feedbackItems=Array.isArray(reviewItems)?[]:(reviewItems?.feedbackReviewItems||[]);
  for(const work of commentItems){
    rows.push({...work,id:work.lesson_id||work.id,source:'lesson-comment'});
  }
  for(const work of feedbackItems){
    rows.push({...work,id:work.assignment_id||work.id,source:'teacher-feedback'});
  }
}

// Work stays on this device under its original identity. A sibling is never
// inferred from a title or an access change.
export function savedWorkRows(accountId,assignments,records,local,reviewItems=[]){
  const versions=new Map(assignments.map(a=>[a.id,a.definition_revision]));
  const rows=[];
  for(const [id,record] of Object.entries(records||{})){
    for(const work of record.review||[])rows.push({...work,id,source:'student-response'});
    for(const work of record.uploads||[]){
      if(versions.get(id)!==work.assignment_version)rows.push({...work,id,source:'student-response'});
    }
    const quiz=record.pending_quiz;
    if(quiz&&(quiz.paused||versions.get(id)!==quiz.assignment_version))rows.push({...quiz,id,kind:'Quiz',source:'student-response'});
  }
  collectExtraReviewRows(reviewItems,rows);
  collectLocalStorageRows(accountId,versions,local,rows);
  return rows;
}

let unsubscribe,unsubscribeComments,unsubscribeFeedback,sequence=0;
export function mountSavedWork({storage,accountId,classes,currentAssignment,notify}){
  const button=document.getElementById('saved-work'),dialog=document.getElementById('saved-work-dialog');
  if(!button||!dialog)return;
  unsubscribe?.();
  unsubscribeComments?.();
  unsubscribeFeedback?.();
  const store=storage.studentResponseStore;
  const isTeacherView=storage.view==='teaching';
  const commentController=typeof storage.getCommentController==='function'
    ? storage.getCommentController(isTeacherView)
    : null;
  const feedbackStore=isTeacherView&&typeof storage.getTeacherFeedbackStore==='function'
    ? storage.getTeacherFeedbackStore()
    : null;
  const active=()=>storage.user?.id===accountId&&(isTeacherView
    ? storage.view==='teaching'
    : storage.view==='participating'&&storage.studentResponseStore===store);
  const read=async()=>{
    const records=store?.hydrate?await store.hydrate():{};
    const commentReview=commentController?.listReviewItems?await commentController.listReviewItems():[];
    const feedbackReview=feedbackStore?.listReviewItems?await feedbackStore.listReviewItems():[];
    const assignments=(classes?.()||[]).flatMap(c=>(c.units||[]).flatMap(u=>u.assignments||[]));
    return savedWorkRows(accountId,assignments,records,localStorage,{
      commentReviewItems:commentReview,
      feedbackReviewItems:feedbackReview
    });
  };
  const update=async()=>{
    const token=++sequence;
    const rows=await read();
    if(!active()||token!==sequence)return;
    button.hidden=!rows.length;
    button.textContent=isTeacherView
      ? 'Saved work ('+rows.length+')'
      : 'Saved work ('+rows.length+') · Contact teacher';
  };
  const refresh=()=>void update().catch(console.warn);
  unsubscribe=store?.subscribe?.(refresh)||null;
  unsubscribeComments=commentController?.subscribe?.(refresh)||null;
  unsubscribeFeedback=feedbackStore?.subscribe?.(refresh)||null;
  refresh();
  const buildDiscardHandler=work=>{
    if(!work.client_request_id)return null;
    if(work.source==='lesson-comment'&&typeof commentController?.discardReviewItem==='function'){
      return ()=>commentController.discardReviewItem(work.lesson_id||work.id,work.class_id,work.client_request_id);
    }
    if(work.source==='teacher-feedback'&&typeof feedbackStore?.discardReviewItem==='function'){
      return ()=>feedbackStore.discardReviewItem(work.assignment_id||work.id,work.student_id,work.client_request_id);
    }
    if(work.source==='student-response'&&typeof store?.discardReviewItem==='function'){
      return ()=>store.discardReviewItem(work.id,work.client_request_id);
    }
    return null;
  };
  button.onclick=async()=>{
    const rows=await read();
    if(!active())return;
    const list=dialog.querySelector('[data-saved-work-list]');
    list.replaceChildren();
    for(const work of rows){
      const entry=document.createElement('section'),heading=document.createElement('h3');
      heading.textContent=work.kind+' · '+work.id;
      entry.append(heading);
      const text=work.answers?.map(a=>a.answer).join('\n')||
        [work.body,work.privateNote?'Private note: '+work.privateNote:''].filter(Boolean).join('\n\n');
      if(text){
        const input=document.createElement('textarea');
        input.readOnly=true;input.value=text;input.setAttribute('aria-label','Saved '+work.kind);
        const copy=document.createElement('button');
        copy.textContent='Copy for review';
        copy.onclick=async()=>{
          if(!active()||!confirm('Have you reviewed the current instructions and confirmed with your teacher that you can reuse this work?'))return;
          input.select();
          const result=await copyTextWithFeedback(text,{
            successMessage:'Saved work copied to clipboard. Review before submitting.',
            errorMessage:'Could not copy saved work. Use the Copy command on the selected text.',
            notify
          });
          copy.textContent=result.ok?'Copied. Review before submitting.':'Use the Copy command on the selected text.';
        };
        entry.append(input,copy);
      }
      const target=currentAssignment?.();
      const preservedAssetId=work.asset_id||work.assetId||work.localAssetId||null;
      if(work.source==='student-response'&&(preservedAssetId||work.jobId)&&target?.definition_revision&&target.can_submit!==false&&
         (!work.class_id||target.class_id===work.class_id)){
        const send=document.createElement('button');
        send.textContent='Submit video to '+target.title;
        send.onclick=async()=>{
          if(!active()||currentAssignment()!==target||
            !confirm('Have you reviewed the current instructions for '+target.title+' and confirmed with your teacher that you want to submit this recording?'))return;
          send.disabled=true;
          try{
            const asset_id=preservedAssetId;
            if(!active()||!asset_id||currentAssignment()!==target)throw Error('Reopen the assignment to retry.');
            const receipt=await store.submitVideo({
              assignment_id:target.id,
              class_id:target.class_id,
              assignment_version:target.definition_revision,
              asset_id,
              recording_source:work.recording_source,
              mediaJobId:work.jobId||null,
              mediaAttachment:work.media_attachment||null
            });
            send.textContent=receipt?.queued?'Saved on this device · Synchronizing…':'Video submitted';
          }catch(error){send.textContent=error.message+' Retry';send.disabled=false;}
        };
        entry.append(send);
      }
      const discardFn=buildDiscardHandler(work);
      if(discardFn){
        const discard=document.createElement('button');
        discard.type='button';
        discard.textContent='Discard saved work';
        discard.setAttribute('data-saved-work-discard',String(work.client_request_id));
        discard.setAttribute('data-testid','discard-saved-work');
        discard.onclick=async()=>{
          if(!active()||!confirm('Discard this saved work permanently? This cannot be undone.'))return;
          discard.disabled=true;
          try{
            if(await discardFn()){entry.remove();refresh();}
            else discard.disabled=false;
          }catch(error){
            discard.textContent=(error?.message||'Could not discard saved work.')+' Retry';
            discard.disabled=false;
          }
        };
        entry.append(discard);
      }
      list.append(entry);
    }
    dialog.showModal();
  };
}
