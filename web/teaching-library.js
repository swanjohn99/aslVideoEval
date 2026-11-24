import {mountTeachingLibrary} from './teaching-library-markup.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
// Unit Lesson and Assignment Libraries share the durable media queue, never
// duplicate the underlying Blob, and keep only pending-upload metadata locally.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';
import {createTeachingDescriptionEditor,hasTeachingDescription} from './teaching-description.js?v=20261123-rich-descriptions';
import {filterLibraryEntries,libraryTagCounts} from './shared-library-operations.js';
import {exportTeachingLibraryFolder,previewTeachingLibraryFolder} from './teaching-library-transfer.js';

const $ = id => document.getElementById(id);
const titleFor = type => ({unit:'Lesson Library',assignment:'Assignment Library',response:'Teacher Response Library'})[type];
const validType = type => !!titleFor(type);

export function createTeachingLibrary({request, storage, notify, onChoose, onOpen, onClose, pendingNamespace='teaching', canChoose=()=>true}) {
  if (!$('teaching-library-page')) mountTeachingLibrary($('teaching-library-host'));
  let currentType = 'unit', choosing = false, serverEntries = [], pending = [];
  let previewKey = null, selectedId = null, loadSequence = 0;
  let viewMode = 'list', saving = false, favoritesOnly = false;
  const selectedTags=new Set();
  const togglingFavorites=new Set();
  const newEditor = () => ({
    editorKey:crypto.randomUUID(),id:null,library_type:currentType,
    title:'',tags:[],description:[],favorite:false,asset_id:null,job_id:null,local_id:null
  });
  let editor = newEditor();
  const snapshot = item => JSON.stringify([
    item.title||'', item.tags||[], item.description||[],
    item.asset_id||null, item.job_id||null, item.local_id||null
  ]);
  let baseline = snapshot(editor);
  const dirty = () => snapshot(editor)!==baseline;
  const mediaExists = item => !!(item.asset_id || item.job_id || item.local_id);
  const complete = item => !!String(item.title||'').trim() &&
    (mediaExists(item) || hasTeachingDescription(item.description));
  const duplicate = (title,exceptId=null) => entries().find(entry =>
    entry.library_type===currentType && entry.id!==exceptId &&
    normalizedTitle(entry.title)===normalizedTitle(title));
  const resetEditor = item => {
    editor=item ? {...item,editorKey:crypto.randomUUID(),
      tags:[...(item.tags||[])],description:structuredClone(item.description||[])} : newEditor();
    selectedId=item?.id||null;
    baseline=snapshot(editor);
    $('teaching-library-title').value=editor.title||'';
    $('teaching-library-new-tag-input').value='';
    $('teaching-library-validation-error').hidden=true;
  };
  const confirmDiscard = () => {
    if(saving)return false;
    descriptionEditor.flush();
    return !dirty() || window.confirm('Discard unsaved changes?');
  };
  const page = $('teaching-library-page');
  attachPlaybackSpeedControls($('teaching-library-preview'));
  const syncing = new Set();
  const storageKey = () => 'clipresponse-'+pendingNamespace+'-library-pending-v1:' + (storage.user?.id || '');
  const readPending = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) || '[]');
      return Array.isArray(saved) ? saved.filter(item => validType(item.library_type))
        .filter(item=>item.added!==false && String(item.title||'').trim() &&
          (item.job_id || item.asset_id || hasTeachingDescription(item.description)))
        .map(item=>({...item,added:true})) : [];
    } catch { return []; }
  };
  const persist = () => {
    try {
      if (pending.length) localStorage.setItem(storageKey(), JSON.stringify(pending));
      else localStorage.removeItem(storageKey());
    } catch (error) { console.warn('Could not retain pending library metadata:', error); }
  };
  const entries = () => [...pending, ...serverEntries.filter(item =>
    !pending.some(local => local.id === item.id))];
  const selectedEntry = () => entries().find(item => item.id === selectedId && item.library_type === currentType);
  const displayTitle = item => item.title || (item.recorded ? 'Untitled recording' : item.job_id ? 'Untitled upload' : 'Untitled entry');
  const sameTag = (a,b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
  const normalizedTitle = value => String(value||'').trim().toLocaleLowerCase();
  const titleTaken = (title,type,excludedId) => entries().some(entry =>
    entry.id!==excludedId && entry.library_type===type &&
    normalizedTitle(entry.title)===normalizedTitle(title));
  const duplicateTitleError = () => 'An entry with this title already exists.';
  const showTitleError = message => {
    const error=$('teaching-library-validation-error');
    error.textContent=message;error.hidden=false;
    notify(message,true);
  };
  const updateEditorState = () => {
    const match=duplicate(editor.title,editor.id);
    const isValid=complete(editor) && editor.title.trim().length<=200;
    const existingTitle=duplicate(editor.title);
    const hint=$('teaching-library-title-help');
    hint.hidden=!match;
    $('teaching-library-title-warning').textContent=match ? duplicateTitleError() : '';
    $('teaching-library-open-existing').hidden=!match;
    $('teaching-library-title').setAttribute('aria-invalid',String(!!match));
    $('teaching-library-title').disabled=saving;
    $('teaching-library-new-tag-input').disabled=saving;
    $('teaching-library-add-tag').disabled=saving;
    $('teaching-library-record').disabled=saving;
    $('teaching-library-upload').disabled=saving;
    $('teaching-library-clear').disabled=saving;
    $('teaching-library-delete').disabled=saving;
    $('teaching-library-description').contentEditable=String(!saving);
    for(const button of document.querySelectorAll('[data-teaching-format]'))button.disabled=saving;
    $('teaching-library-insert-image').disabled=saving;
    $('teaching-library-import').disabled=saving;
    $('teaching-library-export').disabled=saving;
    $('teaching-library-save').disabled=saving || togglingFavorites.size>0 || !selectedId || !dirty() || !isValid || !!match;
    $('teaching-library-save-new').disabled=saving || togglingFavorites.size>0 || !isValid || !!existingTitle;
    $('teaching-library-save-new').title=existingTitle
      ? 'Use a different title to create a new entry.'
      : 'Create a separate entry without changing the selected one.';
    $('teaching-library-editor-mode').textContent=selectedId ? 'Editing existing entry' : 'New entry';
    $('teaching-library-sync-status').textContent=dirty()
      ? 'Unsaved changes'
      : !selectedId ? 'New entry · Nothing saved'
      : editor.job_id ? 'Saved locally · Video syncing to R2'
      : 'Saved';
    const row=$('teaching-library-rows').querySelector('.teaching-library-item.is-selected .teaching-library-item-title');
    if(row && document.activeElement!==row) row.value=editor.title||'';
  };
  const saveOnServer = item => request('/api/teaching-library', {
    method: 'POST', body: JSON.stringify({
      id:item.id, library_type:item.library_type, asset_id:item.asset_id,
      title:item.title, tags:item.tags || [], description:item.description || [],favorite:!!item.favorite
    })
  });
  async function refresh() {
    const sequence = ++loadSequence;
    try {
      const result = await request('/api/teaching-library');
      if (sequence === loadSequence) {
        // The unsaved editor lives separately from server snapshots.
        serverEntries = result.entries || [];
        render();
      }
    } catch (error) { console.warn('Library refresh deferred:', error.message); }
  }
  async function synchronize(entry) {
    if (!entry?.job_id || syncing.has(entry.id)) return;
    syncing.add(entry.id);
    try {
      await storage.mediaSession?.ready;
      const result = await storage.mediaSession.awaitSynced(entry.job_id);
      const assetId = result?.asset_id || result?.asset?.id || result?.receipt?.asset_id;
      if (!assetId) throw new Error('The upload has not committed an asset.');
      const latest=pending.find(item=>item.id===entry.id && item.job_id===entry.job_id);
      if (!latest) return;
      const payload={title:latest.title,tags:latest.tags||[],description:latest.description||[],asset_id:assetId,favorite:!!latest.favorite};
      const patch=body=>request('/api/teaching-library/'+encodeURIComponent(latest.id),{
        method:'PATCH',body:JSON.stringify(body)
      });
      if (latest.replace) {
        await patch(payload);
      } else {
        // Idempotent POST can return an existing ID if an earlier job
        // committed while a newer video was still uploading.
        await saveOnServer({...latest,asset_id:assetId});
      }
      const current=pending.find(item=>item.id===entry.id && item.job_id===entry.job_id);
      if(current) {
        const finalPayload={title:current.title,tags:current.tags||[],
          description:current.description||[],asset_id:assetId,favorite:!!current.favorite};
        // Reconcile metadata saved while R2 was committing, and ensure the
        // latest asset wins even if POST was an idempotent retry.
        if(!latest.replace || JSON.stringify(finalPayload)!==JSON.stringify(payload))
          await patch(finalPayload);
        pending=pending.filter(item=>item.id!==current.id || item.job_id!==current.job_id);
        persist();
        if (selectedId===current.id && !dirty() && editor.job_id===current.job_id) {
          editor.asset_id=assetId;editor.job_id=null;editor.local_id=null;
          baseline=snapshot(editor);
        }
      }
      await refresh();
    } catch (error) {
      console.warn('Teaching Library will retry video synchronization:',error.message);
      if (/title already exists|unique constraint/i.test(error.message||''))
        showTitleError(duplicateTitleError()+' Choose a different title and press Save.');
    } finally {
      syncing.delete(entry.id);
      const latest=pending.find(item=>item.id===entry.id);
      if (latest && latest.job_id!==entry.job_id) void synchronize(latest);
      render();
    }
  }
  const resume = () => { for (const item of pending) void synchronize(item); };
  const rowTemplate = item => {
    const selected=item.id===selectedId;
    const shown=selected?editor:item;
    const row=document.createElement('article');
    row.className='teaching-library-item';
    row.dataset.entryId=item.id;
    row.tabIndex=0;
    if(selected)row.classList.add('is-selected');
    row.setAttribute('aria-label','Select '+displayTitle(item)+' to edit');
    row.addEventListener('click',event=>{
      if (!event.target.closest('button, input, .teaching-library-row-tags')) void preview(item);
    });
    row.addEventListener('keydown',event=>{
      if(event.target===row && (event.key==='Enter'||event.key===' ')) {
        event.preventDefault();void preview(item);
      }
    });
    const icon=document.createElement('span');
    icon.className='teaching-library-film-icon';
    icon.textContent=item.asset_id||item.job_id?'▣':'▤';
    icon.classList.toggle('is-text',!item.asset_id&&!item.job_id);
    icon.setAttribute('aria-hidden','true');
    icon.title='Select to edit in preview above (does not start playback)';
    const details=document.createElement('div');
    details.className='teaching-library-item-detail';
    const title=document.createElement('input');
    title.type='text';title.className='teaching-library-item-title';
    title.value=shown.title||'';title.placeholder=displayTitle(item);title.maxLength=200;
    title.readOnly=!selected||saving;
    title.setAttribute('aria-label','Entry title');
    title.addEventListener('focus',()=>{
      if(!selected)void preview(item,{keepFocus:true});
      title.readOnly=selectedId!==item.id;
    });
    title.addEventListener('input',()=>{
      if(selectedId!==item.id||saving)return;
      editor.title=title.value;
      $('teaching-library-title').value=title.value;
      updateEditorState();
    });
    title.addEventListener('keydown',event=>{if(event.key==='Enter')title.blur();});
    details.append(title);
    if(!item.asset_id&&!item.job_id){
      const hint=document.createElement('small');hint.className='teaching-library-entry-type';
      hint.textContent='Description only';details.append(hint);
    }
    const tags=document.createElement('div');
    tags.className='teaching-library-row-tags';
    const field=document.createElement('div');
    field.className='teaching-library-row-tag-field';
    const input=document.createElement('input');
    input.type='text';input.className='teaching-library-row-tag-input';
    input.placeholder='Add tags (CSV)';
    input.setAttribute('aria-label','Add comma-separated tags to '+displayTitle(item));
    input.addEventListener('focus',()=>void preview(item,{keepFocus:true}));
    for(const label of shown.tags||[]){
      const chip=document.createElement('span');
      chip.className='teaching-library-tag-chip';
      const word=document.createElement('span');word.textContent=label;
      const removeTag=document.createElement('button');
      removeTag.type='button';removeTag.className='teaching-library-tag-x';
      removeTag.textContent='×';removeTag.title='Remove tag '+label;
      removeTag.setAttribute('aria-label','Remove tag '+label);
      removeTag.addEventListener('click',event=>{
        event.stopPropagation();
        void preview(item,{keepFocus:true});
        if(selectedId===item.id)stageMetadata(item,{
          tags:(editor.tags||[]).filter(tag=>!sameTag(tag,label))
        });
      });
      chip.append(word,removeTag);field.append(chip);
    }
    const commit=()=>{
      if(selectedId!==item.id){void preview(item,{keepFocus:true});if(selectedId!==item.id)return;}
      const raw=input.value.trim();if(!raw)return;
      const values=raw.split(',').map(tag=>tag.trim()).filter(Boolean);
      if(values.some(tag=>tag.length>60)){notify('Each tag must be at most 60 characters.',true);return;}
      const next=[...(editor.tags||[])];
      for(const value of values)if(!next.some(tag=>sameTag(tag,value)))next.push(value);
      if(next.length>12){notify('Use at most 12 tags.',true);return;}
      input.value='';stageMetadata(item,{tags:next});
    };
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();commit();}
    });
    field.addEventListener('click',event=>{if(!event.target.closest('button'))input.focus();});
    field.append(input);
    const addButton=document.createElement('button');
    addButton.type='button';addButton.className='teaching-library-tag-edit';
    addButton.textContent='+';addButton.title='Add comma-separated tags';
    addButton.setAttribute('aria-label','Add tags to '+displayTitle(item));
    addButton.addEventListener('click',event=>{event.stopPropagation();commit();});
    tags.append(field,addButton);
    const date=document.createElement('time');
    date.className='teaching-library-row-date';
    date.textContent=item.job_id?'Uploading':new Date(item.created_at||Date.now()).toLocaleDateString();
    const actions=document.createElement('div');
    actions.className='teaching-library-item-actions';
    const favorite=document.createElement('button');
    favorite.type='button';favorite.className='secondary teaching-library-favorite';
    favorite.textContent=item.favorite?'★':'☆';
    favorite.setAttribute('aria-label',item.favorite?'Remove favorite':'Favorite entry');
    favorite.setAttribute('aria-pressed',String(!!item.favorite));
    favorite.disabled=saving||togglingFavorites.has(item.id);
    favorite.addEventListener('click',()=>void toggleFavorite(item));
    actions.append(favorite);
    if(choosing && (item.asset_id||item.job_id||hasTeachingDescription(item.description)) && canChoose(item)){
      const use=document.createElement('button');
      use.type='button';use.className='primary';use.textContent='Use';
      use.addEventListener('click',()=>choose(item));actions.append(use);
    }
    const thumbnail=document.createElement('img');
    thumbnail.className='teaching-library-card-thumbnail';
    thumbnail.alt='';thumbnail.loading='lazy';
    if(item.asset_id&&typeof storage.thumbnailRemoteUrl==='function')
      thumbnail.src=storage.thumbnailRemoteUrl(item.asset_id,'small');
    row.append(thumbnail,icon,details,tags,date,actions);
    return row;
  };
  function render() {
    const term=$('teaching-library-search').value.trim().toLowerCase();
    const inLibrary=entries().filter(item=>item.library_type===currentType)
      .sort((a,b)=>(b.updated_at||b.created_at||0)-(a.updated_at||a.created_at||0));
    const counts=libraryTagCounts(inLibrary);
    const knownTags=new Set(counts.map(item=>item.tag.toLocaleLowerCase()));
    for(const tag of selectedTags)if(!knownTags.has(tag))selectedTags.delete(tag);
    const tagFilters=$('teaching-library-tag-filters');
    const focusedTag=document.activeElement?.dataset?.tag;
    tagFilters.replaceChildren();
    for(const {tag,count} of counts){
      const key=tag.toLocaleLowerCase(),button=document.createElement('button');
      button.type='button';button.className='secondary';button.dataset.tag=key;
      button.setAttribute('aria-pressed',String(selectedTags.has(key)));
      button.setAttribute('aria-label',tag+' ('+count+')');
      button.append(document.createTextNode(tag));
      const number=document.createElement('span');number.className='tag-count';number.textContent=String(count);
      button.append(number);
      button.addEventListener('click',()=>{
        if(selectedTags.has(key))selectedTags.delete(key);else selectedTags.add(key);
        render();
      });
      tagFilters.append(button);
    }
    if(focusedTag)tagFilters.querySelector('[data-tag="'+CSS.escape(focusedTag)+'"]')?.focus();
    const items=filterLibraryEntries(inLibrary,{query:term,tags:[...selectedTags],favoritesOnly});
    const body=$('teaching-library-rows');body.replaceChildren();
    const list=$('teaching-library-list');
    list.classList.toggle('is-list',viewMode==='list');
    list.classList.toggle('is-grid',viewMode==='grid');
    $('teaching-library-columns').hidden=viewMode!=='list';
    $('teaching-library-grid-view').setAttribute('aria-pressed',String(viewMode==='grid'));
    $('teaching-library-list-view').setAttribute('aria-pressed',String(viewMode==='list'));
    $('teaching-library-count').textContent=items.length+' entries';
    $('teaching-library-favorites').setAttribute('aria-pressed',String(favoritesOnly));
    $('teaching-library-heading').textContent=titleFor(currentType);
    for(const item of items)body.append(rowTemplate(item));
    if(!items.length) {
      const blank=document.createElement('p');blank.className='form-note';
      blank.textContent=term||favoritesOnly||selectedTags.size?'No matching entries.':
        'No saved entries yet. Enter a title and description or video above, then press Save New.';
      body.append(blank);
    }
    renderEditor();
  }
  function renderEditor(){
    const hasVideo=mediaExists(editor);
    $('teaching-library-preview').hidden=!hasVideo;
    $('teaching-library-empty-preview').hidden=hasVideo;
    $('teaching-library-empty-preview').textContent='Add a description below or record/upload a video.';
    descriptionEditor.select(editor.editorKey,editor.description||[]);
    $('teaching-library-title').disabled=false;
    $('teaching-library-new-tag-input').disabled=false;
    $('teaching-library-add-tag').disabled=false;
    $('teaching-library-use').hidden=!selectedId||!choosing||(!mediaExists(editor)&&!hasTeachingDescription(editor.description))||!canChoose(selectedEntry()||editor);
    $('teaching-library-delete').hidden=!selectedId;
    const title=$('teaching-library-title');
    if(document.activeElement!==title)title.value=editor.title||'';
    const known=new Map();
    for(const entry of entries())
      for(const tag of entry.tags||[])
        if(!known.has(tag.toLowerCase()))known.set(tag.toLowerCase(),tag);
    const existing=$('teaching-library-existing-tags');
    existing.replaceChildren();
    if(!known.size) {
      const hint=document.createElement('small');hint.textContent='No saved tags yet.';
      existing.append(hint);
    }
    for(const tag of [...known.values()].sort((a,b)=>a.localeCompare(b))) {
      const label=document.createElement('label');
      label.className='teaching-library-check-tag';
      const check=document.createElement('input');check.type='checkbox';
      check.checked=!!editor.tags?.some(t=>sameTag(t,tag));
      check.disabled=!check.checked&&(editor.tags||[]).length>=12;
      check.addEventListener('change',()=>{
        const tags=check.checked?[...(editor.tags||[]),tag]:
          (editor.tags||[]).filter(t=>!sameTag(t,tag));
        editor.tags=tags;render();
      });
      label.append(check,document.createTextNode(' '+tag));existing.append(label);
    }
    updateEditorState();
  }
  function stageMetadata(item,changes) {
    if(selectedId!==item.id||saving)return;
    if(changes.title!==undefined) {
      editor.title=String(changes.title);
      $('teaching-library-title').value=editor.title;
    }
    if(changes.tags!==undefined)editor.tags=[...changes.tags];
    if(changes.description!==undefined)editor.description=changes.description;
    render();
  }
  async function toggleFavorite(item){
    if(saving||togglingFavorites.has(item.id))return;
    const favorite=!item.favorite;
    togglingFavorites.add(item.id);render();
    try{
      const local=pending.find(row=>row.id===item.id);
      if(local){local.favorite=favorite;persist();}
      else await request('/api/teaching-library/'+encodeURIComponent(item.id),{
        method:'PATCH',body:JSON.stringify({favorite})
      });
      for(const row of serverEntries)if(row.id===item.id)row.favorite=favorite;
      if(selectedId===item.id)editor.favorite=favorite;
    }catch(error){notify('Could not update favorite: '+error.message,true);}
    finally{togglingFavorites.delete(item.id);render();}
  }
  async function exportFolder(){
    if(saving)return;
    if(!window.showDirectoryPicker){notify('Export library folders using desktop Chrome or Edge.',true);return;}
    const type=currentType;
    // Capture saved entries before the picker; unsaved editor changes are excluded.
    const items=structuredClone(entries().filter(item=>item.library_type===type));
    if(!items.length){notify('There are no saved entries to export.',true);return;}
    saving=true;updateEditorState();
    const status=$('teaching-library-transfer-status');
    try{
      const directory=await window.showDirectoryPicker({id:'clipresponse-library-export',mode:'readwrite'});
      const result=await exportTeachingLibraryFolder(items,{
        libraryType:type,directory,videoBlob:id=>storage.videoBlob(id),
        onProgress:(index,total)=>{status.textContent='Exporting '+index+' of '+total+'…';}
      });
      status.textContent='Exported '+result.entries+' entries and '+result.videos+' videos.';
      notify(status.textContent);
    }catch(error){
      status.textContent=error.name==='AbortError'?'Export canceled.':'Export incomplete: '+error.message;
      if(error.name!=='AbortError')notify(status.textContent,true);
    }finally{saving=false;render();}
  }
  async function importFolder(files){
    if(saving||!files.length)return;
    if(!confirmDiscard())return;
    saving=true;updateEditorState();
    const type=currentType,status=$('teaching-library-transfer-status');
    let imported=0;
    const failures=[];
    try{
      status.textContent='Reading library folder…';
      // Refresh before matching titles; a failed refresh must not silently use stale data.
      const result=await request('/api/teaching-library');
      serverEntries=result.entries||[];
      const preview=await previewTeachingLibraryFolder(files,entries(),{libraryType:type});
      const details=preview.skipped.concat(preview.warnings).slice(0,5)
        .map(item=>item.title+': '+item.reason).join('\n');
      if(!preview.records.length){
        status.textContent='Nothing to import. '+preview.skipped.length+' entries skipped.';
        notify(status.textContent+(details?' '+details:''),true);return;
      }
      if(!window.confirm('Import '+preview.records.length+' entries into '+titleFor(type)+'?\n'+
        preview.skipped.length+' skipped; '+preview.warnings.length+' media warnings.\n'+details)){
        status.textContent='Import canceled.';return;
      }
      const staged=new Map();
      for(const [index,record] of preview.records.entries()){
        status.textContent='Importing '+(index+1)+' of '+preview.records.length+'…';
        try{
          const item={...record,id:crypto.randomUUID(),library_type:type,added:true,created_at:Date.now(),updated_at:Date.now()};
          if(!item.asset_id&&item.media_file){
            let saved=staged.get(item.media_file);
            if(!saved){
              const file=preview.media.get(item.media_file);
              const media=await probeVideo(file);
              if(!(media.duration>0&&media.width>0&&media.height>0))throw new Error('Video has no usable media.');
              saved=await storage.saveVideo(file,{kind:'reference',filename:file.name});
              staged.set(item.media_file,saved);
            }
            Object.assign(item,{local_id:saved.id,job_id:saved.job_id});
          }
          delete item.media_file;delete item.importAction;
          if(item.job_id){pending.push(item);persist();void synchronize(item);}
          else{await saveOnServer(item);serverEntries.push(item);}
          imported++;
        }catch(error){failures.push(record.title+': '+error.message);}
      }
      clearEditor({confirmChanges:false});
      status.textContent='Imported '+imported+' entries; '+preview.skipped.length+' skipped; '+failures.length+' failed.'+
        (pending.some(item=>item.library_type===type)?' Videos are syncing.':'');
      notify(status.textContent+(failures.length?' '+failures.slice(0,3).join(' · '):''),!!failures.length);
    }catch(error){status.textContent='Import failed: '+error.message;notify(status.textContent,true);}
    finally{saving=false;render();}
  }
  function addTag(raw) {
    if(saving)return;
    const values=String(raw||'').split(',').map(value=>value.trim()).filter(Boolean);
    if(!values.length)return;
    if(values.some(value=>value.length>60)){
      notify('Each tag must be at most 60 characters.',true);return;
    }
    const tags=[...(editor.tags||[])];
    for(const value of values)
      if(!tags.some(tag=>sameTag(tag,value)))tags.push(value);
    if(tags.length>12){
      notify('Use at most 12 tags.',true);return;
    }
    editor.tags=tags;
    $('teaching-library-new-tag-input').value='';
    render();
  }
  function clearEditor({confirmChanges=true}={}) {
    if(confirmChanges&&!confirmDiscard())return false;
    resetEditor();
    previewKey=null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    render();
    $('teaching-library-title').focus();
    return true;
  }
  function openExisting() {
    const match=duplicate(editor.title,editor.id);
    if(match)void preview(match);
  }
  async function saveEntry(asNew) {
    if(saving||togglingFavorites.size)return;
    descriptionEditor.flush();
    try {editor.description=descriptionEditor.get();}
    catch(error){showTitleError(error.message);return;}
    editor.title=$('teaching-library-title').value.trim();
    if(!asNew&&!selectedId) {
      showTitleError('Select an existing entry before using Save. Use Save New to create one.');
      return;
    }
    if(!editor.title || editor.title.length>200){
      showTitleError('Enter a title of at most 200 characters.');
      $('teaching-library-title').focus();return;
    }
    if(!mediaExists(editor)&&!hasTeachingDescription(editor.description)){
      showTitleError('Add a video or a description before saving.');
      return;
    }
    if(editor.tags.length>12||editor.tags.some(t=>!t.trim()||t.length>60)){
      showTitleError('Use up to 12 tags, each no longer than 60 characters.');
      return;
    }
    const conflict=duplicate(editor.title,asNew?null:editor.id);
    if(conflict){
      showTitleError(duplicateTitleError());
      updateEditorState();
      $('teaching-library-title').focus();return;
    }
    const id=asNew?crypto.randomUUID():editor.id;
    const storedOnServer=serverEntries.some(item=>item.id===id);
    const item={
      ...editor,id,library_type:currentType,
      title:editor.title,tags:[...editor.tags],
      description:structuredClone(editor.description),
      added:true,updated_at:Date.now(),
      created_at:(!asNew&&selectedEntry()?.created_at)||Date.now()
    };
    saving=true;updateEditorState();
    try {
      if(item.job_id) {
        const pendingEntry={
          ...item,asset_id:null,
          // Existing items are updated only when their replacement has committed.
          replace:storedOnServer
        };
        pending=pending.filter(row=>row.id!==id);
        pending.push(pendingEntry);
        persist();
        resetEditor(pendingEntry);
        render();
        notify('Entry saved locally. Its video will sync to R2 in the background.');
        void synchronize(pendingEntry);
      } else {
        if(storedOnServer && !asNew) {
          await request('/api/teaching-library/'+encodeURIComponent(id),{
            method:'PATCH',
            body:JSON.stringify({
              title:item.title,tags:item.tags,description:item.description,
              asset_id:item.asset_id||null,favorite:!!item.favorite
            })
          });
        } else {
          await saveOnServer(item);
        }
        pending=pending.filter(row=>row.id!==id);
        persist();
        await refresh();
        const saved=entries().find(row=>row.id===id)||item;
        resetEditor(saved);
        render();
        notify(asNew?'New entry saved to Library.':'Entry changes saved.');
      }
    } catch(error){
      showTitleError(error.message);
    } finally {
      saving=false;
      render();
    }
  }
  function close({navigate = true, selectingEntry = false} = {}) {
    if(page.hidden)return true;
    if(!confirmDiscard()) {
      // Browser Back has already changed the URL; restore the Library route.
      if(!navigate)history.pushState({clipresponseTeachingLibrary:currentType},'',
        location.pathname+location.search+
        (currentType==='unit'?'#unit-lesson-library':currentType==='response'?'#teacher-response-library':'#assignment-library'));
      return false;
    }
    page.hidden=true;
    previewKey=null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    onClose?.({navigate,selectingEntry});
    return true;
  }
  function choose(item) {
    if(canChoose(item)&&close({selectingEntry:true}))onChoose({...item});
  }
  async function preview(item,{keepFocus=false}={}) {
    if(saving)return false;
    if(selectedId!==item.id) {
      if(!confirmDiscard())return false;
      resetEditor(item);
    }
    const video=$('teaching-library-preview');
    const key=item.id;
    previewKey=key;
    video.pause();video.removeAttribute('src');video.load();
    if(!keepFocus)render();
    else {
      for(const row of $('teaching-library-rows').querySelectorAll('.teaching-library-item'))
        row.classList.toggle('is-selected',row.dataset.entryId===item.id);
      renderEditor();
    }
    const source=editor.asset_id||editor.local_id;
    if(!source)return true;
    try {
      const url=await storage.cachedPlaybackUrl(source);
      if(previewKey===key&&!page.hidden) {
        video.src=url;video.load();
      }
    }catch(error){notify('Video preview unavailable: '+error.message,true);}
    return true;
  }
  async function remove(item) {
    if(saving)return;
    if(!window.confirm('Delete this entry from '+titleFor(item.library_type)+
      '? Existing class attachments will remain usable.'))return;
    const onServer=serverEntries.some(row=>row.id===item.id);
    try {
      if(onServer)
        await request('/api/teaching-library/'+encodeURIComponent(item.id),{method:'DELETE'});
      pending=pending.filter(row=>row.id!==item.id);
      serverEntries=serverEntries.filter(row=>row.id!==item.id);
      persist();
      if(selectedId===item.id)clearEditor({confirmChanges:false});
      await refresh();
      notify('Entry deleted from Library.');
    }catch(error){showTitleError('Could not delete entry: '+error.message);}
  }
  async function storeFile(file,{recorded=false}={}) {
    const key=editor.editorKey;
    if(!file||!file.size||file.size>2*1024**3)
      throw new Error('Choose a video up to 2 GB.');
    const media=await probeVideo(file);
    if(!(media.duration>0&&media.width>0&&media.height>0))
      throw new Error('The video must contain usable media.');
    const saved=await storage.saveVideo(file,{
      kind:'reference',filename:file.name||'library-video.webm'
    });
    if(editor.editorKey!==key) {
      notify('Video was stored locally, but the editor changed before it finished. Record/upload again in the desired entry.',true);
      return;
    }
    editor.asset_id=null;
    editor.local_id=saved.id;
    editor.job_id=saved.job_id;
    editor.recorded=recorded;
    previewKey=editor.id||editor.editorKey;
    const video=$('teaching-library-preview');
    try {
      const url=await storage.cachedPlaybackUrl(saved.id);
      if(editor.editorKey===key&&!page.hidden){
        video.pause();video.src=url;video.load();
      }
    }catch(error){notify('Local video preview unavailable: '+error.message,true);}
    render();
    notify('Video attached to editor only. Press Save or Save New to add it to the Library.');
  }
  async function saveFromEditor({type,assetId,jobId,localId,title,description=[]}) {
    if(!validType(type))throw new Error('Invalid teaching library.');
    if(!assetId&&!jobId&&!hasTeachingDescription(description))throw new Error('Add a video or a description before saving to the Library.');
    const cleanTitle=String(title||'').trim();
    if(!cleanTitle||cleanTitle.length>200)
      throw new Error('Enter a title of at most 200 characters.');
    if(titleTaken(cleanTitle,type,null))throw new Error(duplicateTitleError());
    const entry={
      id:crypto.randomUUID(),library_type:type,title:cleanTitle,
      tags:[],description,added:true,created_at:Date.now()
    };
    if(jobId){
      Object.assign(entry,{job_id:jobId,local_id:localId||null});
      pending.push(entry);persist();render();void synchronize(entry);
    }else{
      Object.assign(entry,{asset_id:assetId});
      await saveOnServer(entry);
      await refresh();
    }
    return entry;
  }
  function open(type,{select=false,navigate=true,initial=null}={}) {
    if(saving||!validType(type))return;
    if(!page.hidden&&currentType===type&&choosing===!!select)return;
    if(!page.hidden&&!confirmDiscard())return;
    currentType=type;choosing=!!select;
    favoritesOnly=false;
    selectedTags.clear();
    $('teaching-library-transfer-status').textContent='';
    $('teaching-library-search').value='';
    $('teaching-library-validation-error').hidden=true;
    resetEditor();
    previewKey=null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    page.hidden=false;
    onOpen?.({type,selecting:choosing,navigate});
    if(initial?.id) {
      void preview(initial);
    } else if(initial) {
      editor={...editor,...initial,id:null,library_type:currentType};
      $('teaching-library-title').value=editor.title||'';
      const source=editor.asset_id||editor.local_id,key=editor.editorKey;
      if(source)void storage.cachedPlaybackUrl(source).then(url=>{
        if(editor.editorKey===key&&!page.hidden){video.src=url;video.load();}
      }).catch(error=>notify(error.message,true));
    }
    $('teaching-library-close').textContent=type==='response'?'Back to Review':'Back to Classes';
    $('teaching-library-close').setAttribute('aria-label',$('teaching-library-close').textContent);
    $('teaching-library-use').textContent=type==='response'?'Use this response':'Use this entry';
    render();void refresh();resume();
  }
  const descriptionEditor=createTeachingDescriptionEditor({
    editor:$('teaching-library-description'),
    imageInput:$('teaching-library-image-file'),
    notify,
    onChange:(id,description)=>{
      if(id!==editor.editorKey)return;
      editor.description=description;
      updateEditorState();
    }
  });
  // Enable Save New immediately after typing; the description editor also
  // flushes after a debounce, but button readiness must not lag behind input.
  $('teaching-library-description').addEventListener('input',()=>{
    if(saving)return;
    try {
      editor.description=descriptionEditor.get();
      updateEditorState();
    }catch(error){
      showTitleError(error.message);
    }
  });
  $('teaching-library-save').addEventListener('click',()=>void saveEntry(false));
  $('teaching-library-save-new').addEventListener('click',()=>void saveEntry(true));
  $('teaching-library-clear').addEventListener('click',()=>clearEditor());
  $('teaching-library-open-existing').addEventListener('click',openExisting);
  $('teaching-library-insert-image').addEventListener('click',()=>$('teaching-library-image-file').click());
  for(const button of document.querySelectorAll('[data-teaching-format]')) {
    button.addEventListener('mousedown',event=>event.preventDefault());
    button.addEventListener('click',()=>{
      $('teaching-library-description').focus();
      document.execCommand(button.dataset.teachingFormat,false,null);
      $('teaching-library-description').dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  // Windows-style resizable divider between the Title and Tags columns.
  const resize=$('teaching-library-resize');
  const list=$('teaching-library-list');
  const clampWidth = value => Math.max(180,Math.min(900,Math.round(value)));
  let titleWidth=330;
  try {titleWidth=clampWidth(Number(localStorage.getItem('clipresponse-teaching-title-width')||330));}
  catch {}
  function setTitleWidth(value) {
    titleWidth=clampWidth(value);
    list.style.setProperty('--teaching-title-width',titleWidth+'px');
    resize.setAttribute('aria-valuenow',String(titleWidth));
  }
  setTitleWidth(titleWidth);
  resize.addEventListener('pointerdown',event=>{
    if(viewMode!=='list')return;
    event.preventDefault();
    const startingX=event.clientX;
    const startingWidth=titleWidth;
    resize.setPointerCapture(event.pointerId);
    const move=next=>setTitleWidth(startingWidth+next.clientX-startingX);
    const end=()=> {
      resize.removeEventListener('pointermove',move);
      resize.removeEventListener('pointerup',end);
      resize.removeEventListener('pointercancel',end);
      try {localStorage.setItem('clipresponse-teaching-title-width',String(titleWidth));}catch{}
    };
    resize.addEventListener('pointermove',move);
    resize.addEventListener('pointerup',end);
    resize.addEventListener('pointercancel',end);
  });
  resize.addEventListener('keydown',event=>{
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();
    setTitleWidth(titleWidth+(event.key==='ArrowRight'?20:-20));
    try {localStorage.setItem('clipresponse-teaching-title-width',String(titleWidth));}catch{}
  });
  $('teaching-library-search').addEventListener('input',render);
  $('teaching-library-favorites').addEventListener('click',()=>{favoritesOnly=!favoritesOnly;render();});
  $('teaching-library-export').addEventListener('click',()=>void exportFolder());
  $('teaching-library-import').addEventListener('click',()=>$('teaching-library-import-files').click());
  $('teaching-library-import-files').addEventListener('change',event=>{
    const files=[...event.target.files];event.target.value='';void importFolder(files);
  });
  $('teaching-library-title').addEventListener('keydown',event=>{
    if(event.key==='Enter')event.preventDefault();
  });
  $('teaching-library-title').addEventListener('input',event=>{
    editor.title=event.target.value;
    $('teaching-library-validation-error').hidden=true;
    updateEditorState();
  });
  $('teaching-library-delete').addEventListener('click',()=>{
    const item=selectedEntry();if(item)void remove(item);
  });
  $('teaching-library-grid-view').addEventListener('click',()=>{viewMode='grid';render();});
  $('teaching-library-list-view').addEventListener('click',()=>{viewMode='list';render();});
  $('teaching-library-add-tag').addEventListener('click',()=>addTag($('teaching-library-new-tag-input').value));
  $('teaching-library-new-tag-input').addEventListener('keydown',event=>{
    if(event.key==='Enter'){event.preventDefault();addTag(event.target.value);}
  });
  $('teaching-library-use').addEventListener('click',()=>{
    const item=selectedEntry();if(item && choosing) choose(item);
  });
  $('teaching-library-upload').addEventListener('click',()=>$('teaching-library-file').click());
  $('teaching-library-file').addEventListener('change',event=>{
    const file=event.target.files?.[0];event.target.value='';
    if(file) void storeFile(file).catch(error=>notify(error.message,true));
  });
  $('teaching-library-record').addEventListener('click',()=>
    void recordStudentSubmission({
      title:'Record a reusable ' + (currentType === 'unit' ? 'unit lesson' : currentType === 'response' ? 'teacher response' : 'assignment') + ' video',
      onSubmit:async file=>{await storeFile(file,{recorded:true});},
      onError:error=>notify(error.message,true)
    })
  );
  $('teaching-library-close').addEventListener('click',()=>close());
  window.addEventListener('online',resume);
  window.addEventListener('still-media-synced',resume);
  function setUser() {pending=readPending();resume();void refresh();}
  return {open,close,saveFromEditor,setUser};
}
