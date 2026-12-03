// Unit Lesson Editor: local-first media, reference-only imports, field-specific overrides.
// A lesson with neither video nor description is removed from its unit, not its Library.
import {createTeachingDescriptionEditor,hasTeachingDescription} from './teaching-description.js';
import {probeVideo} from './cloudflare-storage.js';
import {createLessonContentEditor,libraryLessonContent,mountInlineLessonEditor} from './lesson-content-editor.js?v=20261127-add-dialog-imports';

const $=id=>document.getElementById(id);
const makeId=()=>crypto.randomUUID();
const clone=value=>JSON.parse(JSON.stringify(value||[]));
const plainText=nodes=>(nodes||[]).map(node=>{
  if(node.type==='text')return node.text||'';
  if(node.type==='img')return '[Image]';
  if(node.type==='attachment')return '[File: '+node.name+']';
  return plainText(node.children);
}).join(' ').replace(/\s+/g,' ').trim();

export function createUnitLessonEditor({request,storage,notify,pickLibrary,saveToLibrary,onSaved,onInlineClose}) {
  const dialog=$('unit-lessons-dialog'),rows=$('unit-lesson-rows');
  let inlineMount=null;
  const previewDescription=$('unit-lesson-description');
  const inlineDescription=document.createElement('div');
  inlineDescription.id='unit-lesson-inline-description';
  inlineDescription.className='teaching-library-description-editor unit-lesson-inline-editor';
  inlineDescription.setAttribute('role','textbox');
  inlineDescription.setAttribute('aria-label','Inline rich-text lesson description');
  inlineDescription.setAttribute('aria-multiline','true');
  inlineDescription.setAttribute('data-placeholder','Write lesson description…');
  const inlineImage=document.createElement('input');
  inlineImage.type='file';inlineImage.accept='image/*';inlineImage.multiple=true;inlineImage.hidden=true;
  let unitId=null,revision=0,lessons=[],selectedId=null,loadToken=0,saving=false,single=false,creating=false,loaded=false,baseline=null;
  const synchronizing=new Set();
  const localKey=()=> 'clipresponse-unit-lesson-uploads-v1:'+(storage.user?.id||'');
  function pendingUploads(){
    try {const result=JSON.parse(localStorage.getItem(localKey())||'[]');
      return Array.isArray(result)?result:[];}catch{return [];}
  }
  function storePending(items){
    try {if(items.length)localStorage.setItem(localKey(),JSON.stringify(items));
      else localStorage.removeItem(localKey());}
    catch(error){console.warn('Unable to retain pending lesson uploads:',error);}
  }
  function current(){return lessons.find(item=>item.id===selectedId)||null;}
  function effectiveTitle(item){return item.title_override??item.content?.title??item.source_title??item.base_title??'';}
  function effectiveDescription(item){return item.description_override??item.content?.description??item.source_description??item.base_description??[];}
  function effectiveAsset(item){
    return item.video_mode==='remove'?null:
      item.video_mode==='replace'?(item.asset_override_id||null):
      (item.content?.asset_id||item.source_asset_id||item.base_asset_id||null);
  }
  function hasVideo(item){return !!(effectiveAsset(item)||item.pending_job_id);}
  function isEmpty(item){return !hasVideo(item)&&!hasTeachingDescription(effectiveDescription(item));}
  function showError(message){
    const node=$('unit-lesson-error');node.textContent=message;node.hidden=false;notify(message,true);
  }
  function clearError(){$('unit-lesson-error').hidden=true;}
  function syncDescription(id,value,origin){
    const item=lessons.find(row=>row.id===id);
    if(!item)return;
    item.description_override=clone(value);
    const other=origin==='preview'?inlineDescription:previewDescription;
    if(!other.contains(document.activeElement)){
      if(origin==='preview')inlineEditor.restore(id,value);
      else previewEditor.restoreDescription(id,value);
    }
    // Never replace the edited row's DOM during input; that loses the caret.
    const summary=[...rows.querySelectorAll('[data-lesson-id]')].find(row=>row.dataset.lessonId===id)
      ?.querySelector('.unit-lesson-row-summary');
    if(summary)summary.textContent=plainText(value)||'No description';
  }
  const lessonContent=createLessonContentEditor({
    root:$('unit-lesson-preview'),storage,notify,isOpen:()=>dialog.open,
    onTitle:value=>{
      const item=current();if(!item)return;item.title_override=value;
      const row=[...rows.querySelectorAll('[data-lesson-id]')].find(el=>el.dataset.lessonId===item.id);
      if(row)row.querySelector('input').value=value;
    },
    onDescription:(id,value)=>syncDescription(id,value,'preview'),
    onFile:file=>saveVideo(file),
    onRemoveVideo:()=>{
      const item=current();if(!item)return;
      item.video_mode='remove';item.asset_override_id=null;item.pending_job_id=null;item.local_id=null;
      if(!removeIfEmpty(item)){renderVideo();renderRows();}
    },
    onRemoveDescription:()=>{
      const item=current();if(!item)return;
      item.description_override=[];inlineEditor.restore(item.id,[]);
      if(!removeIfEmpty(item))renderRows();
    },
    onLibrary:pickLibrary,onSaveLibrary:saveSelectedToLibrary,
    recordTitle:'Record a unit lesson video'
  });
  // Lesson-specific option: keep outside the shared content markup so it is
  // not cloned into the assignment editor or saved to reusable Libraries.
  const privacyOption=document.createElement('label');
  privacyOption.className='assignment-continuous-option';
  privacyOption.style.cssText='display:flex;align-items:center;gap:.5rem;margin:.65rem 0;';
  const privateComments=document.createElement('input');
  privateComments.type='checkbox';privateComments.id='unit-lesson-private-comments';
  privacyOption.append(privateComments,document.createTextNode('Make comments private'));
  $('unit-lesson-preview').after(privacyOption);
  privateComments.onchange=()=>{const item=current();if(item)item.comments_private=privateComments.checked;};
  const previewEditor=lessonContent;
  const inlineToolbar=document.createElement('div');
  inlineToolbar.className='teaching-library-formatting unit-lesson-inline-toolbar';
  inlineToolbar.setAttribute('role','toolbar');
  inlineToolbar.setAttribute('aria-label','Inline description formatting');
  for(const [label,command] of [['B','bold'],['I','italic'],['U','underline'],['•','insertUnorderedList'],['1.','insertOrderedList']]){
    const button=document.createElement('button');button.type='button';
    button.className='secondary';button.textContent=label;button.title=command;
    button.dataset.richTextFormat=command;
    inlineToolbar.append(button);
  }
  const inlineImageButton=document.createElement('button');inlineImageButton.type='button';
  inlineImageButton.className='secondary';inlineImageButton.textContent='Image';
  inlineToolbar.append(inlineImageButton,inlineImage);
  const inlineEditor=createTeachingDescriptionEditor({
    editor:inlineDescription,imageInput:inlineImage,notify,storage,
    toolbar:{formatButtons:inlineToolbar.querySelectorAll('[data-rich-text-format]'),
      imageButton:inlineImageButton,canEdit:()=>!!selectedId&&!saving},
    onChange:(id,value)=>syncDescription(id,value,'inline')
  });

  function flush(){lessonContent.flush();inlineEditor.flush();}
  const stopPreview=()=>lessonContent.stopPreview();
  function renderVideo(){
    const item=current();
    lessonContent.refreshMedia(item?{
      id:item.id,title:effectiveTitle(item),description:effectiveDescription(item),
      assetId:effectiveAsset(item),localId:item.local_id,
      pendingJobId:item.pending_job_id
    }:null);
  }
  const sourceNotice=document.createElement('div');$('unit-lesson-preview').before(sourceNotice);
  function renderPreview(){
    const item=current();
    sourceNotice.replaceChildren();
    const linked=item?.source?.mode==='link';lessonContent.setLocked(linked);
    if(item?.source?.library_id){const label=document.createElement('p');label.textContent=(linked?'Linked to Library: ':'Copied from Library: ')+item.source.library_id;sourceNotice.append(label);
      if(linked){const edit=document.createElement('a');edit.href='/library?type=lesson';edit.textContent='Edit original in Lesson Library';sourceNotice.append(edit);}
      if(linked){const copy=document.createElement('button');copy.type='button';copy.className='secondary';copy.textContent='Create a copy';copy.onclick=()=>{item.source={...item.source,mode:'copy'};renderPreview();};sourceNotice.append(copy);}}
    privateComments.checked=!!item?.comments_private;
    privateComments.disabled=!item;
    $('unit-lesson-selection-hint').textContent=item
      ?'Lesson '+(lessons.indexOf(item)+1)+' of '+lessons.length:'Add or select a lesson below';
    lessonContent.select(item?{
      id:item.id,title:effectiveTitle(item),description:effectiveDescription(item),
      assetId:effectiveAsset(item),localId:item.local_id,pendingJobId:item.pending_job_id
    }:null);
  }
  function renderRows(){
    rows.replaceChildren();
    if(single){inlineEditor.select(null,[]);return;}
    $('unit-lesson-count').textContent='('+lessons.length+')';
    if(!lessons.length){
      const empty=document.createElement('p');empty.className='form-note';
      empty.textContent='No lessons yet. Add a lesson or choose one from either Library.';
      rows.append(empty);return;
    }
    for(const [index,item] of lessons.entries()){
      const row=document.createElement('article');row.className='unit-lesson-row';
      row.dataset.lessonId=item.id;row.tabIndex=0;
      const selected=item.id===selectedId;
      row.classList.toggle('is-selected',selected);
      row.setAttribute('aria-label','Lesson '+(index+1)+': '+effectiveTitle(item));
      const head=document.createElement('div');head.className='unit-lesson-row-head';
      const position=document.createElement('span');position.className='unit-lesson-position';
      position.textContent=String(index+1)+'.';
      const name=document.createElement('input');name.value=effectiveTitle(item);
      name.readOnly=item.source?.mode==='link';
      name.maxLength=200;name.placeholder='Lesson title';name.setAttribute('aria-label','Lesson '+(index+1)+' title');
      name.addEventListener('input',()=>{
        item.title_override=name.value;
        if(item.id===selectedId)$('unit-lesson-title').value=name.value;
      });
      const summary=document.createElement('span');summary.className='unit-lesson-row-summary';
      summary.textContent=plainText(effectiveDescription(item))||'No description';
      const kind=document.createElement('span');kind.className='unit-lesson-video-indicator';
      kind.textContent=hasVideo(item)?'▶ Video':'▤ Text';
      const controls=document.createElement('div');controls.className='unit-lesson-row-controls';
      function control(label,handler,disabled=false){
        const button=document.createElement('button');button.type='button';button.className='secondary';
        button.textContent=label;button.disabled=disabled;
        button.addEventListener('click',event=>{event.stopPropagation();handler();});
        controls.append(button);
      }
      control('↑',()=>move(item,-1),index===0);
      control('↓',()=>move(item,1),index===lessons.length-1);
      control('Remove',()=>remove(item));
      head.append(position,name,kind,controls);
      row.append(head,summary);
      if(selected&&item.source?.mode!=='link'){
        const expanded=document.createElement('div');expanded.className='unit-lesson-row-expanded';
        const caption=document.createElement('strong');caption.textContent='Description — rich text';
        expanded.append(caption,inlineToolbar,inlineDescription);
        row.append(expanded);
        inlineEditor.select(item.id,effectiveDescription(item));
      }
      row.addEventListener('click',event=>{
        if(!event.target.closest('input,button,[contenteditable]'))select(item.id);
      });
      row.addEventListener('keydown',event=>{
        if(event.target===row&&(event.key==='Enter'||event.key===' ')){
          event.preventDefault();select(item.id);
        }
      });
      rows.append(row);
    }
  }
  function render(){renderRows();renderPreview();}
  function select(id){
    if(selectedId===id)return;
    flush();selectedId=id;clearError();render();
  }
  function move(item,direction){
    flush();
    const index=lessons.indexOf(item),next=index+direction;
    if(index<0||next<0||next>=lessons.length)return;
    [lessons[index],lessons[next]]=[lessons[next],lessons[index]];
    renderRows();$('unit-lesson-selection-hint').textContent='Lesson '+(lessons.indexOf(current())+1)+' of '+lessons.length;
  }
  function remove(item){
    flush();lessons=lessons.filter(row=>row!==item);
    if(item.id===selectedId)selectedId=lessons[0]?.id||null;
    render();
  }
  function removeIfEmpty(item){
    if(!single&&isEmpty(item)){remove(item);notify('Lesson removed because it has no video or description.');return true;}
    return false;
  }
  function add(){
    flush();
    const item={id:makeId(),base_title:'',base_description:[],base_asset_id:null,
      title_override:'',description_override:[],video_mode:'inherit',asset_override_id:null,
      pending_job_id:null,local_id:null,source_library_id:null,source_feedback_id:null};
    lessons.push(item);selectedId=item.id;render();
    $('unit-lesson-title').focus();
  }
  function importLibraryEntry(entry){
    if(!unitId||!loaded)return;
    flush();
    const imported=libraryLessonContent(entry);
    if(!single&&!current())add();
    let item=current();
    if(!item)return;
    item.source=entry.content_revision_id?{mode:entry.reuse_mode||'copy',library_id:entry.id,revision_id:entry.content_revision_id}:null;
    item.title_override=imported.title;item.description_override=clone(imported.description);
    item.video_mode='replace';item.asset_override_id=imported.assetId;
    item.pending_job_id=imported.jobId;item.local_id=imported.localId;
    render();
    notify('Imported from '+(entry.library_type==='assignment'?'Assignment':'Lesson')+' Library.');
    if(creating&&inlineMount)$('unit-lesson-title').focus({preventScroll:true});
  }
  function serialize(item){
    const content={title:effectiveTitle(item).trim(),description:effectiveDescription(item),asset_id:effectiveAsset(item)};
    const original=item.content;
    const changed=!original||content.title!==original.title||
      JSON.stringify(content.description)!==JSON.stringify(original.description)||
      content.asset_id!==original.asset_id||
      (item.pending_job_id||null)!==(item.original_pending_job_id||null);
    return {
      ...(item.content_revision_id?{content_revision_id:item.content_revision_id}:{}),
      ...(item.source?.mode==='link'||(item.source?.mode==='copy'&&item.reuse_mode==='link')?{source:item.source}:changed?{content}:{}),
      id:item.id,source_library_id:item.source_library_id||null,
      source_feedback_id:item.source_feedback_id||null,base_title:item.base_title||effectiveTitle(item),
      title_override:item.title_override,
      description_override:item.description_override,
      video_mode:item.video_mode,
      asset_override_id:item.video_mode==='replace'?item.asset_override_id:null,
      pending_job_id:item.pending_job_id||null,
      comments_private:!!item.comments_private
    };
  }
  function draftSnapshot(){
    return JSON.stringify({title:$('unit-lessons-unit-title').value,
      lessons:single?lessons.filter(item=>item.id===selectedId).map(serialize):lessons.map(serialize)});
  }
  // Use the same revision-checked serializer as the full lesson editor.
  async function renameLesson(id,lessonId,title,expectedRevision=null){
    const result=await request('/api/units/'+encodeURIComponent(id)+'/lessons');
    const items=result.lessons||[];
    const item=items.find(value=>value.id===lessonId);
    if(!item)throw new Error('This lesson is no longer available.');
    if(item.source?.mode==='link')throw new Error('Edit this linked lesson in Lesson Library.');
    if(expectedRevision&&expectedRevision!==item.content_revision_id)throw new Error('Lesson changed. Refresh before renaming.');
    item.title_override=title;
    for(const row of items)row.original_pending_job_id=row.pending_job_id||null;
    return request('/api/units/'+encodeURIComponent(id)+'/lessons',{
      method:'PUT',body:JSON.stringify({revision:result.unit.revision||0,title:result.unit.title,lessons:items.map(serialize)})
    });
  }
  function close({redraw=true}={}){
    ++loadToken;stopPreview();
    const mounted=inlineMount;inlineMount=null;
    if(mounted)mounted.close();else dialog.close();
    previewEditor.select(null,[]);inlineEditor.select(null,[]);
    unitId=null;lessons=[];selectedId=null;loaded=false;
    baseline=null;
    if(mounted&&redraw)onInlineClose?.();
  }
  function dismissInline({redraw=true}={}){
    if(!dialog.open)return true;
    if(saving||lessonContent.isMediaBusy())return false;
    flush();
    if(loaded&&baseline!==null&&draftSnapshot()!==baseline && !confirm('Discard unsaved lesson changes?'))return false;
    close({redraw});return true;
  }
  async function open({id,title,lessonId=null,addNew=false,inlineHost=null}){
    if(!id||dialog.open)return;
    if(inlineHost)inlineMount=mountInlineLessonEditor(dialog,inlineHost);
    const token=++loadToken;unitId=id;revision=0;lessons=[];selectedId=null;loaded=false;
    single=!!(addNew||lessonId);creating=addNew;
    lessonContent.setLibraryImportVisible(!addNew);
    dialog.classList.toggle('single-lesson-editor',single);
    dialog.classList.toggle('hierarchy-content-modal',!!lessonId&&!inlineMount);
    $('lesson-dialog-close').hidden=!(lessonId&&!inlineMount);
    $('unit-lesson-management').hidden=single;
    $('unit-lessons-heading').textContent=addNew?'Add lesson':lessonId?'Edit lesson':'Manage lessons';
    $('unit-lessons-save').textContent=lessonId?'Save changes':single?'Save':'Save lessons';
    $('unit-lessons-save').disabled=true;
    $('unit-lesson-delete').hidden=!lessonId;
    $('unit-lesson-delete').disabled=true;
    render();clearError();$('unit-lessons-unit-title').value=title||'';
    $('unit-lesson-selection-hint').textContent='Loading lessons…';
    if(inlineMount)inlineMount.show();else dialog.showModal();
    try{
      const result=await request('/api/units/'+encodeURIComponent(id)+'/lessons');
      if(token!==loadToken||!dialog.open)return;
      revision=result.unit.revision||0;
      $('unit-lessons-unit-title').value=result.unit.title||title||'';
      const queue=pendingUploads();
      lessons=(result.lessons||[]).map(lesson=>({
        ...lesson,original_pending_job_id:lesson.pending_job_id||null,source_title:lesson.source_title||null,
        source_description:lesson.source_description||null,
        source_asset_id:lesson.source_asset_id||null,
        local_id:queue.find(upload=>upload.unitId===id&&upload.lessonId===lesson.id)?.localId||null
      }));
      if(lessonId&&!lessons.some(item=>item.id===lessonId))throw new Error('This lesson is no longer available.');
      selectedId=lessons.find(item=>item.id===lessonId)?.id||lessons[0]?.id||null;
      loaded=true;$('unit-lessons-save').disabled=false;
      $('unit-lesson-delete').disabled=!lessonId;
      if(addNew){add();baseline=draftSnapshot();return;}
      render();
      baseline=draftSnapshot();
    }catch(error){if(token===loadToken)showError('Could not load unit lessons: '+error.message);}
  }
  async function save({deleteSelected=false}={}){
    if(!unitId||saving||!loaded||lessonContent.isMediaBusy())return;
    if(deleteSelected&&(!single||creating||!current()))return;
    const deletedId=deleteSelected?selectedId:null;
    if(!deleteSelected)flush();
    clearError();
    if(single&&creating&&(!current()||isEmpty(current()))){showError('Add a video or description first.');return;}
    const title=$('unit-lessons-unit-title').value.trim();
    if(!title){showError('Enter a unit title.');$('unit-lessons-unit-title').focus();return;}
    const valid=[];
    for(const item of lessons){
      if(item.id===deletedId)continue;
      if(isEmpty(item)&&(!item.content_revision_id||serialize(item).content))continue; // Only remove a lesson if its content was actually cleared.
      if(!effectiveTitle(item).trim()){select(item.id);showError('Each lesson needs a title.');return;}
      valid.push(item);
    }
    saving=true;$('unit-lessons-save').disabled=true;$('unit-lesson-delete').disabled=true;
    $('unit-lessons-cancel').disabled=true;
    try{
      const id=unitId;
      const result=await request('/api/units/'+encodeURIComponent(id)+'/lessons',{
        method:'PUT',body:JSON.stringify({revision,title,lessons:valid.map(serialize)})
      });
      revision=result.revision;
      const all=pendingUploads().filter(item=>item.unitId!==id);
      for(const lesson of valid){
        if(lesson.pending_job_id)all.push({unitId:id,lessonId:lesson.id,
          jobId:lesson.pending_job_id,localId:lesson.local_id||null});
      }
      storePending(all);
      close();
      notify(deleteSelected?'Lesson deleted.':single?'Lesson saved successfully.':'Unit saved successfully. Videos continue synchronizing in the background.');
      void onSaved?.();
      resume();
    }catch(error){showError(error.message);}
    finally{saving=false;$('unit-lessons-save').disabled=false;$('unit-lesson-delete').disabled=!loaded;$('unit-lessons-cancel').disabled=false;}
  }
  async function saveVideo(file){
    const item=current();
    if(!item)return;
    if(!file||!file.size||file.size>2*1024**3)throw new Error('Choose a video up to 2 GB.');
    const media=await probeVideo(file);
    if(!(media.duration>0&&media.width>0&&media.height>0))
      throw new Error('The selected video does not contain usable media.');
    const saved=await storage.saveVideo(file,{kind:'reference',filename:file.name||'unit-lesson.webm'});
    if(!lessons.includes(item))return false;
    item.video_mode='replace';item.asset_override_id=null;
    item.pending_job_id=saved.job_id;item.local_id=saved.id;
    renderVideo();renderRows();
    notify('Video saved in local cache. Saving the unit links its asynchronous R2 upload.');
    return true;
  }
  async function saveSelectedToLibrary(){
    flush();const item=current();
    if(!item)return;
    const name=effectiveTitle(item).trim(),description=clone(effectiveDescription(item));
    if(!name){showError('Enter a title before saving to the Lesson Library.');return;}
    if(!hasVideo(item)&&!hasTeachingDescription(description)){
      showError('Add a video or description first.');return;
    }
    try{
      await saveToLibrary({
        type:'unit',assetId:effectiveAsset(item),
        jobId:item.pending_job_id||null,localId:item.local_id||null,
        title:name,description
      });
      notify('Saved to Lesson Library. Existing video resources were linked, not copied.');
    }catch(error){showError(error.message);}
  }
  function resume(){
    for(const pending of pendingUploads()){
      const key=pending.unitId+':'+pending.lessonId;
      if(synchronizing.has(key)||!pending.jobId)continue;
      synchronizing.add(key);
      void (async()=>{
        try{
          await storage.mediaSession?.ready;
          const finished=await storage.mediaSession.awaitSynced(pending.jobId);
          const assetId=finished?.asset_id||finished?.asset?.id||finished?.receipt?.asset_id;
          if(!assetId)throw new Error('Upload has not produced a server asset.');
          // The saved lesson may be deleted/replaced in another browser before sync.
          await request('/api/units/'+encodeURIComponent(pending.unitId)+'/lessons/'+
            encodeURIComponent(pending.lessonId)+'/media',{
              method:'PATCH',body:JSON.stringify({job_id:pending.jobId,asset_id:assetId})
            });
          storePending(pendingUploads().filter(item=>
            !(item.unitId===pending.unitId&&item.lessonId===pending.lessonId&&item.jobId===pending.jobId)));
          const active=lessons.find(item=>item.id===pending.lessonId);
          if(active&&unitId===pending.unitId&&active.pending_job_id===pending.jobId){
            active.pending_job_id=null;
            if(active.video_mode==='replace')active.asset_override_id=assetId;
            else active.base_asset_id=assetId;
            renderVideo();renderRows();
          }
        }catch(error){
          if(/no longer linked|unavailable|not found/i.test(error.message||'')){
            storePending(pendingUploads().filter(item=>
              !(item.unitId===pending.unitId&&item.lessonId===pending.lessonId&&item.jobId===pending.jobId)));
          }else console.warn('Lesson media upload will retry:',error.message);
        }finally{synchronizing.delete(key);}
      })();
    }
  }

  $('unit-lesson-add').onclick=add;
  $('unit-lessons-cancel').onclick=()=>{
    if(saving||lessonContent.isMediaBusy())return;
    dismissInline();
  };
  $('lesson-dialog-close').onclick=()=>dismissInline();
  $('unit-lessons-save').onclick=()=>void save();
  $('unit-lesson-delete').onclick=()=>{
    if(saving||!loaded||!single||creating||!current())return;
    if(confirm('Delete this lesson from the unit? Library entries will be kept.'))void save({deleteSelected:true});
  };
  // Cancel via Escape must also invalidate outstanding preview/load callbacks.
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!saving&&!lessonContent.isMediaBusy()){dismissInline();}});
  window.addEventListener('online',resume);
  window.addEventListener('still-media-synced',resume);
  return {open,close,renameLesson,importLibraryEntry,resume,dismissInline,isInline:()=>!!inlineMount,isOpen:()=>dialog.open};
}
