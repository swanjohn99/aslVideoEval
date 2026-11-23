// Unit Lesson and Assignment Libraries share the durable media queue, never
// duplicate the underlying Blob, and keep only pending-upload metadata locally.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';

const $ = id => document.getElementById(id);
const titleFor = type => type === 'unit' ? 'Unit Lesson Library' : 'Assignment Library';
const validType = type => type === 'unit' || type === 'assignment';

export function createTeachingLibrary({request, storage, notify, onChoose}) {
  let currentType = 'unit', choosing = false, serverEntries = [], pending = [];
  let previewKey = null, loadSequence = 0;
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
  const asTags = raw => raw.split(',').map(tag => tag.trim()).filter(Boolean).slice(0, 12);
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
  function render() {
    const search = $('teaching-library-search').value.trim().toLowerCase();
    const list = $('teaching-library-list');
    list.replaceChildren();
    const items = entries().filter(item => item.library_type === currentType &&
      (!search || [item.title, ...(item.tags || [])].join(' ').toLowerCase().includes(search)))
      .sort((a,b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
    $('teaching-library-heading').textContent = titleFor(currentType);
    $('teaching-library-help').textContent = choosing
      ? 'Choose a saved video to use in this ' + (currentType === 'unit' ? 'unit' : 'assignment') + '. The same server video can be reused in multiple classes.'
      : 'Saved videos are protected from automatic R2 deletion. Local storage cleanup can still remove downloaded copies.';
    $('teaching-library-select-hint').hidden = !choosing;
    for (const item of items) {
      const row = document.createElement('article'); row.className = 'teaching-library-item';
      const details = document.createElement('div'); details.className = 'teaching-library-item-detail';
      const heading = document.createElement('strong'); heading.textContent = item.title;
      const description = document.createElement('small');
      description.textContent = (item.tags || []).join(', ') +
        (item.job_id ? ' · Saved locally, uploading to R2' : ' · Protected on R2');
      details.append(heading,description);
      const actions = document.createElement('div'); actions.className = 'teaching-library-item-actions';
      function makeButton(label, handler, className = 'secondary') {
        const button = document.createElement('button');
        button.type = 'button'; button.className = className; button.textContent = label;
        button.addEventListener('click',handler); actions.append(button); return button;
      }
      makeButton('Preview',() => void preview(item));
      if (choosing) makeButton('Use this video',()=>{
        $('teaching-library-dialog').close();
        onChoose({...item});
      },'primary');
      makeButton('Edit',()=>void edit(item));
      makeButton('Delete',()=>void remove(item),'quiet danger');
      row.append(details,actions); list.append(row);
    }
    if (!items.length) {
      const empty = document.createElement('p'); empty.className = 'form-note';
      empty.textContent = search ? 'No videos match your search.' : 'No videos saved yet. Record or upload a reusable video.';
      list.append(empty);
    }
  }
  async function preview(item) {
    const video = $('teaching-library-preview');
    const key = item.id; previewKey = key;
    video.pause(); video.removeAttribute('src'); video.load();
    $('teaching-library-preview-panel').hidden = false;
    $('teaching-library-preview-title').textContent = item.title;
    try {
      const url = await storage.cachedPlaybackUrl(item.asset_id || item.local_id);
      if (previewKey === key && $('teaching-library-dialog').open) video.src = url;
    } catch (error) { notify('Video preview unavailable: ' + error.message,true); }
  }
  async function edit(item) {
    const newTitle = prompt('Video title',item.title);
    if (newTitle === null) return;
    const title = newTitle.trim();
    if (!title || title.length > 200) return notify('Enter a title up to 200 characters.',true);
    const rawTags = prompt('Tags (comma separated)',(item.tags || []).join(', '));
    if (rawTags === null) return;
    const tags = asTags(rawTags);
    if (item.job_id) {
      item.title = title; item.tags = tags; persist(); render(); return;
    }
    try {
      await request('/api/teaching-library/' + encodeURIComponent(item.id), {
        method:'PATCH',body:JSON.stringify({title,tags})
      });
      await refresh();
    } catch (error) {notify(error.message,true);}
  }
  async function remove(item) {
    if (!confirm('Remove this video from the ' + titleFor(item.library_type) +
        '? Videos attached to existing units or assignments will remain usable, but the Library will no longer protect the R2 object from retention cleanup.')) return;
    if (item.job_id) {pending = pending.filter(row=>row.id !== item.id); persist(); render(); return;}
    try {
      await request('/api/teaching-library/' + encodeURIComponent(item.id),{method:'DELETE'});
      if (previewKey === item.id) {
        $('teaching-library-preview').pause();
        $('teaching-library-preview-panel').hidden = true;
      }
      await refresh();
    } catch (error) {notify(error.message,true);}
  }
  async function storeFile(file) {
    if (!file || !file.size || file.size > 2 * 1024 ** 3)
      throw new Error('Choose a video up to 2 GB.');
    const media = await probeVideo(file);
    if (!(media.duration > 0 && media.width > 0 && media.height > 0))
      throw new Error('The video must contain usable media.');
    const saved = await storage.saveVideo(file, {
      kind:'reference',filename:file.name || 'library-video.webm'
    });
    const entry = {
      id:crypto.randomUUID(),library_type:currentType,
      title:(file.name || 'Library video').replace(/\.[^.]+$/, '').slice(0,200),
      tags:[],job_id:saved.job_id,local_id:saved.id,
      created_at:Date.now()
    };
    pending.push(entry); persist(); render(); void synchronize(entry);
    notify('Video saved locally. Its R2 upload continues in the background.');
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
    $('teaching-library-preview-panel').hidden = true;
    $('teaching-library-preview').pause();
    $('teaching-library-dialog').showModal();
    render(); void refresh(); resume();
  }
  $('teaching-library-search').addEventListener('input',render);
  $('teaching-library-upload').addEventListener('click',()=>$('teaching-library-file').click());
  $('teaching-library-file').addEventListener('change',event=>{
    const file=event.target.files?.[0];event.target.value='';
    if(file) void storeFile(file).catch(error=>notify(error.message,true));
  });
  $('teaching-library-record').addEventListener('click',()=>
    void recordStudentSubmission({
      title:'Record a reusable ' + (currentType === 'unit' ? 'unit lesson' : 'assignment') + ' video',
      onSubmit:async file=>{await storeFile(file);},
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
