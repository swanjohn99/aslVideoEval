import {makeFeedback,clock,uid} from './core.js';
import {clearMediaPlayer} from './media-session.js';
import {recordStudentSubmission} from './student-recorder.js';

// Reuse the original Evaluation panel markup without mounting its retired
// single-submission app.js event handlers or duplicate document IDs.
export function mountTeacherEvaluation(root,{player,storage,notify,chooseLibrary,saveLibrary}){
  const source=root.ownerDocument.getElementById('feedback-panel');
  if(!source)return null;
  const panel=source.cloneNode(true);
  const fields=new Map([...panel.querySelectorAll('[id]')].map(node=>[node.id,node]));
  for(const [id,node] of fields)node.id='studio-evaluation-'+id;
  for(const label of panel.querySelectorAll('label[for]'))label.htmlFor='studio-evaluation-'+label.htmlFor;
  panel.id='studio-evaluation-panel';panel.className='unit-reply-overlay';
  panel.style.overflowY='auto';panel.hidden=true;
  root.querySelector('.unit-comments').append(panel);
  const $=id=>fields.get(id), preview=$('feedback-clip-video');
  $('feedback-resize-handle').hidden=true;$('close-feedback').hidden=false;
  for(const id of ['feedback-text-editor','feedback-clip-edit-controls','feedback-clip-preview'])$(id).hidden=false;
  $('private-note').closest('details').hidden=false;
  for(const id of ['feedback-start','feedback-note','private-note'])$(id).readOnly=false;
  for(const id of ['editor-record','editor-upload','remove-feedback','done-feedback'])$(id).disabled=false;
  $('attached-clips').replaceChildren();$('feedback-note-display').hidden=true;$('published-feedback-text').hidden=true;
  const status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
  const report=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);notify(message,error);};
  const list=document.createElement('div');list.className='timeline-markers';
  const add=document.createElement('button');add.type='button';add.textContent='+ Add feedback';
  const publish=document.createElement('button');publish.type='button';publish.className='primary small';publish.textContent='Publish';
  $('done-feedback').after(publish);
  const file=document.createElement('input');file.type='file';file.accept='video/*';file.hidden=true;
  panel.prepend(add,list,file);
  let context=null,item=null,busy=false,original='',destroyed=false;
  const snapshot=()=>JSON.stringify(item);
  const changed=()=>Boolean(item&&snapshot()!==original);
  function select(entry){
    item=structuredClone(entry);original=snapshot();render();
  }
  function render(){
    list.replaceChildren();
    for(const entry of context?.entries||[]){
      const button=document.createElement('button');button.type='button';
      button.textContent=clock(entry.start)+(entry.status==='draft'?' · Draft':'');
      button.setAttribute('aria-pressed',String(item?.id===entry.id));
      button.onclick=()=>{if(busy||!discard())return;player.pause();player.currentTime=entry.start;select(entry);};
      list.append(button);
    }
    $('no-feedback').hidden=Boolean(item);$('feedback-editor').hidden=!item;
    if(!item){clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';return;}
    $('feedback-start').value=item.start;$('feedback-note').value=item.note||'';$('private-note').value=item.private_note||'';
    $('done-feedback').hidden=false;$('done-feedback').textContent=item.status==='published'?'Save':'Done';$('remove-feedback').hidden=!context.entries.some(entry=>entry.id===item.id);
    publish.hidden=item.status==='published';
    $('editor-library').disabled=!chooseLibrary;$('feedback-save-library').hidden=!saveLibrary||!item.clips[0]?.asset_id;
    const asset=item.clips[0]?.asset_id;
    if(preview.dataset.evaluationAsset!==(asset||'')){
      clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();
      preview.dataset.evaluationAsset=asset||'';
      if(asset)void storage.bindPlayer(preview,asset,{userInitiated:true,onError:e=>report(e.message,true)});
    }
    preview.hidden=!asset;$('feedback-clip-empty').hidden=!!asset;
  }
  function discard(){return !changed()||confirm('Discard unsaved feedback?');}
  function create(){if(busy||!discard())return;player.pause();select({...makeFeedback(player.currentTime||0),status:'draft'});}
  function close(force=false){
    if(!force&&(busy||!discard()))return false;
    panel.hidden=true;context=null;item=null;clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';return true;
  }
  async function run(action){
    if(busy||!context||!item)return;
    busy=true;panel.inert=true;
    try{await action();}catch(e){report(e.message,true);}finally{busy=false;panel.inert=false;}
  }
  async function persist(status,remove=false){
    if(!remove&&(!item.note?.trim()&&!item.private_note?.trim()&&!item.clips.length))throw Error('Add text or a video before saving feedback.');
    const current=context;
    const entry={...item,status};
    const entries=current.entries.filter(e=>e.id!==entry.id);
    if(!remove)entries.push(entry);
    await current.save(entry,remove);
    if(destroyed||context!==current)return;
    current.entries=entries.sort((a,b)=>a.start-b.start);
    if(remove){item=null;original='';render();}else select(entry);
    report(remove?'Feedback removed.':status==='draft'?'Feedback saved as draft.':'Feedback published.');
  }
  async function attach(file){
    const current=context,target=item?.id;
    if(!current||!target)throw Error('Select a feedback timestamp first.');
    const saved=await storage.saveVideo(file,{kind:'reference',filename:file.name||'feedback.webm'});
    const synced=saved.job_id?await storage.mediaSession.awaitSynced(saved.job_id):null;
    const asset=synced?.asset_id||synced?.asset?.id||synced?.receipt?.asset_id||saved.id;
    if(!asset||String(asset).startsWith('local:'))throw Error('The feedback video has not synchronized.');
    if(destroyed||context!==current||item?.id!==target)throw Error('Feedback selection changed.');
    item.clips=[{id:uid(),asset_id:asset,title:file.name||'Teacher response',library_id:null}];render();
  }
  add.onclick=create;$('close-feedback').onclick=()=>close();
  $('feedback-start').onchange=()=>{const value=Number($('feedback-start').value);if(Number.isFinite(value)&&value>=0){item.start=item.end=value;}else $('feedback-start').value=item.start;};
  $('feedback-note').oninput=()=>{item.note=$('feedback-note').value;};
  $('private-note').oninput=()=>{item.private_note=$('private-note').value;};
  $('done-feedback').onclick=()=>void run(()=>persist(item.status==='published'?'published':'draft'));
  publish.onclick=()=>void run(()=>persist('published'));
  $('remove-feedback').onclick=()=>{if(confirm('Remove this feedback?'))void run(()=>persist(item.status,true));};
  $('editor-upload').onclick=()=>file.click();
  file.onchange=()=>{const chosen=file.files[0];file.value='';if(chosen)void run(()=>attach(chosen));};
  $('editor-record').onclick=()=>{void run(()=>recordStudentSubmission({title:'Record teacher feedback',defaultNoAudio:true,submitLabel:'Save',onSubmit:attach}));};
  $('editor-library').onclick=()=>{
    const current=context,target=item?.id;
    chooseLibrary?.(entry=>{
      if(destroyed||context!==current||item?.id!==target)return;
      const asset=entry.asset_id;
      if(asset)item.clips=[{id:uid(),asset_id:asset,title:entry.title||'Teacher response',library_id:entry.id||null}];
      if(entry.note)item.note=entry.note;
      render();
    });
  };
  $('feedback-save-library').onclick=()=>saveLibrary?.(item.clips[0],item.note||'');
  return {
    open(next,{createNew=false,entryId=null}={}){
      if(destroyed||busy||!discard())return false;
      context=next;panel.hidden=false;status.textContent='';
      if(createNew){item=null;create();}
      else if(next.entries.length){select(next.entries.find(e=>e.id===entryId)||next.entries[0]);}
      else{item=null;original='';render();}
      return true;
    },
    close,hasPendingWork:()=>busy||changed(),
    destroy(){destroyed=true;close(true);panel.remove();}
  };
}
