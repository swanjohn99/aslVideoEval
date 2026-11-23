// Unit Lesson and Assignment Libraries share the durable media queue, never
// duplicate the underlying Blob, and keep only pending-upload metadata locally.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';

const $ = id => document.getElementById(id);
const titleFor = type => type === 'unit' ? 'Unit Lesson Library' : 'Assignment Library';
const validType = type => type === 'unit' || type === 'assignment';

export function createTeachingLibrary({request, storage, notify, onChoose}) {
  let currentType = 'unit', choosing = false, serverEntries = [], pending = [];
  let previewKey = null, selectedId = null, loadSequence = 0;
  const editQueues = new Map();
  const syncing = new Set();
  const storageKey = () => 'clipresponse-teaching-library-pending-v1:' + (storage.user?.id || '');
  const readPending = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) || '[]');
      return Array.isArray(saved) ? saved.filter(item => validType(item.library_type)) : [];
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
  const sameTag = (a,b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
  const saveOnServer = item => request('/api/teaching-library', {
    method: 'POST', body: JSON.stringify({
      id:item.id, library_type:item.library_type, asset_id:item.asset_id,
      title:item.title, tags:item.tags || []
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
            ? {...entry,title:editing.title,tags:editing.tags,updated_at:editing.updated_at}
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
      if (!pending.some(item => item.id === entry.id)) return;
      await saveOnServer({...entry,asset_id:assetId});
      pending = pending.filter(item => item.id !== entry.id);
      persist();
      await refresh();
    } catch (error) {
      console.warn('Teaching Library will retry after synchronization:',error.message);
    } finally { syncing.delete(entry.id); render(); }
  }
  const resume = () => { for (const item of pending) void synchronize(item); };
  // Cards carry an inline title. The fixed preview/editor owns all tag management.
  function render() {
    const search = $('teaching-library-search').value.trim().toLowerCase();
    const list = $('teaching-library-list');
    const inLibrary = entries().filter(item => item.library_type === currentType)
      .sort((a,b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
    if (!selectedEntry()) selectedId = inLibrary[0]?.id || null;
    const items = inLibrary.filter(item => !search ||
      [item.title, ...(item.tags || [])].join(' ').toLowerCase().includes(search));
    list.replaceChildren();
    $('teaching-library-heading').textContent = titleFor(currentType);
    $('teaching-library-help').textContent = choosing
      ? 'Select a tile below, preview it, and choose Use this video. Library videos can be reused without copying R2 bytes.'
      : 'Saved Library videos stay protected on R2. Locally cached copies can still be cleared.';
    $('teaching-library-select-hint').hidden = !choosing;
    for (const item of items) {
      const row = document.createElement('article');
      row.className = 'teaching-library-item';
      row.dataset.entryId = item.id;
      if (item.id === selectedId) row.classList.add('is-selected');
      row.addEventListener('click', event => {
        if (!event.target.closest('button, input')) void preview(item);
      });
      const thumb = document.createElement('button');
      thumb.type = 'button'; thumb.className = 'teaching-library-thumb';
      thumb.textContent = '▶'; thumb.title = 'Preview ' + item.title;
      thumb.setAttribute('aria-label','Preview ' + item.title);
      thumb.addEventListener('click',()=>void preview(item));
      const details = document.createElement('div');
      details.className = 'teaching-library-item-detail';
      const title = document.createElement('input');
      title.type = 'text'; title.className = 'teaching-library-item-title';
      title.value = item.title; title.maxLength = 200;
      title.setAttribute('aria-label','Video title');
      title.addEventListener('keydown',event=>{if(event.key === 'Enter') title.blur();});
      title.addEventListener('change',()=>void saveMetadata(item,{title:title.value}));
      const description = document.createElement('small');
      const labels = (item.tags || []).join(' · ');
      description.textContent = (labels ? labels + ' · ' : '') +
        (item.job_id ? 'Uploading in background' : 'Protected on R2');
      details.append(title,description);
      const actions = document.createElement('div');
      actions.className = 'teaching-library-item-actions';
      function makeButton(label, handler, className = 'secondary') {
        const button = document.createElement('button');
        button.type='button'; button.className=className;
        button.textContent=label; button.addEventListener('click',handler);
        actions.append(button); return button;
      }
      if (choosing) makeButton('Use',()=>choose(item),'primary');
      makeButton('Delete',()=>void remove(item),'quiet danger');
      row.append(thumb,details,actions);
      list.append(row);
    }
    if (!items.length) {
      const empty=document.createElement('p');
      empty.className='form-note';
      empty.textContent=search ? 'No titles or tags match. Clear search to show all videos.' :
        'No saved videos yet. Record or upload to create your first tile.';
      list.append(empty);
    }
    renderEditor();
  }
  function renderEditor() {
    const item = selectedEntry();
    const editor = $('teaching-library-metadata');
    editor.hidden = !item;
    $('teaching-library-empty-preview').hidden = !!item;
    $('teaching-library-use').hidden = !choosing || !item;
    if (!item) {
      $('teaching-library-sync-status').textContent = '';
      return;
    }
    const title = $('teaching-library-title');
    if (document.activeElement !== title) title.value = item.title;
    $('teaching-library-sync-status').textContent = item.job_id
      ? 'Saved locally. Uploading to R2 in the background.' :
      'Protected from automatic R2 deletion. Local cache cleanup still applies.';
    const chips = $('teaching-library-tags');
    chips.replaceChildren();
    for (const tag of item.tags || []) {
      const button=document.createElement('button');
      button.type='button'; button.className='teaching-library-tag-chip';
      button.textContent=tag + ' ×';
      button.title='Remove tag ' + tag;
      button.setAttribute('aria-label','Remove tag ' + tag);
      button.addEventListener('click',()=>void saveMetadata(item,{
        tags:(item.tags || []).filter(existing=>!sameTag(existing,tag))
      }));
      chips.append(button);
    }
    if (!(item.tags || []).length) {
      const hint=document.createElement('small');
      hint.textContent='No tags yet. Select an existing tag or add a new one.';
      chips.append(hint);
    }
    const select=$('teaching-library-existing-tag');
    const chosen=item.tags || [];
    const known=[...new Set(entries().flatMap(entry=>entry.tags || []))]
      .filter(tag=>!chosen.some(existing=>sameTag(existing,tag)))
      .sort((a,b)=>a.localeCompare(b));
    select.replaceChildren();
    const first=document.createElement('option');
    first.value=''; first.textContent='Select an existing tag…';
    select.append(first);
    for (const tag of known) {
      const option=document.createElement('option');
      option.value=tag; option.textContent=tag; select.append(option);
    }
    select.disabled=!known.length || chosen.length >= 12;
    $('teaching-library-add-tag').disabled=chosen.length>=12;
    $('teaching-library-new-tag-input').disabled=chosen.length>=12;
  }
  async function saveMetadata(item, changes) {
    const title=(changes.title === undefined ? item.title : String(changes.title)).trim();
    const tags=changes.tags === undefined ? (item.tags || []) : changes.tags;
    if (!title || title.length > 200) {
      notify('A video must have a title (up to 200 characters).',true);
      render(); return;
    }
    if (tags.length > 12 || tags.some(tag=>!tag.trim() || tag.length>60)) {
      notify('Use up to 12 tags of at most 60 characters.',true); render(); return;
    }
    item.title=title; item.tags=[...tags]; item.updated_at=Date.now();
    if (item.job_id) {
      persist(); render(); return;
    }
    // Serializing writes prevents rapid title/tag edits from arriving out of order.
    const previous=editQueues.get(item.id) || Promise.resolve();
    const next=previous.catch(()=>{}).then(async()=>{
      const latest=entries().find(row=>row.id===item.id);
      if (!latest) return;
      await request('/api/teaching-library/' + encodeURIComponent(item.id), {
        method:'PATCH',body:JSON.stringify({title:latest.title,tags:latest.tags || []})
      });
    });
    editQueues.set(item.id,next);
    void next.catch(error=>{
      notify('Could not save Library metadata: ' + error.message,true);
      void refresh();
    }).finally(()=>{if(editQueues.get(item.id)===next) editQueues.delete(item.id);});
    render();
  }
  function addTag(raw) {
    const item=selectedEntry();
    if (!item) return;
    const tag=String(raw || '').trim();
    if (!tag) return;
    if (tag.length>60) return notify('Tags cannot exceed 60 characters.',true);
    if ((item.tags || []).some(existing=>sameTag(existing,tag))) {
      $('teaching-library-new-tag-input').value='';
      $('teaching-library-existing-tag').value='';
      return;
    }
    if ((item.tags || []).length>=12) return notify('You can add up to 12 tags.',true);
    $('teaching-library-new-tag-input').value='';
    $('teaching-library-existing-tag').value='';
    void saveMetadata(item,{tags:[...(item.tags || []),tag]});
  }
  function choose(item) {
    $('teaching-library-dialog').close();
    onChoose({...item});
  }
  async function preview(item) {
    selectedId=item.id;
    const video=$('teaching-library-preview');
    const key=item.id;
    previewKey=key;
    video.pause();video.removeAttribute('src');video.load();
    render();
    try {
      const url=await storage.cachedPlaybackUrl(item.asset_id || item.local_id);
      if (previewKey===key && $('teaching-library-dialog').open) {
        video.src=url;video.load();
      }
    } catch(error) {notify('Video preview unavailable: ' + error.message,true);}
  }
  async function remove(item) {
    if (!confirm('Remove this video from the ' + titleFor(item.library_type) +
        '? Videos attached to existing units or assignments will remain usable, but the Library will no longer protect the R2 object from retention cleanup.')) return;
    if (item.job_id) {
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
      title:recorded || !file.name || /^(blob|video|recording)(\.[^.]+)?$/i.test(file.name)
        ? 'Recording — ' + new Date().toLocaleString()
        : file.name.replace(/\.[^.]+$/, '').slice(0,200),
      tags:[],job_id:saved.job_id,local_id:saved.id,
      created_at:Date.now(),updated_at:Date.now()
    };
    pending.push(entry); persist();
    $('teaching-library-search').value='';
    selectedId=entry.id;
    render();
    if ($('teaching-library-dialog').open) {
      void preview(entry);
      $('teaching-library-list').querySelector('.is-selected')?.scrollIntoView({block:'nearest'});
      $('teaching-library-title').focus();$('teaching-library-title').select();
    }
    void synchronize(entry);
    notify('Video saved locally and selected. Rename it or add tags above; R2 upload runs in the background.');
    return entry;
  }
  async function saveFromEditor({type,assetId,jobId,localId,title}) {
    if (!validType(type)) throw new Error('Invalid teaching library.');
    if (!assetId && !jobId) throw new Error('Select a video before saving to the Library.');
    const already = entries().find(item=>item.library_type===type &&
      (jobId ? item.job_id===jobId : item.asset_id===assetId));
    if (already) return already;
    const entry = {
      id:crypto.randomUUID(),library_type:type,title:(title || 'Teaching video').slice(0,200),
      tags:[],created_at:Date.now()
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
  function open(type, {select = false} = {}) {
    if (!validType(type)) return;
    currentType = type; choosing = !!select;
    $('teaching-library-search').value = '';
    selectedId=null;previewKey=null;
    const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();
    $('teaching-library-dialog').showModal();
    render(); void refresh(); resume();
  }
  $('teaching-library-search').addEventListener('input',render);
  $('teaching-library-title').addEventListener('keydown',event=>{
    if(event.key==='Enter') $('teaching-library-title').blur();
  });
  $('teaching-library-title').addEventListener('change',()=>{
    const item=selectedEntry();if(item) void saveMetadata(item,{title:$('teaching-library-title').value});
  });
  $('teaching-library-existing-tag').addEventListener('change',event=>addTag(event.target.value));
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
  $('teaching-library-dialog').addEventListener('close',()=>{
    previewKey=null;
    const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();
  });
  $('teaching-library-close').addEventListener('click',()=>$('teaching-library-dialog').close());
  window.addEventListener('online',resume);
  window.addEventListener('still-media-synced',resume);
  function setUser() {pending=readPending();resume();void refresh();}
  return {open,saveFromEditor,setUser};
}
