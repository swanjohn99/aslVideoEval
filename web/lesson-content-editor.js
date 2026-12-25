import {attachPlaybackSpeedControls} from './playback-speed.js';
// Shared authoring controls for one lesson. Unit and Assignment editors supply
// their own persistence and locking policies; both reuse this DOM and handlers.
import {createTeachingDescriptionEditor,hasTeachingDescription} from './teaching-description.js';
import {recordStudentSubmission} from './student-recorder.js';

const fields={
  'video-preview':'video-preview','no-video':'no-video','title':'title',
  'description':'description','image-file':'image-file','insert-image':'insert-image',
  'record':'record','upload':'upload','video-file':'video-file',
  'remove-video':'remove-video','media-status':'media-status',
  'clear-description':'clear-description','from-unit':'from-unit',
  'from-assignment':'from-assignment','save-library':'save-library'
};
const assignmentNames={
  'unit-lesson-preview':'assignment-lesson-preview',
  'unit-lesson-title':'assignment-lesson-title',
  'unit-lesson-video-preview':'assignment-video-preview',
  'unit-lesson-no-video':'assignment-lesson-no-video',
  'unit-lesson-record':'assignment-video-record',
  'unit-lesson-upload':'assignment-video-upload',
  'unit-lesson-video-file':'assignment-video-file',
  'unit-lesson-remove-video':'assignment-video-remove',
  'unit-lesson-media-status':'assignment-video-status',
  'unit-lesson-description-label':'assignment-lesson-description-label',
  'unit-lesson-description':'assignment-lesson-description',
  'unit-lesson-image-file':'assignment-lesson-image-file',
  'unit-lesson-insert-image':'assignment-lesson-insert-image',
  'unit-lesson-clear-description':'assignment-lesson-clear-description',
  'unit-lesson-from-unit':'assignment-video-library',
  'unit-lesson-from-assignment':'assignment-video-assignment-library',
  'unit-lesson-save-library':'assignment-video-save-library',
  'unit-lesson-selection-hint':'assignment-lesson-selection-hint'
};
export function cloneLessonContentMarkup(source,target){
  if(!source||!target)throw new Error('Missing shared lesson markup.');
  const section=source.cloneNode(true);
  for(const el of [section,...section.querySelectorAll('[id]')]){
    if(el.id.startsWith('unit-lesson-')){
      el.dataset.lessonField=el.id.slice('unit-lesson-'.length);
      el.id=assignmentNames[el.id]||el.id.replace('unit-lesson-','assignment-lesson-');
    }
  }
  for(const el of section.querySelectorAll('[aria-labelledby]')){
    const key=el.getAttribute('aria-labelledby');
    if(assignmentNames[key])el.setAttribute('aria-labelledby',assignmentNames[key]);
  }
  section.setAttribute('aria-label','Assignment lesson preview and editor');
  section.querySelector('#assignment-lesson-selection-hint').textContent='One lesson per assignment';
  section.querySelector('#assignment-video-save-library').title='Save to Assignment Library';
  target.replaceChildren(section);
  return section;
}
// Move the existing editor node so its recorder, upload and Library handlers stay intact.
export function mountInlineLessonEditor(dialog,host){
  if(!host?.isConnected||dialog.open)throw new Error('Cannot open the inline lesson editor.');
  const home=document.createComment('lesson editor home');
  dialog.before(home);host.append(dialog);host.hidden=false;
  dialog.classList.add('inline-content-editor');
  return {
    show(){dialog.show();dialog.scrollIntoView({block:'start',inline:'nearest'});},
    close(){dialog.close();host.hidden=true;dialog.classList.remove('inline-content-editor');home.replaceWith(dialog);}
  };
}
// Both editors consume the same Library entry shape without copying its video.
export function libraryLessonContent(entry){
  return {
    title:String(entry.title||''),
    description:Array.isArray(entry.description)?structuredClone(entry.description):[],
    assetId:entry.asset_id||null,jobId:entry.job_id||null,localId:entry.local_id||null
  };
}
export function createLessonContentEditor({
  root,storage,notify,onTitle,onDescription,onFile,onRemoveVideo,onRemoveDescription,
  onLibrary,onSaveLibrary,onBeforeMedia=()=>true,isOpen=()=>true,
  recordTitle='Record a lesson video',canRemoveVideo=()=>true,libraryKind='unit'
}){
  if(!root)throw new Error('Lesson editor root is unavailable.');
  for(const el of root.querySelectorAll('[id]')){
    if(!el.dataset.lessonField&&el.id.startsWith('unit-lesson-'))
      el.dataset.lessonField=el.id.slice('unit-lesson-'.length);
  }
  const f=name=>root.querySelector('[data-lesson-field="'+(fields[name]||name)+'"]');
  const title=f('title'),desc=f('description'),video=f('video-preview');
  attachPlaybackSpeedControls(video);
  const imageInput=f('image-file'),status=f('media-status');
  if(status&&!status.getAttribute('role')){status.setAttribute('role','status');status.setAttribute('aria-live','polite');}
  let selectedId=null,mediaToken=0,mediaValue=null,disabled=false,selectionVersion=0,mediaBusy=false,previousAttachmentStatus=null;
  function report(error){const message=error?.message||String(error);status.textContent=message;notify(message,true);}
  function active(version,id){return version===selectionVersion&&id===selectedId&&isOpen();}
  async function acceptFile(file,version,id){
    if(!active(version,id)||disabled||mediaBusy)return;
    const previousStatus=status.textContent;
    mediaBusy=true;updateControls();status.textContent='Preparing video in local cache…';
    try{
      if(await onBeforeMedia()===false||!active(version,id)){
        if(active(version,id))status.textContent=previousStatus;
        return;
      }
      const result=await onFile?.(file);
      if(result===false&&active(version,id))status.textContent=previousStatus;
      // A confirmed replacement lock or stale selection is a silent no-op.
      // Only actual recording/storage errors should reopen the recorder.
    }finally{if(active(version,id)){mediaBusy=false;updateControls();}}
  }
  const editor=createTeachingDescriptionEditor({
    editor:desc,imageInput,notify,storage,
    toolbar:{formatButtons:root.querySelectorAll('[data-unit-format]'),
      commandFor:button=>button.dataset.unitFormat,imageButton:f('insert-image'),
      canEdit:()=>!!selectedId&&!disabled},
    onChange:(id,value)=>{if(id===selectedId&&!disabled)onDescription?.(id,value);},
    onPendingChange:pending=>{
      if(pending){
        if(status.textContent!=='Preparing attachments…')previousAttachmentStatus=status.textContent;
        status.textContent='Preparing attachments…';
      }else if(status.textContent==='Preparing attachments…'){
        status.textContent=previousAttachmentStatus??'';
        previousAttachmentStatus=null;
      }
      updateControls();
    }
  });
  title.addEventListener('input',()=>{if(selectedId&&!disabled)onTitle?.(title.value);});
  f('clear-description').onclick=()=>{
    if(!selectedId||disabled)return;
    editor.restore(selectedId,[]);
    onDescription?.(selectedId,[]);
    onRemoveDescription?.();
  };
  f('remove-video').onclick=()=>{if(selectedId&&!disabled)onRemoveVideo?.();};
  f('from-unit').onclick=()=>{if(selectedId&&!disabled&&!mediaBusy)void Promise.resolve().then(()=>onLibrary?.('unit')).catch(report);};
  f('from-assignment').onclick=()=>{if(selectedId&&!disabled&&!mediaBusy)void Promise.resolve().then(()=>onLibrary?.('assignment')).catch(report);};
  f('save-library').onclick=()=>{
    if(!selectedId||mediaBusy)return;
    if(editor.hasPending()||!editor.flush()){
      report(new Error('Files are still being prepared. Finish preparation before saving.'));
      return;
    }
    void Promise.resolve().then(()=>onSaveLibrary?.()).catch(report);
  };
  // Keep the file picker in the trusted click; validate after selection.
  f('upload').onclick=()=>{if(selectedId&&!disabled&&!mediaBusy)f('video-file').click();};
  f('video-file').addEventListener('change',event=>{
    const file=event.target.files?.[0];event.target.value='';
    if(file)void acceptFile(file,selectionVersion,selectedId).catch(report);
  });
  f('record').onclick=()=>{if(!selectedId||disabled||mediaBusy)return;
    const version=selectionVersion,id=selectedId;
    // Launch the recorder from the actual click, not after a network request.
    // Revalidate the selection and replacement lock when its Save is pressed.
    void recordStudentSubmission({
      title:recordTitle,onSubmit:file=>acceptFile(file,version,id),
      onError:report
    }).catch(report);
  };
  function stopPreview(){
    ++mediaToken;video.pause();video.removeAttribute('src');video.load();
  }
  function showMedia(next){
    mediaValue=next||null;stopPreview();
    const asset=next&&(next.localId||next.assetId);
    video.hidden=!asset;f('no-video').hidden=!!asset;
    status.textContent=next?.pendingJobId?'Saved in local cache · R2 sync in background':
      asset?'Video linked to existing resource':'No video attached';
    if(!asset)return;
    const token=mediaToken;
    void storage.cachedPlaybackUrl(asset).then(url=>{
      if(token===mediaToken&&isOpen()){video.src=url;video.load();}
    }).catch(error=>{
      if(token===mediaToken)status.textContent='Video preview unavailable: '+error.message;
    });
  }
  function syncSaveLibraryButton(has){
    const busy=mediaBusy||editor.hasPending();
    f('save-library').disabled=!has||busy;
    f('save-library').setAttribute('aria-busy',String(busy));
  }
  function updateControls(){
    const has=!!selectedId;
    title.disabled=!has;
    title.readOnly=disabled;
    title.setAttribute('aria-readonly',String(disabled));
    for(const key of ['record','upload','video-file','from-unit','from-assignment','remove-video'])
      f(key).disabled=!has||disabled||mediaBusy;
    f(libraryKind==='unit'?'from-assignment':'from-unit').hidden=true;
    f('remove-video').disabled=!has||disabled||mediaBusy||!canRemoveVideo()||
      !(mediaValue?.localId||mediaValue?.assetId||mediaValue?.pendingJobId);
    for(const key of ['insert-image','clear-description','image-file'])
      f(key).disabled=!has||disabled;
    syncSaveLibraryButton(has);
    desc.contentEditable=String(has&&!disabled);
    desc.setAttribute('aria-readonly',String(disabled));
    for(const button of root.querySelectorAll('[data-unit-format]'))button.disabled=!has||disabled;
  }
  function select(item){
    const id=item?.id||null;
    if(id!==selectedId){previousAttachmentStatus=null;selectionVersion++;mediaBusy=false;editor.select(id,item?.description||[]);selectedId=id;}
    else if(id&&!desc.contains(document.activeElement)&&!editor.hasPending())editor.restore(id,item.description||[]);
    title.value=item?.title||'';
    showMedia(item||null);
    updateControls();
  }
  function refreshMedia(item){showMedia(item||null);updateControls();}
  function setLocked(value){disabled=!!value;updateControls();}
  function setLibraryImportVisible(visible){
    f(libraryKind==='unit'?'from-unit':'from-assignment').hidden=!visible;
  }
  return {select,refreshMedia,showMedia,stopPreview,setLocked,setLibraryImportVisible,
    isMediaBusy:()=>mediaBusy,hasPendingAttachments:()=>editor.hasPending(),
    isBusy:()=>mediaBusy||editor.hasPending(),flush:()=>editor.flush(),
    restoreDescription:(id,value)=>editor.restore(id,value),editor,getDescription:()=>editor.get()};
}
