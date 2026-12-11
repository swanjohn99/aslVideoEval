import {makeFeedback,clock,uid,DEFAULT_KEYS} from './core.js';
import {clearMediaPlayer,requestMediaPlayerPlay} from './media-session.js';
import {createFeedbackHandoff} from './feedback-handoff.js';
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
  panel.id='studio-evaluation-panel';panel.className='unit-reply-overlay feedback-panel';
  panel.setAttribute('aria-label','Evaluation');
  panel.style.overflowY='auto';panel.hidden=true;
  root.querySelector('.unit-comments').append(panel);
  const $=id=>fields.get(id), preview=$('feedback-clip-video');
  $('feedback-resize-handle').hidden=true;$('close-feedback').hidden=false;
  for(const id of ['feedback-text-editor','feedback-clip-edit-controls','feedback-clip-preview'])$(id).hidden=false;
  $('private-note').closest('details').hidden=false;
  for(const id of ['feedback-start','feedback-note','private-note'])$(id).readOnly=false;
  for(const id of ['editor-record','editor-upload','remove-feedback','done-feedback'])$(id).disabled=false;
  $('attached-clips').replaceChildren();$('feedback-note-display').hidden=true;$('published-feedback-text').hidden=true;
  const status=root.ownerDocument.createElement('p');status.setAttribute('role','status');panel.append(status);
  const report=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);notify(message,error);};
  const list=root.ownerDocument.createElement('div');list.className='timeline-markers';
  const add=root.ownerDocument.createElement('button');add.type='button';add.textContent='+ Add feedback';
  const publish=root.ownerDocument.createElement('button');publish.type='button';publish.className='primary small';publish.textContent='Publish';
  $('done-feedback').after(publish);
  const file=root.ownerDocument.createElement('input');file.type='file';file.accept='video/*,.mov,.mkv,.avi';file.hidden=true;
  panel.prepend(add,list,file);
  let context=null,item=null,busy=false,original='',destroyed=false;
  const pending=new Map();
  let lastTime=player.currentTime||0, pausedAt=null;
  const handoff=createFeedbackHandoff({main:player,feedback:preview,
    resolveSource:id=>storage.cachedPlaybackUrl(id),
    onReady:()=>{preview.hidden=false;$('feedback-clip-empty').hidden=true;},
    onError:message=>report(message,true)});
  const snapshot=()=>JSON.stringify(item);
  const changed=()=>Boolean(item&&snapshot()!==original);
  const hasContent=entry=>Boolean(entry&&(entry.note?.trim()||entry.private_note?.trim()||entry.clips?.length));
  const entries=()=>[...(context?.entries||[]).filter(e=>!pending.has(e.id)),...pending.values()].sort((a,b)=>a.start-b.start);
  function stage(){
    if(!changed())return;
    if(hasContent(item)||context.entries.some(e=>e.id===item.id))pending.set(item.id,structuredClone(item));
    else pending.delete(item.id);
  }
  function select(entry,automatic=false){
    item=structuredClone(entry);original=snapshot();render(automatic);
  }
  function render(automatic=false){
    list.replaceChildren();
    for(const entry of entries()){
      const button=root.ownerDocument.createElement('button');button.type='button';
      button.textContent=clock(entry.start)+(entry.status==='draft'?' · Draft':'')+(pending.has(entry.id)?' · Unsaved':'');
      button.setAttribute('aria-pressed',String(item?.id===entry.id));
      button.onclick=()=>{if(busy||!context?.canEdit())return;stage();handoff.cancel();player.pause();const next=pending.get(entry.id)||entry;player.currentTime=next.start;select(next);};
      list.append(button);
    }
    $('no-feedback').hidden=Boolean(item);$('feedback-editor').hidden=!item;
    if(!item){clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';return;}
    $('feedback-start').value=Number(item.start).toFixed(2);$('feedback-note').value=item.note||'';$('private-note').value=item.private_note||'';
    $('done-feedback').hidden=false;$('done-feedback').textContent='Done';$('remove-feedback').hidden=false;
    publish.hidden=item.status==='published';
    $('editor-library').disabled=!chooseLibrary;$('feedback-save-library').hidden=!saveLibrary||!item.clips[0]?.asset_id;
    const clip=item.clips[0];
    const attached=$('attached-clips');attached.replaceChildren();
    if(clip){
      const card=root.ownerDocument.createElement('div');card.className='attached-clip';
      const title=root.ownerDocument.createElement('div');title.className='attached-clip-title';title.textContent=clip.title||'Signed correction';
      const actions=root.ownerDocument.createElement('div');actions.className='row';
      const remove=root.ownerDocument.createElement('button');remove.type='button';remove.textContent='Remove clip';
      remove.onclick=()=>{handoff.cancel();item.clips=[];render();};
      actions.append(remove);card.append(title,actions);attached.append(card);
    }
    const asset=clip?.asset_id;
    if(preview.dataset.evaluationAsset!==(asset||'')){
      clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();
      preview.dataset.evaluationAsset=asset||'';
      if(asset&&!automatic)void storage.bindPlayer(preview,asset,{userInitiated:true,onError:e=>report(e.message,true)});
    }
    preview.hidden=!asset;$('feedback-clip-empty').hidden=!!asset;
  }
  function hasPendingWork(){return busy||changed()||pending.size>0;}
  function create(){
    if(busy||!context?.canEdit())return;
    stage();handoff.cancel();player.pause();
    const at=Math.max(0,Math.min(Number.isFinite(player.duration)?player.duration:Infinity,player.currentTime||0));
    select({...makeFeedback(at),status:'draft'});
    requestAnimationFrame(()=>$('feedback-note').focus());
  }
  function hide(){
    handoff.cancel();panel.hidden=true;item=null;original='';
    clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';
  }
  function close(force=false){
    if(!force&&(busy||((changed()||pending.size)&&!confirm('Discard unsaved feedback?'))))return false;
    hide();context=null;pending.clear();pausedAt=null;lastTime=0;return true;
  }
  async function resume(){
    hide();lastTime=player.currentTime;
    try{await (requestMediaPlayerPlay(player)||player.play());}catch(error){report(error.message,true);}
  }
  async function run(action){
    if(busy||!context?.canEdit()||!item)return;
    busy=true;panel.inert=true;
    try{await action();}catch(e){report(e.message,true);}finally{busy=false;panel.inert=false;}
  }
  async function persist(status,remove=false){
    if(!remove&&!hasContent(item))throw Error('Add text or a video before publishing feedback.');
    const current=context;
    const entry={...item,status};
    const entries=current.entries.filter(e=>e.id!==entry.id);
    if(!remove)entries.push(entry);
    await current.save(entry,remove);
    if(destroyed||context!==current)return;
    pending.delete(entry.id);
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
  async function done(){
    if(!context?.canEdit())throw Error('The selected video changed or is locked.');
    if(!hasContent(item)&&!context.entries.some(e=>e.id===item.id)){
      pending.delete(item.id);item=null;original='';
    }else if(hasContent(item)){
      if(changed()||pending.has(item.id)||!context.entries.some(e=>e.id===item.id))await persist(item.status==='published'?'published':'draft');
    }else throw Error('Remove this feedback item to delete its content.');
    // Explicit Done saves only this entry; other local edits remain available.
    if(!destroyed&&context?.canEdit())await resume();
  }
  add.onclick=create;$('close-feedback').onclick=()=>{if(!busy){stage();hide();}};
  $('feedback-start').onchange=()=>{const value=Number($('feedback-start').value);if(Number.isFinite(value)&&value>=0&&(!Number.isFinite(player.duration)||value<=player.duration)){item.start=item.end=value;}else{report('Choose a timestamp within the video.',true);$('feedback-start').value=Number(item.start).toFixed(2);}};
  $('feedback-note').oninput=()=>{item.note=$('feedback-note').value;};
  $('private-note').oninput=()=>{item.private_note=$('private-note').value;};
  $('done-feedback').onclick=()=>void run(done);
  publish.onclick=()=>void run(()=>persist('published'));
  $('remove-feedback').onclick=()=>{if(confirm('Remove this feedback item? Library clips stay available.'))void run(async()=>{if(context.entries.some(e=>e.id===item.id))await persist(item.status,true);else{pending.delete(item.id);item=null;original='';render();}});};
  $('editor-upload').onclick=()=>file.click();
  file.onchange=()=>{const chosen=file.files[0];file.value='';if(chosen)void run(()=>attach(chosen));};
  $('editor-record').onclick=()=>{void run(()=>recordStudentSubmission({submitLabel:'Save',onSubmit:attach}));};
  $('editor-library').onclick=()=>{
    const current=context,target=item?.id;
    chooseLibrary?.(entry=>{
      if(destroyed||context!==current||!current?.canEdit()||item?.id!==target)return;
      const asset=entry.asset_id;
      if(asset)item.clips=[{id:uid(),asset_id:asset,title:entry.title||'Teacher response',library_id:entry.id||null}];
      if(entry.note)item.note=entry.note;
      render();
    });
  };
  $('feedback-save-library').onclick=()=>saveLibrary?.(item.clips[0],item.note||'');
  function onTimeUpdate(){
    const now=player.currentTime||0;
    if(!context?.canEdit()||busy||player.paused||changed()||pending.size){lastTime=now;return;}
    const hit=context.entries.filter(e=>e.status==='published'||!e.status).sort((a,b)=>a.start-b.start)
      .find(e=>e.id!==pausedAt&&e.start>lastTime+.0001&&e.start<=now+.06);
    if(!hit){lastTime=now;return;}
    player.pause();pausedAt=hit.id;lastTime=hit.start;player.currentTime=hit.start;
    panel.hidden=false;select(hit,true);
    const current=context,asset=hit.clips?.[0]?.asset_id;
    if(asset){clearMediaPlayer(preview);void handoff.start(asset,()=>context===current&&current.canEdit()&&item?.id===hit.id&&player.paused&&Math.abs(player.currentTime-hit.start)<.15);}
    else handoff.cancel();
  }
  function onSeeking(){
    if(pausedAt&&Math.abs((context?.entries.find(e=>e.id===pausedAt)?.start??-1)-player.currentTime)<.15)return;
    pausedAt=null;lastTime=player.currentTime;handoff.cancel();
  }
  player.addEventListener('timeupdate',onTimeUpdate);
  player.addEventListener('seeking',onSeeking);
  function shortcut(event){
    if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.repeat||busy||!context?.canEdit()||
      event.target.closest('input,textarea,select,[contenteditable],dialog')||root.ownerDocument.querySelector('dialog[open]'))return;
    const key=event.key.toLowerCase();
    if(key===DEFAULT_KEYS.feedback){event.preventDefault();panel.hidden=false;create();}
    else if(!panel.hidden&&item&&key===DEFAULT_KEYS.record){event.preventDefault();$('editor-record').click();}
    else if(!panel.hidden&&item&&key===DEFAULT_KEYS.library){event.preventDefault();$('editor-library').click();}
    else if(key===DEFAULT_KEYS.previous||key===DEFAULT_KEYS.next){
      stage();const all=entries();if(!all.length)return;event.preventDefault();
      const index=all.findIndex(e=>e.id===item?.id),direction=key===DEFAULT_KEYS.previous?-1:1;
      const entry=all[index<0?(direction<0?all.length-1:0):(index+direction+all.length)%all.length];
      handoff.cancel();player.pause();player.currentTime=entry.start;panel.hidden=false;select(entry);
    }
  }
  root.ownerDocument.addEventListener('keydown',shortcut,true);
  return {
    open(next,{createNew=false,entryId=null,show=true}={}){
      if(destroyed||busy)return false;
      if(context?.key!==next.key){if(!close())return false;context=next;lastTime=player.currentTime||0;}
      if(!show)return true;
      stage();panel.hidden=false;status.textContent='';
      if(createNew){create();}
      else if(entries().length){const all=entries();select(all.find(e=>e.id===entryId)||all[0]);}
      else{item=null;original='';render();}
      return true;
    },
    close,hasPendingWork,
    destroy(){destroyed=true;close(true);player.removeEventListener('timeupdate',onTimeUpdate);player.removeEventListener('seeking',onSeeking);root.ownerDocument.removeEventListener('keydown',shortcut,true);panel.remove();}
  };
}
