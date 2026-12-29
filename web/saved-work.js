import {copyTextWithFeedback} from './clipboard-feedback.js';

// Work stays on this device under its original identity. A sibling is never
// inferred from a title or an access change.
export function savedWorkRows(accountId,assignments,records,local){
  const versions=new Map(assignments.map(a=>[a.id,a.definition_revision]));
  const rows=[];
  for(const [id,record] of Object.entries(records)){
    for(const work of record.review||[])rows.push({...work,id});
    for(const work of record.uploads||[]){
      if(versions.get(id)!==work.assignment_version)rows.push({...work,id});
    }
    const quiz=record.pending_quiz;
    if(quiz&&(quiz.paused||versions.get(id)!==quiz.assignment_version))rows.push({...quiz,id,kind:'Quiz'});
  }
  for(let i=0;i<local.length;i++){
    const key=local.key(i);
    if(!key)continue;
    try{
      if(key.startsWith('["written-response-blob",')){
        const [,owner,id,version]=JSON.parse(key);
        if(owner===accountId&&version!==versions.get(id)&&local.getItem(key))
          rows.push({id,kind:'Writing',body:local.getItem(key)});
      }
      if(key.startsWith('clipresponse:comment-edit:')){
        const [owner,,id]=JSON.parse(key.slice('clipresponse:comment-edit:'.length));
        if(owner===accountId){
          const edit=JSON.parse(local.getItem(key));
          if(edit.assignmentVersion&&edit.assignmentVersion!==versions.get(id))
            rows.push({id,kind:'Comment edit',body:edit.value.body});
        }
      }
      for(const prefix of ['clipresponse:pending-comment:','clipresponse:studio-composer-draft:']){
        const start=prefix+accountId+':assignment:';
        if(!key.startsWith(start))continue;
        const id=key.slice(start.length),work=JSON.parse(local.getItem(key));
        if(work&&(work.paused||!versions.has(id)||work.assignmentVersion!==versions.get(id)))
          rows.push({...work,id,kind:'Comment'});
      }
    }catch{/* Ignore malformed local records without removing them. */}
  }
  return rows;
}

let unsubscribe,sequence=0;
export function mountSavedWork({storage,accountId,classes,currentAssignment,notify}){
  const button=document.getElementById('saved-work'),dialog=document.getElementById('saved-work-dialog');
  if(!button||!dialog)return;
  unsubscribe?.();
  const store=storage.studentResponseStore;
  const active=()=>storage.user?.id===accountId&&storage.view==='participating'&&storage.studentResponseStore===store;
  const read=async()=>{
    const records=await store.hydrate();
    const assignments=classes().flatMap(c=>c.units.flatMap(u=>u.assignments||[]));
    return savedWorkRows(accountId,assignments,records,localStorage);
  };
  const update=async()=>{
    const token=++sequence;
    const rows=await read();
    if(!active()||token!==sequence)return;
    button.hidden=!rows.length;
    button.textContent='Saved work ('+rows.length+') · Contact teacher';
  };
  const refresh=()=>void update().catch(console.warn);
  unsubscribe=store.subscribe(refresh);
  refresh();
  button.onclick=async()=>{
    const rows=await read();
    if(!active())return;
    const list=dialog.querySelector('[data-saved-work-list]');
    list.replaceChildren();
    for(const work of rows){
      const entry=document.createElement('section'),heading=document.createElement('h3');
      heading.textContent=work.kind+' · '+work.id;
      entry.append(heading);
      const text=work.answers?.map(a=>a.answer).join('\n')||work.body;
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
      const target=currentAssignment();
      const preservedAssetId=work.asset_id||work.assetId||work.localAssetId||null;
      if((preservedAssetId||work.jobId)&&target?.definition_revision&&target.can_submit!==false&&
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
      if(work.client_request_id&&typeof store?.discardReviewItem==='function'){
        const discard=document.createElement('button');
        discard.type='button';
        discard.textContent='Discard saved work';
        discard.setAttribute('data-saved-work-discard',String(work.client_request_id));
        discard.setAttribute('data-testid','discard-saved-work');
        discard.onclick=async()=>{
          if(!active()||!confirm('Discard this saved work permanently? This cannot be undone.'))return;
          discard.disabled=true;
          try{
            const removed=await store.discardReviewItem(work.id,work.client_request_id);
            if(removed){
              entry.remove();
              refresh();
            }else{
              discard.disabled=false;
            }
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
