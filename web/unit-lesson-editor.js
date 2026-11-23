// One ordered lesson editor per Unit: Library references, independent overrides,
// shared IndexedDB-first media, and deferred R2 binding.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';
import {createTeachingDescriptionEditor,hasTeachingDescription,renderTeachingDescription}
  from './teaching-description.js?v=20261123-rich-descriptions';

const $=id=>document.getElementById(id);
const clone=value=>structuredClone(value||[]);
const pendingKey=userId=>'clipresponse-unit-lesson-pending-v1:'+(userId||'');
const blank=()=>({
  id:crypto.randomUUID(),library_entry_id:null,
  source_title:'',source_description:[],source_asset_id:null,
  title_override:null,description_override:null,asset_override_id:null,
  video_removed:false,pending_job_id:null,local_id:null
});
const titleOf=item=>item.title_override??item.source_title;
const descriptionOf=item=>item.description_override??item.source_description;
const assetOf=item=>item.video_removed||item.pending_job_id?null:
  (item.asset_override_id??item.source_asset_id);
const videoOf=item=>!item.video_removed&&!!(item.pending_job_id||item.asset_override_id||item.source_asset_id);
const valid=item=>!!titleOf(item)?.trim()&&(videoOf(item)||hasTeachingDescription(descriptionOf(item)));

