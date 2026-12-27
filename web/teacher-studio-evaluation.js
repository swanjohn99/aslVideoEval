import {makeFeedback,clock,uid,DEFAULT_KEYS} from './core.js';
import {clearMediaPlayer,requestMediaPlayerPlay} from './media-session.js';
import {createFeedbackHandoff} from './feedback-handoff.js';
import {recordStudentSubmission} from './student-recorder.js';
import {studioMediaIntents} from './studio-media-intents.js';

// Shared by editable and read-only Teacher Studio evaluation timelines.
export function renderEvaluationMarkers(list,entries,{selectedId=null,unsavedIds=new Set(),onSelect}={}){
  const focused=list.ownerDocument.activeElement?.dataset?.feedbackId;
  list.replaceChildren();
  for(const entry of [...entries].sort((a,b)=>a.start-b.start)){
    const marker=list.ownerDocument.createElement('button');marker.type='button';
    marker.dataset.feedbackId=String(entry.id);
    const label=clock(entry.start)+(entry.end>entry.start?'–'+clock(entry.end):'');
    const state=unsavedIds.has(entry.id)?'Unsaved':entry.status==='draft'?'Draft':'';
    marker.textContent=label+(state?' · '+state:'');
    marker.title=label+(state?' · '+state:'')+(entry.note?' · '+entry.note:'');
    marker.setAttribute('aria-pressed',String(selectedId===entry.id));
    marker.onclick=()=>onSelect?.(entry);
    list.append(marker);
  }
  list.hidden=!entries.length;
  if(focused)[...list.children].find(button=>button.dataset.feedbackId===focused)?.focus({preventScroll:true});
}

function selectRecoveredSnapshot(saved,rows){
  let best=Array.isArray(saved?.drafts)?{drafts:saved.drafts,base:saved.base,revision:Number(saved.draftRevision)||0}:{drafts:[],base:undefined,revision:-1};
  for(const row of rows){
    const intent=row.studioIntent;
    if(!Array.isArray(intent?.drafts))continue;
    const revision=Number(intent.draftRevision)||0;
    if(revision>=best.revision)best={drafts:intent.drafts,base:intent.base,revision};
  }
  return best;
}

