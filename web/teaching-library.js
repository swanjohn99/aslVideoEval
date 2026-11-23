// Unit Lesson and Assignment Libraries share the durable media queue, never
// duplicate the underlying Blob, and keep only pending-upload metadata locally.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';
import {createTeachingDescriptionEditor,hasTeachingDescription} from './teaching-description.js?v=20261123-rich-descriptions';

const $ = id => document.getElementById(id);
const titleFor = type => type === 'unit' ? 'Unit Lesson Library' : 'Assignment Library';
const validType = type => type === 'unit' || type === 'assignment';

export function createTeachingLibrary({request, storage, notify, onChoose, onOpen, onClose}) {
  let currentType = 'unit', choosing = false, serverEntries = [], pending = [];
  let previewKey = null, selectedId = null, loadSequence = 0;
  let viewMode = 'list', saving = false;
  const newEditor = () => ({
    editorKey:crypto.randomUUID(),id:null,library_type:currentType,
    title:'',tags:[],description:[],asset_id:null,job_id:null,local_id:null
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
    descriptionEditor.flush();
    return !dirty() || window.confirm('Discard unsaved lesson changes?');
  };
  const page = $('teaching-library-page');
  const editQueues = new Map();
  const syncing = new Set();
  const storageKey = () => 'clipresponse-teaching-library-pending-v1:' + (storage.user?.id || '');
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
    !pending.some(local => local.id === item.id || (local.library_type === item.library_type &&
      local.asset_id && local.asset_id === item.asset_id)))];
  const selectedEntry = () => entries().find(item => item.id === selectedId && item.library_type === currentType);
  const displayTitle = item => item.title || (item.recorded ? 'Untitled recording' : item.job_id ? 'Untitled upload' : 'Untitled entry');
  const isDraft = item => Boolean(item.added===false);
  const sameTag = (a,b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
  const normalizedTitle = value => String(value||'').trim().toLocaleLowerCase();
  const titleTaken = (title,type,excludedId) => entries().some(entry =>
    entry.id!==excludedId && entry.library_type===type &&
    normalizedTitle(entry.title)===normalizedTitle(title));
  const duplicateTitleError = () => 'A lesson with this title already exists.';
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
    $('teaching-library-save').disabled=saving || !selectedId || !dirty() || !isValid || !!match;
    $('teaching-library-save-new').disabled=saving || !isValid || !!existingTitle;
    $('teaching-library-editor-mode').textContent=selectedId ? 'Editing existing lesson' : 'New lesson';
    $('teaching-library-sync-status').textContent=dirty()
      ? 'Unsaved changes'
      : !selectedId ? 'New lesson · Nothing saved'
      : editor.job_id ? 'Saved locally · Video syncing to R2'
      : 'Saved';
    const row=$('teaching-library-rows').querySelector('.teaching-library-item.is-selected .teaching-library-item-title');
    if(row && document.activeElement!==row) row.value=editor.title||'';
  };
  const saveOnServer = item => request('/api/teaching-library', {
    method: 'POST', body: JSON.stringify({
      id:item.id, library_type:item.library_type, asset_id:item.asset_id,
      title:item.title, tags:item.tags || [], description:item.description || []
    })
  });
  async function refresh() {
    const sequence = ++loadSequence;
    try {
      const result = await request('/api/teaching-library');
      if (sequence === loadSequence) {
        // Keep optimistic inline edits visible while their ordered PATCH calls run.
        const previousEntries = new Map(serverEntries.map(entry=>[entry.id,entry]));
        serverEntries = (result.entries || []).map(entry=>{
          const editing = previousEntries.get(entry.id);
          return editing && editQueues.has(entry.id)
            ? {...entry,title:editing.title,tags:editing.tags,description:editing.description,updated_at:editing.updated_at}
            : entry;
        });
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
      const payload={title:latest.title,tags:latest.tags||[],description:latest.description||[],asset_id:assetId};
      if (latest.replace) {
        await request('/api/teaching-library/'+encodeURIComponent(latest.id),{
          method:'PATCH',body:JSON.stringify(payload)
        });
      } else {
        await saveOnServer({...latest,asset_id:assetId});
      }
      pending=pending.filter(item=>item.id!==latest.id);
      persist();
      if (selectedId===latest.id && !dirty() && editor.job_id===latest.job_id) {
        editor.asset_id=assetId;editor.job_id=null;editor.local_id=null;
        baseline=snapshot(editor);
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
    const row=document.createElement('article');
    row.className='teaching-library-item';
    row.dataset.entryId=item.id;
    row.tabIndex=0;
    if (item.id===selectedId) row.classList.add('is-selected');
    row.setAttribute('aria-label','Select ' + displayTitle(item) + ' for preview');
    row.addEventListener('click',event=>{
      if (!event.target.closest('button, input, .teaching-library-row-tags')) void preview(item);
    });
    row.addEventListener('keydown',event=>{
      if (event.target===row && (event.key==='Enter' || event.key===' ')) {
        event.preventDefault();void preview(item);
      }
    });
    const icon=document.createElement('span');
    icon.className='teaching-library-film-icon';
    icon.textContent=item.asset_id||item.job_id?'▣':'▤';
    icon.classList.toggle('is-text',!item.asset_id&&!item.job_id);
    icon.setAttribute('aria-hidden','true');
    icon.title='Select to show in preview above (does not start playback)';
    const details=document.createElement('div');
    details.className='teaching-library-item-detail';
    const title=document.createElement('input');
    title.type='text';title.className='teaching-library-item-title';
    title.value=item.title || '';title.placeholder=displayTitle(item);title.maxLength=200;
    title.setAttribute('aria-label','Video title');
    title.addEventListener('focus',()=>void preview(item,{keepFocus:true}));
    title.addEventListener('keydown',event=>{if(event.key==='Enter')title.blur();});
    title.addEventListener('change',()=>void saveMetadata(item,{title:title.value}));
    details.append(title);
    if(!item.asset_id&&!item.job_id) {
      const hint=document.createElement('small');hint.className='teaching-library-entry-type';
      hint.textContent='Description only';details.append(hint);
    }
    // Windows-style token input: removable chips live inside the same bordered
    // field where users enter comma-separated tags. The + button is outside.
    const tags=document.createElement('div');
    tags.className='teaching-library-row-tags';
    const field=document.createElement('div');
    field.className='teaching-library-row-tag-field';
    const input=document.createElement('input');
    input.type='text';input.className='teaching-library-row-tag-input';
    input.placeholder='Add tags (CSV)';
    input.setAttribute('aria-label','Add comma-separated tags to '+displayTitle(item));
    input.addEventListener('focus',()=>{
      // Keep focus in the token box while selecting this video in the preview.
      void preview(item,{keepFocus:true});
    });
    for(const label of item.tags||[]) {
      const chip=document.createElement('span');
      chip.className='teaching-library-tag-chip';
      const word=document.createElement('span');
      word.textContent=label;
      const removeTag=document.createElement('button');
      removeTag.type='button';removeTag.className='teaching-library-tag-x';
      removeTag.textContent='×';
      removeTag.title='Remove tag '+label;
      removeTag.setAttribute('aria-label','Remove tag '+label);
      removeTag.addEventListener('click',event=>{
        event.stopPropagation();
        void saveMetadata(item,{
          tags:(item.tags||[]).filter(t=>!sameTag(t,label))
        });
      });
      chip.append(word,removeTag);
      field.append(chip);
    }
    const commit=()=>{
      const raw=input.value.trim();
      if(!raw)return;
      const values=raw.split(',').map(tag=>tag.trim()).filter(Boolean);
      if(values.some(tag=>tag.length>60)){
        notify('Each tag must be at most 60 characters.',true);return;
      }
      const next=[...(item.tags||[])];
      for(const value of values)
        if(!next.some(tag=>sameTag(tag,value)))next.push(value);
      if(next.length>12){
        notify('A video can have at most 12 tags.',true);return;
      }
      input.value='';
      void saveMetadata(item,{tags:next});
    };
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();commit();}
    });
    field.addEventListener('click',event=>{
      if(!event.target.closest('button'))input.focus();
    });
    field.append(input);
    const addButton=document.createElement('button');
    addButton.type='button';addButton.className='teaching-library-tag-edit';
    addButton.textContent='+';
    addButton.title='Add comma-separated tags';
    addButton.setAttribute('aria-label','Add tags to '+displayTitle(item));
    addButton.addEventListener('click',event=>{event.stopPropagation();commit();});
    tags.append(field,addButton);
    const date=document.createElement('time');
    date.className='teaching-library-row-date';
    date.textContent=isDraft(item) ? 'Not added' :
      item.job_id ? 'Uploading' :
      new Date(item.created_at || Date.now()).toLocaleDateString();
    const actions=document.createElement('div');
    actions.className='teaching-library-item-actions';
    if (choosing && !isDraft(item) && (item.asset_id || item.job_id)) {
      const use=document.createElement('button');
      use.type='button';use.className='primary';use.textContent='Use';
      use.addEventListener('click',()=>choose(item));actions.append(use);
    }
    const image=document.createElement('img');
    image.className='teaching-library-card-thumbnail';
    image.alt='';image.loading='lazy';
    if(item.asset_id && typeof storage.thumbnailRemoteUrl==='function')
      image.src=storage.thumbnailRemoteUrl(item.asset_id,'small');
    row.append(image,icon,details,tags,date,actions);
    return row;
  };
  function render() {
    const term=$('teaching-library-search').value.trim().toLowerCase();
    const inLibrary=entries().filter(item=>item.library_type===currentType)
      .sort((a,b)=>(b.updated_at||b.created_at||0)-(a.updated_at||a.created_at||0));
    // A fresh recording/upload must remain visible, even before its title is edited.
    const items=inLibrary.filter(item=>!term ||
      [displayTitle(item),...(item.tags||[])].join(' ').toLowerCase().includes(term));
    if (!selectedEntry()) selectedId=inLibrary[0]?.id||null;
    const body=$('teaching-library-rows');
    body.replaceChildren();
    const list=$('teaching-library-list');
    list.classList.toggle('is-list',viewMode==='list');
    list.classList.toggle('is-grid',viewMode==='grid');
    $('teaching-library-columns').hidden=viewMode!=='list';
    $('teaching-library-grid-view').setAttribute('aria-pressed',String(viewMode==='grid'));
    $('teaching-library-list-view').setAttribute('aria-pressed',String(viewMode==='list'));
    $('teaching-library-count').textContent=items.length+' entries';
    $('teaching-library-heading').textContent=titleFor(currentType);
    for(const item of items)body.append(rowTemplate(item));
    if(!items.length) {
      const blank=document.createElement('p');blank.className='form-note';
      blank.textContent=term?'No titles or tags match your search.':
        'No entries yet. Click New Entry to add a description, or Record/Upload a video.';
      body.append(blank);
    }
    renderEditor();
  }
  function renderEditor() {
    const item=selectedEntry();
    const hasVideo=!!(item?.asset_id||item?.local_id||item?.job_id);
    $('teaching-library-preview').hidden=!hasVideo;
    $('teaching-library-empty-preview').hidden=hasVideo;
    $('teaching-library-empty-preview').textContent=item
      ? 'No video attached. Add a rich-text description below.' : 'Select an entry or click New Entry.';
    descriptionEditor.select(item?.id||null,item?.description||[]);
    $('teaching-library-title').disabled=!item;
    $('teaching-library-new-tag-input').disabled=!item;
    $('teaching-library-add-tag').disabled=!item;
    $('teaching-library-add-to-library').hidden=!item||!isDraft(item);
    $('teaching-library-use').hidden=!item||!choosing||isDraft(item)||(!item.asset_id&&!item.job_id);
    $('teaching-library-delete').hidden=!item;
    $('teaching-library-sync-status').textContent=!item?'Select an entry below':
      isDraft(item)?'Draft · Not yet added to Library':
      item.job_id?'Added · Syncing video to R2':
      item.asset_id?'Saved · Video protected on R2':'Saved · Description-only entry';
    const title=$('teaching-library-title');
    if(document.activeElement!==title)title.value=item?.title||'';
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
      check.checked=!!item?.tags?.some(t=>sameTag(t,tag));
      check.disabled=!item||(!check.checked&&(item.tags||[]).length>=12);
      check.addEventListener('change',()=>{
        const current=selectedEntry();
        if(!current)return;
        const tags=check.checked?[...(current.tags||[]),tag]:
          (current.tags||[]).filter(t=>!sameTag(t,tag));
        void saveMetadata(current,{tags});
      });
      label.append(check,document.createTextNode(' '+tag));
      existing.append(label);
    }
  }
  async function saveMetadata(item, changes) {
    const title=(changes.title === undefined ? item.title : String(changes.title)).trim();
    const description=changes.description===undefined ? (item.description||[]) : changes.description;
    if(title) $('teaching-library-validation-error').hidden=true;
    const tags=changes.tags === undefined ? (item.tags || []) : changes.tags;
    if ((!title && !isDraft(item)) || title.length > 200) {
      notify('Enter a title up to 200 characters.',true);
      render(); return;
    }
    if (title && titleTaken(title,item.library_type,item.id)) {
      showTitleError(duplicateTitleError());
      render(); return;
    }
    if (!isDraft(item) && !item.asset_id && !item.job_id && !hasTeachingDescription(description)) {
      showTitleError('A Library entry must contain a video or a description.');
      descriptionEditor.restore(item.id,item.description||[]);
      render();return;
    }
    if (tags.length > 12 || tags.some(tag=>!tag.trim() || tag.length>60)) {
      notify('Use up to 12 tags of at most 60 characters.',true); render(); return;
    }
    const previousTitle=item.title,previousTags=[...(item.tags||[])],previousDescription=item.description||[];
    item.title=title; item.tags=[...tags];item.description=description;item.updated_at=Date.now();
    if (isDraft(item) || item.job_id) {
      persist(); render(); return;
    }
    // Serializing writes prevents rapid title/tag edits from arriving out of order.
    const previous=editQueues.get(item.id) || Promise.resolve();
    const next=previous.catch(()=>{}).then(async()=>{
      const latest=entries().find(row=>row.id===item.id);
      if (!latest) return;
      await request('/api/teaching-library/' + encodeURIComponent(item.id), {
        method:'PATCH',body:JSON.stringify({title:latest.title,tags:latest.tags || [],description:latest.description||[]})
      });
    });
    editQueues.set(item.id,next);
    void next.catch(error=>{
      if (normalizedTitle(item.title)===normalizedTitle(title) &&
          JSON.stringify(item.tags)===JSON.stringify(tags)) {
        item.title=previousTitle;item.tags=previousTags;item.description=previousDescription;
        if (selectedId===item.id) {
          $('teaching-library-title').value=previousTitle;
          descriptionEditor.restore(item.id,previousDescription);
        }
      }
      showTitleError('Could not save Library metadata: '+error.message);
      render();
      void refresh();
    }).finally(()=>{if(editQueues.get(item.id)===next) editQueues.delete(item.id);});
    render();
  }
  function addTag(raw) {
    const item=selectedEntry();
    if(!item)return;
    const values=String(raw||'').split(',').map(value=>value.trim()).filter(Boolean);
    if(!values.length)return;
    if(values.some(value=>value.length>60)) {
      notify('Each tag must be at most 60 characters.',true);return;
    }
    const tags=[...(item.tags||[])];
    for(const value of values)
      if(!tags.some(tag=>sameTag(tag,value)))tags.push(value);
    if(tags.length>12) {
      notify('A video can have at most 12 tags.',true);return;
    }
    $('teaching-library-new-tag-input').value='';
    void saveMetadata(item,{tags});
  }
  async function addToLibrary() {
    const item=selectedEntry();
    if(!item||!isDraft(item))return;
    // The description editor may have pending input not yet auto-saved.
    descriptionEditor.flush();
    const title=$('teaching-library-title').value.trim();
    if(!title) {
      showTitleError('Enter a unique title before adding this entry.');
      $('teaching-library-title').focus();
      window.alert('Enter a title before adding to the Library.');
      return;
    }
    if(titleTaken(title,item.library_type,item.id)) {
      showTitleError(duplicateTitleError());
      $('teaching-library-title').focus();
      window.alert(duplicateTitleError());
      return;
    }
    if(!item.job_id && !item.asset_id && !hasTeachingDescription(item.description)) {
      const message='Add a video or a description before saving to the Library.';
      showTitleError(message);window.alert(message);return;
    }
    $('teaching-library-validation-error').hidden=true;
    item.title=title;item.updated_at=Date.now();
    if(item.job_id) {
      item.added=true;persist();render();void synchronize(item);
      notify('Entry added locally. Video synchronization continues in the background.');
      return;
    }
    const button=$('teaching-library-add-to-library');
    button.disabled=true;
    try {
      const snapshot=JSON.stringify({title:item.title,tags:item.tags||[],description:item.description||[]});
      await saveOnServer(item);
      const current=JSON.stringify({title:item.title,tags:item.tags||[],description:item.description||[]});
      if(snapshot!==current) {
        await request('/api/teaching-library/'+encodeURIComponent(item.id),{
          method:'PATCH',body:current
        });
      }
      pending=pending.filter(row=>row.id!==item.id);
      persist();
      await refresh();
      notify('Description saved to the Library.');
    } catch(error) {showTitleError(error.message);}
    finally {button.disabled=false;render();}
  }
  function close({navigate = true} = {}) {
    if (page.hidden) return;
    page.hidden = true;
    previewKey = null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    onClose?.({navigate});
  }
  function choose(item) {
    close();
    onChoose({...item});
  }
  async function preview(item,{keepFocus=false}={}) {
    selectedId=item.id;
    const video=$('teaching-library-preview');
    const key=item.id;
    previewKey=key;
    video.pause();video.removeAttribute('src');video.load();
    if(!keepFocus)render();
    else {
      for(const row of $('teaching-library-rows').querySelectorAll('.teaching-library-item'))
        row.classList.toggle('is-selected',row.dataset.entryId===item.id);
      $('teaching-library-title').value=item.title||'';
      renderEditor();
    }
    if(!item.asset_id && !item.local_id)return;
    try {
      const url=await storage.cachedPlaybackUrl(item.asset_id || item.local_id);
      if (previewKey===key && !page.hidden) {
        video.src=url;video.load();
      }
    } catch(error) {notify('Video preview unavailable: ' + error.message,true);}
  }
  async function remove(item) {
    if (!confirm('Remove this entry from the ' + titleFor(item.library_type) +
        '? Existing video attachments will remain usable. Library R2 protection ends if a video is attached.')) return;
    if (isDraft(item) || item.job_id) {
      pending = pending.filter(row=>row.id !== item.id);
      if (selectedId === item.id) {selectedId=null;previewKey=null;
        const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();}
      persist(); render(); return;
    }
    try {
      await request('/api/teaching-library/' + encodeURIComponent(item.id),{method:'DELETE'});
      if (previewKey === item.id || selectedId === item.id) {
        previewKey=null;selectedId=null;
        const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();
      }
      await refresh();
    } catch (error) {notify(error.message,true);}
  }
  async function storeFile(file,{recorded=false}={}) {
    const destinationType=currentType;
    if (!file || !file.size || file.size > 2 * 1024 ** 3)
      throw new Error('Choose a video up to 2 GB.');
    const media = await probeVideo(file);
    if (!(media.duration > 0 && media.width > 0 && media.height > 0))
      throw new Error('The video must contain usable media.');
    const saved = await storage.saveVideo(file, {
      kind:'reference',filename:file.name || 'library-video.webm'
    });
    const entry = {
      id:crypto.randomUUID(),library_type:destinationType,
      // Fresh media must never inherit metadata from the previously selected tile.
      title:'',recorded,added:false,tags:[],description:[],job_id:saved.job_id,local_id:saved.id,
      created_at:Date.now(),updated_at:Date.now()
    };
    pending.push(entry);persist();
    $('teaching-library-search').value='';
    $('teaching-library-title').value='';
    $('teaching-library-new-tag-input').value='';
    descriptionEditor.select(null,[]);
    $('teaching-library-validation-error').hidden=true;
    selectedId=entry.id;
    render();
    if (!page.hidden) {
      void preview(entry);
      $('teaching-library-rows').querySelector('.is-selected')?.scrollIntoView({block:'nearest'});
      $('teaching-library-title').focus();$('teaching-library-title').select();
    }
    $('teaching-library-validation-error').hidden=true;
    notify('Video saved locally. Enter a title and click Add to Library to protect it on R2.');
    return entry;
  }
  async function saveFromEditor({type,assetId,jobId,localId,title}) {
    if (!validType(type)) throw new Error('Invalid teaching library.');
    if (!assetId && !jobId) throw new Error('Select a video before saving to the Library.');
    const already = entries().find(item=>item.library_type===type &&
      (jobId ? item.job_id===jobId : item.asset_id===assetId));
    if (already) return already;
    const cleanTitle=String(title||'').trim();
    if (!cleanTitle) throw new Error('Enter a title before adding to the Library.');
    if (titleTaken(cleanTitle,type,null)) throw new Error(duplicateTitleError());
    const entry = {
      id:crypto.randomUUID(),library_type:type,title:cleanTitle.slice(0,200),
      tags:[],description:[],added:true,created_at:Date.now()
    };
    if (jobId) {
      Object.assign(entry,{job_id:jobId,local_id:localId || null});
      pending.push(entry); persist(); render(); void synchronize(entry);
    } else {
      Object.assign(entry,{asset_id:assetId});
      await saveOnServer(entry);
      await refresh();
    }
    return entry;
  }
  function newEntry() {
    descriptionEditor.select(null,[]);
    $('teaching-library-search').value='';
    $('teaching-library-title').value='';
    $('teaching-library-new-tag-input').value='';
    $('teaching-library-validation-error').hidden=true;
    const item={
      id:crypto.randomUUID(),library_type:currentType,
      title:'',tags:[],description:[],added:false,
      created_at:Date.now(),updated_at:Date.now()
    };
    pending.push(item);persist();selectedId=item.id;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    render();
    $('teaching-library-title').focus();
  }
  function open(type, {select = false, navigate = true} = {}) {
    if (!validType(type)) return;
    if (!page.hidden && currentType === type && choosing === !!select) return;
    currentType = type; choosing = !!select;
    $('teaching-library-search').value = '';
    $('teaching-library-validation-error').hidden=true;
    descriptionEditor.select(null,[]);
    selectedId=null;previewKey=null;
    const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();
    page.hidden = false;
    onOpen?.({type,selecting:choosing,navigate});
    render(); void refresh(); resume();
  }
  const descriptionEditor=createTeachingDescriptionEditor({
    editor:$('teaching-library-description'),
    imageInput:$('teaching-library-image-file'),
    notify,
    onChange:(id,description)=>{
      const item=entries().find(entry=>entry.id===id);
      if(item)void saveMetadata(item,{description});
    }
  });
  $('teaching-library-new-entry').addEventListener('click',newEntry);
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
  $('teaching-library-title').addEventListener('keydown',event=>{
    if(event.key==='Enter') $('teaching-library-title').blur();
  });
  $('teaching-library-title').addEventListener('change',()=>{
    const item=selectedEntry();if(item) void saveMetadata(item,{title:$('teaching-library-title').value});
  });
  $('teaching-library-delete').addEventListener('click',()=>{
    const item=selectedEntry();
    if(item)void remove(item);
  });
  $('teaching-library-add-to-library').addEventListener('click',addToLibrary);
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
      title:'Record a reusable ' + (currentType === 'unit' ? 'unit lesson' : 'assignment') + ' video',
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