export function createUnitLessonEditor({request,storage,library,notify,onSaved}){
  const dialog=$('unit-lesson-dialog');
  const picker=$('unit-lesson-picker');
  const name=$('unit-lesson-unit-name');
  const previewTitle=$('unit-lesson-title');
  const topBox=$('unit-lesson-description');
  const inlineBox=$('unit-lesson-inline-description');
  const rows=$('unit-lesson-rows');
  let unitId=null,classId=null,revision=0,lessons=[],selectedId=null,saving=false,opening=false;
  let previewToken=0,original='',pending=[],activeUser=null;
  const inFlight=new Set();
  const current=()=>lessons.find(item=>item.id===selectedId);
  const fromQueue=()=>{try{const arr=JSON.parse(localStorage.getItem(pendingKey(activeUser))||'[]');return Array.isArray(arr)?arr:[];}catch{return [];}};
  function persistQueue(){
    try{
      if(pending.length)localStorage.setItem(pendingKey(activeUser),JSON.stringify(pending));
      else localStorage.removeItem(pendingKey(activeUser));
    }catch(error){console.warn('Could not retain lesson upload bindings:',error);}
  }
  const setStatus=(value,error=false)=>{
    const box=$('unit-lesson-status');box.textContent=value;box.classList.toggle('error',error);
  };
  function contentUpdated(id,nodes,origin){
    const lesson=lessons.find(item=>item.id===id);
    if(!lesson)return;
    // Focusing, switching rows, or saving an untouched inherited description
    // must not manufacture an override and freeze future Library updates.
    if(lesson.description_override===null &&
       JSON.stringify(nodes)===JSON.stringify(lesson.source_description))return;
    lesson.description_override=clone(nodes);
    if(id===selectedId){
      if(origin!=='top'&&document.activeElement!==topBox)topEditor.restore(id,nodes);
      if(origin!=='inline'&&document.activeElement!==inlineBox)inlineEditor.restore(id,nodes);
    }
    updateActions();
  }
  const topEditor=createTeachingDescriptionEditor({
    editor:topBox,imageInput:$('unit-lesson-top-image'),notify,
    onChange:(id,desc)=>contentUpdated(id,desc,'top')
  });
  const inlineEditor=createTeachingDescriptionEditor({
    editor:inlineBox,imageInput:$('unit-lesson-inline-image'),notify,
    onChange:(id,desc)=>contentUpdated(id,desc,'inline')
  });
  for(const [box,editor,origin] of [[topBox,topEditor,'top'],[inlineBox,inlineEditor,'inline']]){
    box.addEventListener('input',()=>{
      if(saving||!current())return;
      try{contentUpdated(selectedId,editor.get(),origin);}catch(error){notify(error.message,true);}
    });
  }
  // Use the same safe rich-text serialization and inline-image implementation
  // as the Unit and Assignment Libraries in both editing surfaces.
  for(const button of dialog.querySelectorAll('[data-unit-format]')){
    const box=button.closest('.unit-lesson-inline-tools')?inlineBox:topBox;
    button.addEventListener('mousedown',event=>event.preventDefault());
    button.addEventListener('click',()=>{
      box.focus();
      document.execCommand(button.dataset.unitFormat,false,null);
      box.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  $('unit-lesson-top-insert-image').onclick=()=>$('unit-lesson-top-image').click();
  $('unit-lesson-inline-insert-image').onclick=()=>$('unit-lesson-inline-image').click();
  function flush(){
    if(!current())return;
    // Synchronous capture before changing selection or saving, including
    // cases where the editor debounce has not fired yet.
    const active=document.activeElement===inlineBox?'inline':'top';
    const source=active==='inline'?inlineEditor:topEditor;
    try{contentUpdated(selectedId,source.get(),active);}catch(error){throw error;}
  }
  function updateActions(){
    const lesson=current(),has=!!lesson;
    for(const id of ['unit-lesson-record','unit-lesson-upload','unit-lesson-remove-video',
      'unit-lesson-remove-description','unit-lesson-save-library'])$(id).disabled=!has||saving;
    previewTitle.disabled=!has||saving;
    $('unit-lesson-description').contentEditable=String(has&&!saving);
    inlineBox.contentEditable=String(has&&!saving);
    $('unit-lesson-save-library').title='Create a uniquely titled entry in the Unit Lesson Library.';
    $('unit-lesson-selected-status').textContent=lesson
      ? (lesson.pending_job_id?'Video syncing to R2 in the background':
        lesson.library_entry_id?'Linked Library lesson · Unit overrides only':'Unit-specific lesson')
      : 'Add or select a lesson to edit it.';
    $('unit-lesson-count').textContent=lessons.length+' lesson'+(lessons.length===1?'':'s');
  }
  function showVideo(){
    const item=current(),player=$('unit-lesson-video');
    const token=++previewToken;
    player.pause();player.removeAttribute('src');player.load();
    const ref=item&&(item.pending_job_id?item.local_id:assetOf(item));
    $('unit-lesson-video-empty').hidden=!!ref;
    player.hidden=!ref;
    if(!ref){
      $('unit-lesson-video-empty').textContent=item?.pending_job_id
        ? 'This lesson video is saved locally and synchronizing.':'No video for this lesson.';
      return;
    }
    void storage.cachedPlaybackUrl(ref).then(url=>{
      if(token===previewToken&&dialog.open&&item.id===selectedId){
        player.src=url;player.load();
      }
    }).catch(error=>{
      if(token===previewToken){
        player.hidden=true;
        $('unit-lesson-video-empty').hidden=false;
        $('unit-lesson-video-empty').textContent='Video preview unavailable: '+error.message;
      }
    });
  }
  function renderRows(){
    const selected=current();
    rows.replaceChildren();
    for(const [index,item] of lessons.entries()){
      const active=item.id===selectedId;
      const row=document.createElement('article');
      row.className='unit-lesson-row'+(active?' is-selected':'');
      row.dataset.lessonId=item.id;
      const header=document.createElement('div');header.className='unit-lesson-row-header';
      const sequence=document.createElement('span');sequence.className='unit-lesson-position';
      sequence.textContent=String(index+1);
      header.append(sequence);
      if(active){
        const title=document.createElement('input');
        title.type='text';title.maxLength=200;title.className='unit-lesson-inline-title';
        title.setAttribute('aria-label','Lesson title');
        title.value=titleOf(item)||'';
        title.addEventListener('input',()=>{
          item.title_override=title.value;
          previewTitle.value=title.value;
          updateActions();
        });
        header.append(title);
      }else{
        const choose=document.createElement('button');choose.type='button';
        choose.className='unit-lesson-pick-row';
        choose.textContent=titleOf(item)||'Untitled lesson';
        choose.setAttribute('aria-label','Edit '+(titleOf(item)||'untitled lesson'));
        choose.onclick=()=>select(item.id);
        header.append(choose);
      }
      const chip=document.createElement('span');chip.className='unit-lesson-kind';
      chip.textContent=videoOf(item)?'Video'+(hasTeachingDescription(descriptionOf(item))?' + text':''):'Text';
      header.append(chip);
      const up=document.createElement('button'),down=document.createElement('button');
      up.type=down.type='button';up.textContent='↑';down.textContent='↓';
      up.className=down.className='secondary unit-lesson-move';
      up.title='Move lesson earlier';down.title='Move lesson later';
      up.setAttribute('aria-label','Move lesson up');down.setAttribute('aria-label','Move lesson down');
      up.disabled=saving||index===0;down.disabled=saving||index===lessons.length-1;
      up.onclick=()=>move(item.id,-1);down.onclick=()=>move(item.id,1);
      const remove=document.createElement('button');remove.type='button';
      remove.className='quiet danger unit-lesson-row-remove';remove.textContent='Remove';
      remove.setAttribute('aria-label','Remove lesson from this unit');
      remove.disabled=saving;
      remove.onclick=()=>removeLesson(item.id);
      header.append(up,down,remove);
      row.append(header);
      if(active){
        row.append($('unit-lesson-inline-tools'),inlineBox);
      }else{
        const content=document.createElement('div');content.className='unit-lesson-row-description';
        content.append(renderTeachingDescription(descriptionOf(item)));
        if(!hasTeachingDescription(descriptionOf(item)))content.textContent='No description';
        content.onclick=()=>select(item.id);
        row.append(content);
      }
      rows.append(row);
    }
    if(!lessons.length){
      const note=document.createElement('p');note.className='form-note';
      note.textContent='No lessons yet. Add a new lesson or choose an entry from either Library.';
      rows.append(note);
    }
    if(selected){
      const desc=descriptionOf(selected);
      topEditor.select(selected.id,desc);
      inlineEditor.select(selected.id,desc);
      previewTitle.value=titleOf(selected)||'';
    }else{
      topEditor.select(null,[]);
      inlineEditor.select(null,[]);
      previewTitle.value='';
    }
    $('unit-lesson-preview-panel').hidden=!selected;
    showVideo();updateActions();
  }
  function select(id){
    if(selectedId===id)return;
    try{flush();}catch(error){notify(error.message,true);return;}
    selectedId=id;
    renderRows();
  }
  function move(id,offset){
    try{flush();}catch(error){notify(error.message,true);return;}
    const index=lessons.findIndex(item=>item.id===id),next=index+offset;
    if(index<0||next<0||next>=lessons.length)return;
    [lessons[index],lessons[next]]=[lessons[next],lessons[index]];
    renderRows();
  }
  function removeLesson(id,{confirmRemoval=true}={}){
    if(confirmRemoval&&!window.confirm('Remove this lesson from the unit? The Library and video asset are not deleted.'))return;
    try{flush();}catch(error){notify(error.message,true);return;}
    lessons=lessons.filter(item=>item.id!==id);
    if(selectedId===id)selectedId=lessons[0]?.id||null;
    renderRows();
  }
  function removeContent(which){
    const item=current();if(!item)return;
    try{flush();}catch(error){notify(error.message,true);return;}
    const willHave=which==='video'?hasTeachingDescription(descriptionOf(item)):videoOf(item);
    if(!willHave){
      removeLesson(item.id);
      return;
    }
    if(which==='video'){
      item.video_removed=true;item.asset_override_id=null;item.pending_job_id=null;item.local_id=null;
    }else{
      item.description_override=[];
      topEditor.restore(item.id,[]);
      inlineEditor.restore(item.id,[]);
    }
    renderRows();
  }
  function add(item=blank()){
    try{flush();}catch(error){notify(error.message,true);return;}
    lessons.push(item);selectedId=item.id;renderRows();
    previewTitle.focus();
  }
  $('unit-lesson-add').onclick=()=>add();
  $('unit-lesson-remove-video').onclick=()=>removeContent('video');
  $('unit-lesson-remove-description').onclick=()=>removeContent('description');
  previewTitle.oninput=()=>{
    const item=current();if(!item)return;
    item.title_override=previewTitle.value;
    const input=rows.querySelector('.is-selected .unit-lesson-inline-title');
    if(input&&document.activeElement!==input)input.value=previewTitle.value;
    updateActions();
  };
  async function addFromLibrary(type){
    try{
      const entries=await library.listFor(type);
      $('unit-lesson-picker-title').textContent=type==='unit'?'Add from Unit Library':'Add from Assignment Library';
      const list=$('unit-lesson-picker-rows');
      list.replaceChildren();
      for(const entry of entries){
        const row=document.createElement('div');row.className='unit-lesson-picker-row';
        const label=document.createElement('div');
        const name=document.createElement('strong');name.textContent=entry.title||'Untitled';
        const sub=document.createElement('small');
        sub.textContent=(entry.job_id?'Local video syncing · ':entry.asset_id?'Video · ':'')+
          (hasTeachingDescription(entry.description)?'Rich text description':'Video lesson');
        label.append(name,sub);
        const choose=document.createElement('button');
        choose.type='button';choose.textContent='Add';choose.className='secondary';
        choose.onclick=()=>{
          const item=blank();
          // An as-yet-unsynced Library record has not been committed in D1.
          // Reuse its upload job directly, without duplicating its Blob.
          item.library_entry_id=entry.job_id&&!entry.asset_id?null:entry.id;
          item.source_title=entry.title;
          item.source_description=clone(entry.description);
          item.source_asset_id=entry.asset_id||null;
          item.pending_job_id=entry.job_id||null;
          item.local_id=entry.local_id||null;
          picker.close();
          add(item);
        };
        row.append(label,choose);list.append(row);
      }
      if(!entries.length){
        const p=document.createElement('p');p.className='form-note';
        p.textContent='No Library entries available.';list.append(p);
      }
      picker.showModal();
    }catch(error){notify('Cannot open Library: '+error.message,true);}
  }
  $('unit-lesson-add-from-unit').onclick=()=>void addFromLibrary('unit');
  $('unit-lesson-add-from-assignment').onclick=()=>void addFromLibrary('assignment');
  $('unit-lesson-picker-close').onclick=()=>picker.close();
  async function attachFile(file){
    const item=current(),selectedKey=item?.id;
    if(!item||saving)return;
    if(!file?.size||file.size>2*1024**3)throw new Error('Choose a video up to 2 GB.');
    const probe=await probeVideo(file);
    if(!(probe.duration>0&&probe.width>0&&probe.height>0))
      throw new Error('The video contains no usable media.');
    // saveVideo resolves only after IndexedDB acceptance and durable queueing.
    // Never wait for R2 when saving the lesson or unit.
    const saved=await storage.saveVideo(file,{kind:'reference',filename:file.name||'unit-lesson.webm'});
    const latest=lessons.find(row=>row.id===selectedKey);
    if(!latest){notify('Video saved locally, but the lesson was removed. Add it again if needed.',true);return;}
    latest.asset_override_id=null;
    latest.video_removed=false;
    latest.pending_job_id=saved.job_id;
    latest.local_id=saved.id;
    if(selectedId===selectedKey){showVideo();updateActions();renderRows();}
    setStatus('Video saved locally. R2 upload runs in the background.');
  }
  $('unit-lesson-upload').onclick=()=>$('unit-lesson-file').click();
  $('unit-lesson-file').onchange=event=>{
    const file=event.target.files?.[0];event.target.value='';
    if(file)void attachFile(file).catch(error=>notify(error.message,true));
  };
  $('unit-lesson-record').onclick=()=>void recordStudentSubmission({
    title:'Record a unit lesson',
    onSubmit:async file=>attachFile(file),
    onError:error=>notify(error.message,true)
  });
  $('unit-lesson-save-library').onclick=()=>void (async()=>{
    try{
      flush();
      const item=current();if(!item||!valid(item))throw new Error('Enter a title and a video or description first.');
      await library.saveLessonFromUnit({
        title:titleOf(item),description:descriptionOf(item),
        assetId:assetOf(item),jobId:item.pending_job_id,localId:item.local_id
      });
      notify('Saved to Unit Lesson Library without copying the video.');
    }catch(error){notify('Cannot save to Unit Library: '+error.message,true);}
  })();
  function editorSnapshot(){return JSON.stringify([name.value,lessons.map(item=>({
    id:item.id,source_title:item.source_title,source_description:item.source_description,
    source_asset_id:item.source_asset_id,library_entry_id:item.library_entry_id,
    title_override:item.title_override,description_override:item.description_override,
    asset_override_id:item.asset_override_id,video_removed:item.video_removed,
    pending_job_id:item.pending_job_id
  }))]);}
  function reset(){
    unitId=null;classId=null;lessons=[];selectedId=null;revision=0;original='';
    topEditor.select(null,[]);inlineEditor.select(null,[]);
    $('unit-lesson-video').pause();
    $('unit-lesson-video').removeAttribute('src');
  }
  async function open({id=null,title='',classId:courseId}={}){
    if(opening||saving)return;
    opening=true;reset();unitId=id;classId=courseId;
    name.value=title||'';
    setStatus(id?'Loading lessons…':'');
    dialog.showModal();
    try{
      if(unitId){
        const response=await request('/api/units/'+encodeURIComponent(unitId)+'/lessons');
        revision=response.revision;
        lessons=(response.lessons||[]).map(row=>({
          id:row.id,library_entry_id:row.library_entry_id,
          source_title:row.source_title,source_description:clone(row.source_description),
          source_asset_id:row.source_asset_id,
          title_override:row.title_override,description_override:row.description_override===null
            ? null:clone(row.description_override),
          asset_override_id:row.asset_override_id,video_removed:!!row.video_removed,
          pending_job_id:row.pending_job_id,local_id:pending.find(job=>
            job.unit_id===unitId&&job.lesson_id===row.id&&job.job_id===row.pending_job_id)?.local_id||null
        }));
      }
      selectedId=lessons[0]?.id||null;
      renderRows();original=editorSnapshot();setStatus('');
    }catch(error){setStatus('Could not load lessons: '+error.message,true);notify(error.message,true);}
    finally{opening=false;}
  }
  function close(){
    if(saving)return;
    try{flush();}catch(error){notify(error.message,true);return;}
    if(original!==editorSnapshot()&&!window.confirm('Discard unsaved changes to this unit?'))return;
    dialog.close();
  }
  $('unit-lesson-cancel').onclick=close;
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  function setUser(){
    const user=storage.user?.id||null;
    if(user===activeUser)return;
    activeUser=user;
    pending=fromQueue();
    resume();
  }
  async function synchronize(job){
    const key=job.unit_id+':'+job.lesson_id+':'+job.job_id;
    if(inFlight.has(key))return;
    inFlight.add(key);
    try{
      await storage.mediaSession?.ready;
      const receipt=await storage.mediaSession.awaitSynced(job.job_id);
      const assetId=receipt?.asset_id||receipt?.asset?.id||receipt?.receipt?.asset_id;
      if(!assetId)throw new Error('Uploaded video has no asset ID.');
      if(!pending.some(row=>row.unit_id===job.unit_id&&row.lesson_id===job.lesson_id&&row.job_id===job.job_id))return;
      await request('/api/units/'+encodeURIComponent(job.unit_id)+'/lessons/'+encodeURIComponent(job.lesson_id),{
        method:'PATCH',body:JSON.stringify({expected_job_id:job.job_id,asset_id:assetId})
      });
      pending=pending.filter(row=>!(row.unit_id===job.unit_id&&row.lesson_id===job.lesson_id&&row.job_id===job.job_id));
      persistQueue();
      const item=lessons.find(row=>row.id===job.lesson_id);
      if(unitId===job.unit_id&&item?.pending_job_id===job.job_id){
        item.asset_override_id=assetId;item.pending_job_id=null;item.local_id=null;
        if(selectedId===item.id){showVideo();updateActions();}
      }
    }catch(error){
      if(error.status===404||error.status===409){
        pending=pending.filter(row=>!(row.unit_id===job.unit_id&&row.lesson_id===job.lesson_id&&row.job_id===job.job_id));
        persistQueue();
      }else console.warn('Unit lesson video will retry synchronization:',error.message);
    }finally{inFlight.delete(key);}
  }
  function resume(){for(const job of pending)void synchronize(job);}
  window.addEventListener('online',resume);
  window.addEventListener('still-media-synced',resume);
  $('unit-lesson-form').addEventListener('submit',event=>void (async()=>{
    event.preventDefault();
    if(saving||opening)return;
    try{flush();}catch(error){setStatus(error.message,true);return;}
    const title=name.value.trim();
    if(!title||title.length>200){setStatus('Enter a unit name of at most 200 characters.',true);name.focus();return;}
    if(lessons.some(item=>!valid(item))){
      setStatus('Each lesson needs a title and a video or description. Remove incomplete lessons.',true);return;
    }
    saving=true;
    $('unit-lesson-save').disabled=true;
    setStatus('Saving unit…');
    try{
      if(unitId){
        await request('/api/units/'+encodeURIComponent(unitId),{
          method:'PATCH',body:JSON.stringify({title})
        });
      }else{
        const created=await request('/api/units',{
          method:'POST',body:JSON.stringify({class_id:classId,title})
        });
        unitId=created.id;
      }
      const saved=await request('/api/units/'+encodeURIComponent(unitId)+'/lessons',{
        method:'PUT',body:JSON.stringify({
          expected_revision:revision,
          lessons:lessons.map(item=>({
            id:item.id,library_entry_id:item.library_entry_id,
            source_title:item.source_title,source_description:item.source_description,
            source_asset_id:item.source_asset_id,title_override:item.title_override,
            description_override:item.description_override,
            asset_override_id:item.asset_override_id,video_removed:item.video_removed,
            pending_job_id:item.pending_job_id
          }))
        })
      });
      revision=saved.revision;
      pending=pending.filter(job=>job.unit_id!==unitId||lessons.some(item=>
        item.id===job.lesson_id&&item.pending_job_id===job.job_id));
      for(const item of lessons.filter(item=>item.pending_job_id)){
        if(!pending.some(job=>job.unit_id===unitId&&job.lesson_id===item.id&&job.job_id===item.pending_job_id))
          pending.push({unit_id:unitId,lesson_id:item.id,job_id:item.pending_job_id,local_id:item.local_id});
      }
      persistQueue();resume();
      // Save Unit returns to Classes immediately after metadata persistence.
      // No R2 wait, and no Library asset copies.
      dialog.close();
      notify(lessons.some(item=>item.pending_job_id)
        ? 'Unit saved. Lesson videos are syncing in the background.':'Unit saved.');
      void onSaved?.();
    }catch(error){setStatus('Could not save unit: '+error.message,true);notify(error.message,true);}
    finally{saving=false;$('unit-lesson-save').disabled=false;}
  })());
  return {open,setUser};
}