// Reuse the original Evaluation panel markup without mounting its retired
// single-submission app.js event handlers or duplicate document IDs.
export function mountTeacherEvaluation(root,{player,storage,notify,chooseLibrary,saveLibrary,getShortcuts=()=>DEFAULT_KEYS,allowAuthoring=true}){
  const source=root.ownerDocument.getElementById('feedback-panel');
  if(!source)return null;
  const panel=source.cloneNode(true);
  const fields=new Map([...panel.querySelectorAll('[id]')].map(node=>[node.id,node]));
  for(const [id,node] of fields)node.id='studio-evaluation-'+id;
  for(const label of panel.querySelectorAll('label[for]'))label.htmlFor='studio-evaluation-'+label.htmlFor;
  panel.id='studio-evaluation-panel';panel.className='studio-evaluation-panel feedback-panel';
  panel.setAttribute('aria-label','Evaluation');
  panel.hidden=true;
  root.querySelector('.unit-comments').append(panel);
  const $=id=>fields.get(id), preview=$('feedback-clip-video');
  $('feedback-resize-handle').remove();$('close-feedback').hidden=false;
  $('feedback-start').closest('.feedback-timestamp').classList.add('studio-evaluation-time');
  for(const id of ['feedback-text-editor','feedback-clip-edit-controls','feedback-clip-preview'])$(id).hidden=false;
  $('private-note').closest('details').hidden=false;
  for(const id of ['feedback-start','feedback-note','private-note'])$(id).readOnly=false;
  for(const id of ['editor-record','editor-upload','remove-feedback','done-feedback'])$(id).disabled=false;
  $('attached-clips').replaceChildren();$('feedback-note-display').hidden=true;$('published-feedback-text').hidden=true;
  const status=root.ownerDocument.createElement('p');status.setAttribute('role','status');status.hidden=true;$('close-feedback').after(status);
  const report=(message,error=false)=>{status.textContent=message;status.hidden=false;status.classList.toggle('error',error);notify(message,error);};
  const list=root.querySelector('[data-evaluation-markers]');
  const publish=root.ownerDocument.createElement('button');publish.type='button';publish.className='primary small';publish.textContent='Publish';
  publish.setAttribute('data-testid','publish-evaluation');
  $('done-feedback').after(publish);
  const file=root.ownerDocument.createElement('input');file.type='file';file.accept='video/*,.mov,.mkv,.avi';file.hidden=true;
  panel.prepend(file);
  let recording=false,removeClipButton=null,uploadTarget=null;
  let context=null,item=null,busy=false,original='',destroyed=false,renderedEditable=null;
  let customPanelClose=null;
  const pending=new Map();
  let mediaDrafts=null,durableSnapshot=null,draftRevision=0,activeOperation=null,mediaWaiting=false;
  const retryVideo=root.ownerDocument.createElement('button');retryVideo.type='button';
  retryVideo.textContent='Retry pending feedback video';retryVideo.hidden=true;status.after(retryVideo);
  let lastTime=player.currentTime||0, pausedAt=null;
  const handoff=createFeedbackHandoff({main:player,feedback:preview,
    resolveSource:id=>storage.cachedPlaybackUrl(id),
    onReady:()=>{preview.hidden=false;$('feedback-clip-empty').hidden=true;},
    onError:message=>report(message,true)});
  const canView=()=>Boolean(context?.canView());
  const canEdit=()=>Boolean(allowAuthoring&&canView()&&context.canEdit());
  const canMutate=()=>!busy&&canEdit();
  const snapshot=()=>JSON.stringify(item);
  const changed=()=>Boolean(canEdit()&&item&&snapshot()!==original);
  const hasContent=entry=>Boolean(entry&&(entry.note?.trim()||entry.private_note?.trim()||entry.clips?.length));
  const entries=()=>[...(context?.entries||[]).filter(e=>!pending.has(e.id)),...pending.values()].sort((a,b)=>a.start-b.start);
  function stage(){
    if(!changed())return;
    if(hasContent(item)||context.entries.some(e=>e.id===item.id))pending.set(item.id,structuredClone(item));
    else pending.delete(item.id);
  }
  function localDrafts(){
    const drafts=new Map(pending);
    if(changed())drafts.set(item.id,structuredClone(item));
    return [...drafts.values()];
  }
  const recoverable=()=>durableSnapshot!==null&&JSON.stringify(localDrafts())===durableSnapshot;
  async function rememberDrafts(){
    if(!mediaDrafts)return;
    const journal=mediaDrafts,current=context,drafts=localDrafts(),base=current.entries;
    const previous=await journal.state();
    const nextRevision=Math.max(draftRevision,Number(previous.draftRevision)||0)+1;
    await journal.saveState({...previous,drafts,base,draftRevision:nextRevision});
    if(context===current){draftRevision=nextRevision;durableSnapshot=JSON.stringify(drafts);}
  }
  async function restoreRecoveredDrafts(current,journal,saved,rows,retry){
    const {drafts,base,revision}=selectRecoveredSnapshot(saved,rows);
    draftRevision=Math.max(draftRevision,revision,Number(saved?.draftRevision)||0);
    if(base&&JSON.stringify(base)!==JSON.stringify(context.entries)){
      if(!retry)throw Error('Feedback changed. Pending video retained on this device. Use Retry pending feedback video to review.');
      if(!confirm('Feedback changed. Restore the saved local draft and attach its video for review? Use Done to save only after reviewing the current feedback.'))return false;
      draftRevision+=1;
      await journal.saveState({...saved,drafts,base:current.entries,draftRevision});
    }
    if(!changed()&&!pending.size){
      for(const draft of drafts)pending.set(draft.id,draft);
      if(item&&pending.has(item.id))select(pending.get(item.id));
      else renderTimeline();
      durableSnapshot=JSON.stringify(localDrafts());
    }
    return true;
  }
  async function recoverVideos(current,retry=false){
    if(!mediaDrafts||busy||!canEdit())return;
    const journal=mediaDrafts,operation={current,recovery:true};
    busy=true;mediaWaiting=true;activeOperation=operation;updateEditorControls();
    try{
      const saved=await journal.state(),rows=await journal.pending();
      if(destroyed||context!==current||!canEdit())return;
      if(!await restoreRecoveredDrafts(current,journal,saved,rows,retry))return;
      if(!rows.length)return;
      retryVideo.hidden=false;
      for(const row of rows){
        await attach({current,target:row.studioIntent.target},{file:{name:row.studioIntent.filename},row,journal,retry});
        if(destroyed||context!==current)return;
      }
      retryVideo.hidden=true;
    }catch(error){if(!destroyed&&context===current){report(error.message,true);retryVideo.hidden=false;}}
    finally{
      if(activeOperation===operation){busy=false;mediaWaiting=false;activeOperation=null;if(!destroyed)updateEditorControls();}
    }
  }
  retryVideo.onclick=()=>void recoverVideos(context,true);
  function select(entry,automatic=false){
    item=structuredClone(entry);original=snapshot();render(automatic);
  }
  function syncPausedMarker(){
    if(!canView())return;
    const active=player.paused&&pausedAt&&context?.entries.some(e=>e.id===pausedAt&&Math.abs(e.start-player.currentTime)<.015);
    for(const marker of list.children){
      const paused=Boolean(active&&marker.dataset.feedbackId===String(pausedAt));
      marker.classList.toggle('is-playback-feedback',paused);
      if(paused)marker.setAttribute('aria-current','true');else marker.removeAttribute('aria-current');
    }
  }
  function selectMarker(entry){
    if(!canView())return;
    stage();pausedAt=null;handoff.cancel();player.pause();
    const next=pending.get(entry.id)||entry;
    if(!context.seek(next.start))return;
    panel.hidden=false;select(next);
  }
  function renderTimeline(){
    if(!canView())return;
    const all=entries(),unsaved=new Set(pending.keys());
    if(item&&changed()){
      const index=all.findIndex(e=>e.id===item.id);
      if(index>=0){all[index]=item;unsaved.add(item.id);}
      else if(hasContent(item)){all.push(item);unsaved.add(item.id);}
    }
    renderEvaluationMarkers(list,all,{selectedId:item?.id,unsavedIds:unsaved,onSelect:selectMarker});
    syncPausedMarker();
  }
  function updateEditorControls(){
    const locked=!canMutate();
    for(const id of ['feedback-start','feedback-note','private-note'])$(id).readOnly=locked;
    for(const id of ['editor-upload','editor-record','done-feedback','remove-feedback','feedback-save-library'])$(id).disabled=locked;
    $('editor-library').disabled=locked||!chooseLibrary;
    publish.disabled=locked;
    if(removeClipButton)removeClipButton.disabled=locked;
  }
  function render(automatic=false){
    renderTimeline();
    const editable=canEdit();renderedEditable=editable;
    $('feedback-clip-edit-controls').hidden=!editable;
    $('feedback-text-editor').hidden=!editable;
    $('published-feedback-text').hidden=editable;
    $('private-note').closest('details').hidden=!allowAuthoring;
    removeClipButton=null;updateEditorControls();
    $('no-feedback').hidden=Boolean(item);$('feedback-editor').hidden=!item;
    if(!item){clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';return;}
    $('feedback-start').value=Number(item.start).toFixed(2);$('feedback-note').value=item.note||'';$('private-note').value=item.private_note||'';
    $('published-feedback-note').value=item.note||'';
    $('done-feedback').hidden=!editable;$('done-feedback').textContent='Done';$('remove-feedback').hidden=!editable;
    publish.hidden=!editable||item.status==='published';
    $('feedback-save-library').hidden=!editable||!saveLibrary||!item.clips[0]?.asset_id;
    const clip=item.clips[0];
    const attached=$('attached-clips');attached.replaceChildren();
    if(clip){
      const card=root.ownerDocument.createElement('div');card.className='attached-clip';
      const title=root.ownerDocument.createElement('div');title.className='attached-clip-title';title.textContent=clip.title||'Signed correction';
      const actions=root.ownerDocument.createElement('div');actions.className='row';
      const remove=root.ownerDocument.createElement('button');remove.type='button';remove.textContent='Remove clip';
      if(editable){
        removeClipButton=remove;remove.disabled=busy;
        remove.onclick=()=>{if(!canMutate()||!item)return;handoff.cancel();item.clips=[];render();};
        actions.append(remove);
      }
      card.append(title,actions);attached.append(card);
    }
    const subtitle=item.clip_subtitle||clip?.subtitle;
    if(subtitle&&subtitle!==item.note){
      const note=root.ownerDocument.createElement('p');note.className='muted';
      note.textContent='Clip subtitle: '+subtitle;attached.append(note);
    }
    const asset=clip?.asset_id;
    if(preview.dataset.evaluationAsset!==(asset||'')||(!automatic&&asset&&!preview.getAttribute('src'))){
      clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();
      preview.dataset.evaluationAsset=asset||'';
      if(asset&&!automatic)void storage.bindPlayer(preview,asset,{userInitiated:true,onError:e=>report(e.message,true)});
    }
    preview.hidden=!asset;$('feedback-clip-empty').hidden=!!asset||!editable;
  }
  function hasPendingWork(){
    if(busy&&!mediaWaiting)return true;
    if(mediaWaiting&&(recoverable()||(!changed()&&!pending.size)))return false;
    return !recoverable()&&(busy||changed()||pending.size>0);
  }
  function create(){
    if(busy||!canEdit())return;
    stage();pausedAt=null;handoff.cancel();player.pause();panel.hidden=false;
    const at=Math.max(0,Math.min(Number.isFinite(player.duration)?player.duration:Infinity,player.currentTime||0));
    select({...makeFeedback(at),status:'draft'});
    requestAnimationFrame(()=>$('feedback-note').focus());
  }
  function hide(){
    handoff.cancel();pausedAt=null;panel.hidden=true;item=null;original='';
    clearMediaPlayer(preview);preview.pause();preview.removeAttribute('src');preview.load();preview.dataset.evaluationAsset='';
    renderTimeline();
  }
  function close(force=false){
    if(!context)return true;
    if(!force&&hasPendingWork()){
      if(busy||!confirm('Discard unsaved feedback?'))return false;
    }
    hide();context=null;pending.clear();mediaDrafts=null;durableSnapshot=null;draftRevision=0;activeOperation=null;busy=false;mediaWaiting=false;pausedAt=null;lastTime=0;list.replaceChildren();list.hidden=true;return true;
  }
  async function resume(){
    hide();lastTime=player.currentTime;
    try{await (requestMediaPlayerPlay(player)||player.play());}catch(error){report(error.message,true);}
  }
  async function run(action){
    if(!canMutate()||!item)return;
    const operation={current:context,target:item};
    busy=true;mediaWaiting=false;activeOperation=operation;updateEditorControls();
    try{await action(operation);}
    catch(error){if(!destroyed&&context===operation.current)report(error.message,true);}
    finally{
      if(activeOperation===operation){
        busy=false;mediaWaiting=false;activeOperation=null;
        if(!destroyed){
          if(item&&renderedEditable!==canEdit())render();
          else updateEditorControls();
        }
      }
    }
  }
  async function persist({current,target},status,remove=false){
    if(!remove&&!hasContent(target))throw Error('Add text or a video before publishing feedback.');
    const entry={...target,status};
    report(remove?'Removing feedback…':'Saving feedback…');
    const entries=await current.save(entry,remove,current.entries);
    if(destroyed||context!==current||!canView())return false;
    const selectionStayed=item===target;
    pending.delete(entry.id);
    current.entries=entries.sort((a,b)=>a.start-b.start);
    if(item?.id!==entry.id)renderTimeline();
    else if(remove){item=null;original='';render();}
    else select(entry);
    await rememberDrafts();
    report(remove?'Feedback removed.':status==='draft'?'Feedback saved as draft.':'Feedback published.');
    return selectionStayed;
  }
  async function queueClip({current,target},file){
    if(destroyed||context!==current||!canEdit())throw Error('The selected video changed or is locked.');
    if(!mediaDrafts)return {saved:await storage.saveVideo(file,{kind:'reference',filename:file.name||'feedback.webm'})};
    const journal=mediaDrafts;
    const drafts=localDrafts(),base=structuredClone(current.entries),nextRevision=++draftRevision;
    const row=await journal.enqueue(file,{title:current.title,target:structuredClone(target),filename:file.name,drafts,base,draftRevision:nextRevision});
    if(context===current){durableSnapshot=JSON.stringify(drafts);mediaWaiting=true;retryVideo.hidden=false;}
    return {row,journal};
  }
  async function resolveAttachedAsset(row,journal,saved,retry){
    if(row)return journal.resolve(row,{retry});
    const synced=saved.job_id?await storage.mediaSession.awaitSynced(saved.job_id):null;
    return synced?.asset_id||synced?.asset?.id||synced?.receipt?.asset_id||saved.id;
  }
  async function attach({current,target},{file,saved,row,journal,retry=false}){
    if(destroyed||context!==current)return;
    report(row?'Video saved locally. Synchronizing… Reopen this video to resume.':'Synchronizing feedback video…');
    const asset=await resolveAttachedAsset(row,journal,saved,retry);
    if(!asset||String(asset).startsWith('local:'))throw Error('The feedback video has not synchronized.');
    if(destroyed||context!==current)return;
    if(!canEdit())throw Error('The selected video changed or is locked.');
    const clips=[{id:uid(),asset_id:asset,title:file.name||'Teacher response',library_id:null}];
    if(item?.id===target.id){item.clips=clips;render();}
    else{pending.set(target.id,{...target,clips});renderTimeline();}
    if(journal){
      const nextRevision=++draftRevision;
      await journal.complete(row,{drafts:localDrafts(),base:current.entries,draftRevision:nextRevision});
      if(context!==current)return;
      durableSnapshot=JSON.stringify(localDrafts());retryVideo.hidden=true;
    }
    report('Feedback video attached.');
  }
  async function done(operation){
    if(!canEdit())throw Error('The selected video changed or is locked.');
    if(!hasContent(item)&&!context.entries.some(e=>e.id===item.id)){
      pending.delete(item.id);item=null;original='';await rememberDrafts();
    }else if(hasContent(item)){
      if(changed()||pending.has(item.id)||!context.entries.some(e=>e.id===item.id)){
        const selectionStayed=await persist(operation,item.status==='published'?'published':'draft');
        if(!selectionStayed)return;
      }
    }else throw Error('Remove this feedback item to delete its content.');
    // Explicit Done saves only this entry; other local edits remain available.
    if(!destroyed&&canEdit())await resume();
  }
  $('close-feedback').onclick=()=>{
    if(panel.dataset.panelMode){
      if(customPanelClose&&customPanelClose()===false)return;
      closeCustomPanel();
      return;
    }
    stage();hide();
  };
  if(allowAuthoring){
  $('feedback-start').onchange=()=>{if(!canMutate()||!item)return;const value=Number($('feedback-start').value);if(Number.isFinite(value)&&value>=0&&(!Number.isFinite(player.duration)||value<=player.duration)){item.start=item.end=value;renderTimeline();}else{report('Choose a timestamp within the video.',true);$('feedback-start').value=Number(item.start).toFixed(2);}};
  $('feedback-note').oninput=()=>{if(!canMutate()||!item)return;item.note=$('feedback-note').value;renderTimeline();};
  $('private-note').oninput=()=>{if(!canMutate()||!item)return;item.private_note=$('private-note').value;renderTimeline();};
  $('done-feedback').onclick=()=>void run(done);
  publish.onclick=()=>void run(operation=>persist(operation,'published'));
  $('remove-feedback').onclick=()=>{if(canMutate()&&item&&confirm('Remove this feedback item? Library clips stay available.'))void run(async operation=>{if(context.entries.some(e=>e.id===item.id))await persist(operation,item.status,true);else{pending.delete(item.id);item=null;original='';render();await rememberDrafts();}});};
  $('editor-upload').onclick=()=>{
    if(!canMutate()||!item)return;
    uploadTarget=item;file.click();
  };
  file.onchange=()=>{
    const chosen=file.files[0],target=uploadTarget;file.value='';uploadTarget=null;
    if(chosen&&item===target)void run(async operation=>{
      report('Preparing feedback video…');
      await attach(operation,{file:chosen,...await queueClip(operation,chosen)});
    });
  };
  $('editor-record').onclick=()=>{
    void run(async operation=>{
      recording=true;
      let queued;
      try{
        await new Promise((resolve,reject)=>{
          void recordStudentSubmission({submitLabel:'Save',onClose:resolve,onSubmit:async file=>{
            queued={file,...await queueClip(operation,file)};
          }}).catch(reject);
        });
      }
      finally{recording=false;}
      // Keep the recorder available for local save errors, then sync outside its modal.
      if(queued)await attach(operation,queued);
    });
  };
  $('editor-library').onclick=()=>{
    if(!canMutate()||!item)return;
    const current=context,target=item;
    chooseLibrary?.(entry=>{
      if(destroyed||context!==current||!canMutate()||item!==target)return;
      const asset=entry.asset_id;
      if(asset)item.clips=[{id:uid(),asset_id:asset,title:entry.title||'Teacher response',library_id:entry.id||null}];
      if(entry.note)item.note=entry.note;
      render();
    });
  };
  $('feedback-save-library').onclick=()=>{
    if(!canEdit()){report('Feedback is read-only and cannot be saved to the Library.',true);return;}
    if(busy){report(mediaWaiting?'Wait for the feedback video to finish synchronizing before saving to the Library.':'Wait for the current feedback action to finish.',true);return;}
    const clip=item?.clips?.[0];
    if(!clip?.asset_id){report('Attach a feedback video before saving to the Library.',true);return;}
    if(String(clip.asset_id).startsWith('local:')){report('Wait for the feedback video to finish synchronizing before saving to the Library.',true);return;}
    if(!saveLibrary){report('Teacher Response Library is unavailable here.',true);return;}
    try{saveLibrary(clip,item.note||'');}
    catch(error){report('Could not open Teacher Response Library: '+(error?.message||error),true);}
  };
  }
  function onTimeUpdate(){
    const now=player.currentTime||0;
    if(!canView()||busy||player.paused||player.seeking||changed()||pending.size){lastTime=now;return;}
    const hit=context.entries.filter(e=>e.status==='published'||!e.status).sort((a,b)=>a.start-b.start)
      .find(e=>e.id!==pausedAt&&e.start>lastTime+.0001&&e.start<=now+.06);
    if(!hit){lastTime=now;return;}
    player.pause();pausedAt=hit.id;lastTime=hit.start;
    if(!context.seek(hit.start)){pausedAt=null;lastTime=player.currentTime;return;}
    panel.hidden=false;select(hit,true);
    const current=context,asset=hit.clips?.[0]?.asset_id;
    if(asset){clearMediaPlayer(preview);void handoff.start(asset,()=>context===current&&canView()&&item?.id===hit.id&&player.paused&&Math.abs(player.currentTime-hit.start)<.15);}
    else handoff.cancel();
  }
  function onSeeking(){
    if(pausedAt&&Math.abs((context?.entries.find(e=>e.id===pausedAt)?.start??-1)-player.currentTime)<.015)return;
    pausedAt=null;lastTime=player.currentTime;handoff.cancel();syncPausedMarker();
  }
  player.addEventListener('timeupdate',onTimeUpdate);
  player.addEventListener('seeking',onSeeking);
  player.addEventListener('play',syncPausedMarker);
  player.addEventListener('pause',syncPausedMarker);
  function shouldIgnoreShortcut(event){
    return Boolean(panel.dataset.panelMode||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||
      event.repeat||!canView()||event.target.closest('input,textarea,select,[contenteditable],dialog')||
      root.ownerDocument.querySelector('dialog[open]'));
  }
  function shortcut(event){
    if(shouldIgnoreShortcut(event))return;
    const key=event.key.toLowerCase(),keys={...DEFAULT_KEYS,...getShortcuts()};
    if(canMutate()&&key===keys.feedback){event.preventDefault();create();}
    else if(canMutate()&&!panel.hidden&&item&&key===keys.record){event.preventDefault();$('editor-record').click();}
    else if(canMutate()&&!panel.hidden&&item&&key===keys.library){event.preventDefault();$('editor-library').click();}
    else if(key===keys.previous||key===keys.next){
      stage();const all=entries();if(!all.length)return;event.preventDefault();
      const index=all.findIndex(e=>e.id===item?.id),direction=key===keys.previous?-1:1;
      const entry=all[index<0?(direction<0?all.length-1:0):(index+direction+all.length)%all.length];
      selectMarker(entry);
    }
  }
  root.ownerDocument.addEventListener('keydown',shortcut,true);
  if(!allowAuthoring){
    $('private-note').closest('details').remove();
    $('feedback-clip-edit-controls').remove();
    $('feedback-text-editor').remove();
    $('done-feedback').parentElement.remove();
    file.remove();
  }
  function refreshContext(next){
    if(!canEdit()&&pending.size){pending.clear();report('Editing is no longer available.',true);}
    // Metadata refresh must keep a newly opened blank entry available.
    const selectedWasSaved=item&&context.entries.some(entry=>entry.id===item.id);
    Object.assign(context,next);
    if(item&&(selectedWasSaved||!canEdit())){
      const latest=context.entries.find(e=>e.id===item.id);
      if(!latest)hide();
      else if(JSON.stringify(latest)!==snapshot()){handoff.cancel();select(latest);}
      else if(renderedEditable!==canEdit())render();
    }
  }
  function activateContext(next){
    if(context?.key===next.key){
      if(!canEdit()||(!changed()&&!pending.size))refreshContext(next);
      return {ok:true,activated:false};
    }
    if(!close())return {ok:false,activated:false};
    context=next;lastTime=player.currentTime||0;
    mediaDrafts=allowAuthoring&&storage.mediaSession?.userId?studioMediaIntents(storage.mediaSession,['feedback',context.key]):null;
    return {ok:true,activated:true};
  }
  function closeCustomPanel(){
    delete panel.dataset.panelMode;
    customPanelClose=null;
    panel.setAttribute('aria-label','Evaluation');
    panel.hidden=true;
  }
  function closeCustomPanelIfOpen(){
    if(panel.dataset.panelMode)closeCustomPanel();
  }
  function openCustomPanel(modeName,{label='Questions',onClose=null}={}){
    if(destroyed)return false;
    close(true);
    panel.dataset.panelMode=modeName;
    customPanelClose=onClose;
    panel.setAttribute('aria-label',label);
    $('close-feedback').hidden=false;
    panel.hidden=false;
    return true;
  }
  return {
    panel,
    openCustomPanel,
    closeCustomPanel,
    open(next,{createNew=false,entryId=null,show=true}={}){
      if(destroyed||busy||(createNew&&(!allowAuthoring||!next.canEdit())))return false;
      closeCustomPanelIfOpen();
      const {ok,activated}=activateContext(next);
      if(!ok)return false;
      if(!show){renderTimeline();if(activated&&mediaDrafts)void recoverVideos(context);return true;}
      try{
        stage();panel.hidden=false;status.textContent='';status.hidden=true;
        if(createNew){if(!canEdit())return false;create();}
        else if(entries().length){const all=entries();select(all.find(e=>e.id===entryId)||all[0]);}
        else{item=null;original='';render();}
        return true;
      }finally{if(activated&&mediaDrafts)void recoverVideos(context);}
    },
    close,hasPendingWork,isRecording(){return recording;},renderTimeline,
    destroy(){destroyed=true;close(true);handoff.destroy();player.removeEventListener('timeupdate',onTimeUpdate);player.removeEventListener('seeking',onSeeking);player.removeEventListener('play',syncPausedMarker);player.removeEventListener('pause',syncPausedMarker);root.ownerDocument.removeEventListener('keydown',shortcut,true);panel.remove();}
  };
}
