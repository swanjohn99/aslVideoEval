import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {studioConnectivity} from './studio-connectivity.js';
import {renderVideoTextContent} from './teaching-description.js';

import {adjacentUnitEntry} from './unit-lesson-sidebar.js';
import {commentMatchesFilter} from './lesson-comment-filter.js';
const defaultStorage = new CloudflareStorage();
const drafts = new Map();
const postingTasks=new Map();
let commentFilter = 'all';
let playbackSpeed = 1;
const time = seconds => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return [Math.floor(value / 60), value % 60].map(part => String(part).padStart(2, '0')).join(':');
};
async function request(path, options = {}) {
  const response = await fetch(path, {credentials: 'same-origin', ...options, headers: {'Content-Type': 'application/json', ...options.headers}});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || result.error || 'The request could not be completed.');
  return result;
}

export function mountUnitDiscussion(root, {entry, unit, isTeacher, userId, onChanged, storage=defaultStorage, entries=[], onNavigate}) {
  if (userId && storage.user?.id !== userId) storage.setUser({id:userId});
  let selected = entry, selectedUnit = unit, comments = [], requestId = 0, posting = false, uploading = false, initialized = false, commentDrafts = drafts;
  root.innerHTML = `<div class="unit-watch review-stage"><header class="stage-heading"><div><span class="eyebrow">UNIT VIDEO · POSTED BY TEACHER</span><h1 data-title></h1></div><div class="unit-actions stage-actions" data-actions></div></header><section class="unit-lesson-description student-rich-description" data-description hidden><h2>Lesson description</h2><div data-description-body></div></section><div class="unit-player video-shell"><video playsinline preload="metadata" aria-label="Unit video"></video><div class="unit-empty" hidden>Choose a unit video from the list.</div></div><div class="unit-timeline"><span data-current>00:00</span><input type="range" min="0" max="1" step="0.1" value="0" aria-label="Video timeline"><span data-duration>00:00</span></div><div class="unit-controls transport"><div class="playback-main"><button class="icon-button" type="button" data-back aria-label="Seek backward 0.1 seconds">‹</button><button class="play-button" type="button" data-play aria-label="Play video">▶</button><button class="icon-button" type="button" data-forward aria-label="Seek forward 0.1 seconds">›</button><span data-speed></span><button class="quiet small" type="button" data-fullscreen>Full screen</button><button class="primary small" type="button" data-feedback aria-controls="unit-comments-panel">Feedback</button></div></div><div class="unit-markers" data-markers></div></div><aside class="unit-comments feedback-panel" id="unit-comments-panel"><header><div><span class="eyebrow">CLASS DISCUSSION</span><h2>Comments</h2></div><label class="unit-filter-label">Show<select data-filter aria-label="Comment filter"><option value="all">Everyone</option><option value="mine">My comments</option><option value="other_role">${isTeacher ? 'Student comments' : 'Teacher comments'}</option></select></label><button type="button" class="quiet small" data-refresh>Refresh</button></header><p class="unit-status" role="status" aria-live="polite"></p><div class="unit-comment-list" data-comments></div><form data-form><label for="unit-comment-body">Add a timestamped comment</label><textarea id="unit-comment-body" rows="3" maxlength="2000" placeholder="Share what you noticed…"></textarea><div class="unit-compose-row"><button type="button" class="quiet small" data-capture>Capture ${time(0)}</button><span class="unit-captured" data-captured></span><button class="primary small" type="submit" data-submit>Post comment</button></div><div class="unit-video-compose"><button type="button" class="quiet small" data-record-feedback>Record video</button><button type="button" class="quiet small" data-upload-feedback>Upload video</button><input type="file" accept="video/*" data-comment-file hidden><span class="unit-video-selected" data-video-selected></span><button type="button" class="quiet small" data-preview-feedback hidden>Preview</button><button type="button" class="quiet small" data-remove-feedback hidden>Remove</button></div></form></aside>`;
  // Keep async upload completion bound to this mount, even after navigation.
  const children=[...root.children];
  const $ = selector => children.map(node=>node.matches(selector)?node:node.querySelector(selector)).find(Boolean);
  let destroyed=false;
  const player = $('video'), status = $('.unit-status'), range = $('.unit-timeline input');
  const commentVideoId = item => item?.is_unit_lesson ? 'lesson:'+item.id : item?.id;
  const commentPath = item => `/api/feedback/videos/${encodeURIComponent(commentVideoId(item))}/comments`;
  const hasLessonVideo = () => !!selected?.asset_id;
  const draftKey = item => String(userId||'')+':'+commentVideoId(item);
  const draft = () => {
    if (!selected) return null;
    const key=draftKey(selected);
    if (!commentDrafts.has(key)) commentDrafts.set(key, {body: '', timestamp: 0, captured: false, resume: false,targetId:commentVideoId(selected),commentId:crypto.randomUUID()});
    return commentDrafts.get(key);
  };
  const pendingKey=item=>'clipresponse:pending-comment:'+draftKey(item);
  const readPending=item=>{try{return JSON.parse(localStorage.getItem(pendingKey(item))||'null');}catch{return null;}};
  const persistPending=(item,record)=>localStorage.setItem(pendingKey(item),JSON.stringify(record));
  const say = (text, error = false) => {status.textContent = text; status.classList.toggle('error', error);};
  const onVideoSaved = event => {
    if (onChanged && event.detail?.details?.kind === 'unit_feedback' &&
        event.detail.details.unit_id === selectedUnit?.id && root.isConnected)
      void Promise.resolve(onChanged(selected)).catch(error => say(error.message, true));
  };
  window.addEventListener('still-video-saved', onVideoSaved);
  const onLocalCacheCleared = () => {
    if (destroyed || !selected || !root.isConnected) return;
    initialized=false;
    void choose(selected);
  };
  window.addEventListener('still-local-cache-cleared',onLocalCacheCleared);
  const seek = timestamp => {if (!selected || !hasLessonVideo() || !Number.isFinite(timestamp)) return; player.currentTime = Math.max(0, Math.min(timestamp, Number.isFinite(player.duration) ? player.duration : timestamp)); updateTimeline();};
  const updatePlayback = () => {const button = $("[data-play]"); button.textContent = player.paused ? "▶" : "❚❚"; button.setAttribute("aria-label", player.paused ? "Play video" : "Pause video");};
  function updateTimeline() {
    if(destroyed)return;
    const duration = Number.isFinite(player.duration) ? player.duration : Number(selected?.duration) || 0;
    $('[data-current]').textContent = time(player.currentTime);
    $('[data-duration]').textContent = time(duration);
    range.max = duration || 1; range.value = player.currentTime || 0;
    updatePlayback();
    $('[data-capture]').textContent = `Capture ${time(draft()?.captured ? draft().timestamp : player.currentTime)}`;
    $('[data-captured]').textContent = draft()?.captured ? 'Timestamp captured' : '';
    const attached = draft()?.file;
    $('[data-submit]').disabled = posting || (!draft()?.body.trim() && !attached);
    $('#unit-comment-body').readOnly=posting || !!(selected&&readPending(selected));
    $('[data-video-selected]').textContent = attached ? attached.name || 'Recorded video' : '';
    $('[data-preview-feedback]').hidden = !attached;
    $('[data-remove-feedback]').hidden = !attached;
    for (const selector of ['[data-record-feedback]', '[data-upload-feedback]', '[data-preview-feedback]', '[data-remove-feedback]']) $(selector).disabled = posting || !!(selected&&readPending(selected));
    for (const node of root.querySelectorAll('[data-timestamp]')) node.classList.toggle('active', Math.abs(Number(node.dataset.timestamp) - player.currentTime) < 2);
  }
  function renderComments() {
    const list = $('[data-comments]'); list.replaceChildren(); $('[data-markers]').replaceChildren();
    const visible = comments.filter(item => commentMatchesFilter(item, commentFilter, isTeacher, userId));
    if (!visible.length) {const empty = document.createElement('p'); empty.className = 'unit-comment-empty'; empty.textContent = comments.length ? 'No comments match this filter.' : 'Start the discussion with a text or video comment.'; list.append(empty);}
    for (const item of visible) {
      const article = document.createElement('article'); article.className = 'unit-comment'; if(item.timestamp!=null && hasLessonVideo())article.dataset.timestamp = item.timestamp;
      const heading = document.createElement('header'), author = document.createElement('strong'); author.textContent = item.author_name; heading.append(author);
      if (item.is_teacher) {const badge = document.createElement('span'); badge.className = 'unit-teacher-badge'; badge.textContent = 'Teacher'; heading.append(badge);}
      const jump = document.createElement('button'); jump.type = 'button'; jump.className = 'unit-comment-time'; jump.textContent = time(item.timestamp); jump.setAttribute('aria-label', `Jump to ${time(item.timestamp)}`); jump.onclick = () => seek(item.timestamp); if(item.timestamp!=null && hasLessonVideo())heading.append(jump);
      const body = document.createElement('p'); body.textContent = item.body;
      const footer = document.createElement('footer'), date = document.createElement('time'); date.dateTime = new Date(item.created_at).toISOString(); date.textContent = new Date(item.created_at).toLocaleString(); footer.append(date);
      if (item.can_delete) {const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'unit-text-button'; remove.textContent = 'Delete'; remove.onclick = async () => {try {await request(`${commentPath(selected)}/${encodeURIComponent(item.id)}`, {method: 'DELETE'}); await loadComments();} catch (error) {say(error.message, true);}}; footer.append(remove);}
      article.append(heading);
      if (item.asset_id) {
        const play = document.createElement('button');
        play.type = 'button'; play.className = 'quiet small unit-play-feedback'; play.textContent = 'Play video feedback';
        play.onclick = () => openVideoPopup({assetId:item.asset_id, storage, title: `Video feedback from ${item.author_name}`, isUploader: item.author_id === userId});
        article.append(play);
      }
      if (String(item.body || '').trim()) article.append(body);
      article.append(footer); list.append(article);
      if(item.timestamp==null || !hasLessonVideo())continue;
      const marker = document.createElement('button'); marker.type = 'button'; marker.className = 'unit-marker'; marker.textContent = '●'; marker.title = `${time(item.timestamp)} · ${item.author_name}: ${item.body}`; marker.setAttribute('aria-label', marker.title); marker.dataset.timestamp = item.timestamp; marker.style.left = `${Math.min(100, item.timestamp / (Number(selected.duration) || 1) * 100)}%`; marker.onclick = () => seek(item.timestamp); $('[data-markers]').append(marker);
    }
    updateTimeline();
  }
  async function loadComments() {
    const id = commentVideoId(selected), selectedId = selected?.id, sequence = ++requestId;
    if (!id) return;
    say('Loading comments…');
    try {const result = await request(commentPath(selected)); if (destroyed || sequence !== requestId || selected?.id !== selectedId) return; comments = result.comments;
      const all=$('[data-filter]').querySelector('option[value="all"]');
      all.textContent=result.comments_private&&!isTeacher?'My and teacher comments':'Everyone';
      renderComments(); say('');}
    catch (error) {if (sequence === requestId) say(error.message, true);}
  }
  async function saveCurrentLessonToLibrary() {
    if (!isTeacher || !selected?.asset_id) return;
    try {
      await request('/api/teaching-library', {
        method:'POST',body:JSON.stringify({
          id:crypto.randomUUID(),library_type:'unit',asset_id:selected.asset_id,
          title:selected.title || 'Unit lesson',tags:[]
        })
      });
      say('Lesson saved to the Lesson Library. It is protected on R2, not in the local cache.');
    } catch(error) {say(error.message,true);}
  }
  async function openLessonLibraryPicker() {
    if (!isTeacher || !selectedUnit?.id) return;
    let response;
    try {response=await request('/api/teaching-library');}
    catch(error) {say(error.message,true);return;}
    // This picker posts videos to a unit. Description-only Library entries
    // remain available in the Library editor, but have no media asset to post.
    const entries=(response.entries || []).filter(item => item.library_type==='unit' && item.asset_id);
    const dialog=document.createElement('dialog');
    dialog.className='unit-lesson-library-picker';
    const heading=document.createElement('h2');heading.textContent='Lesson Library';
    const instructions=document.createElement('p');
    instructions.textContent='Reuse a saved lesson without uploading another video. R2 storage is protected; device copies can still be cleared.';
    const search=document.createElement('input');search.type='search';
    search.placeholder='Search lesson titles and tags';search.setAttribute('aria-label','Search Lesson Library');
    const list=document.createElement('div');list.className='unit-lesson-picker-list';
    const preview=document.createElement('video');preview.controls=true;preview.playsInline=true;preview.preload='none';
    preview.hidden=true;
    preview.style.cssText='width:100%;max-height:250px;background:#141c20;border-radius:8px';
    const close=document.createElement('button');close.type='button';close.className='quiet small';close.textContent='Close';
    close.onclick=()=>dialog.close();
    const render=()=>{
      const term=search.value.trim().toLowerCase();
      const filtered=entries.filter(item=>[item.title,...(item.tags||[])].join(' ').toLowerCase().includes(term));
      list.replaceChildren();
      for (const entry of filtered) {
        const row=document.createElement('div');row.className='unit-lesson-picker-item';
        const title=document.createElement('strong');title.textContent=entry.title;
        const actions=document.createElement('div');actions.className='unit-lesson-picker-actions';
        const inspect=document.createElement('button');inspect.type='button';inspect.className='quiet small';inspect.textContent='Preview';
        inspect.onclick=()=>void storage.cachedPlaybackUrl(entry.asset_id).then(url=>{
          if(dialog.open){preview.src=url;preview.hidden=false;previewSpeeds.hidden=false;}
        }).catch(error=>say(error.message,true));
        const attach=document.createElement('button');attach.type='button';attach.className='primary small';attach.textContent='Post to this unit';
        attach.onclick=()=>void (async()=>{
          attach.disabled=true;
          try {
            await request('/api/media/attachments',{
              method:'POST',body:JSON.stringify({
                asset_id:entry.asset_id,kind:'unit_feedback',
                unit_id:selectedUnit.id,title:entry.title,client_request_id:crypto.randomUUID()
              })
            });
            dialog.close();
            await onChanged(selected);
            say('Saved lesson posted to this unit.');
          }catch(error){attach.disabled=false;say(error.message,true);}
        })();
        actions.append(inspect,attach);row.append(title,actions);list.append(row);
      }
      if(!filtered.length) {
        const blank=document.createElement('p');blank.textContent=entries.length?'No matching lessons.':'No saved unit lessons yet. Use Save to Library on a posted video.';
        list.append(blank);
      }
    };
    search.addEventListener('input',render);
    dialog.addEventListener('close',()=>{preview.pause();preview.removeAttribute('src');dialog.remove();});
    dialog.append(heading,instructions,search,list,preview,close);
    const previewSpeeds=attachPlaybackSpeedControls(preview);
    previewSpeeds.hidden=true;
    document.body.append(dialog);render();dialog.showModal();
  }
  async function choose(next) {
    if (initialized && selected?.id === next?.id) return;
    initialized = true;
    ++requestId; clearMediaPlayer(player); player.pause(); player.removeAttribute('src'); player.load();
    selected = next; comments = []; $('[data-title]').textContent = next?.title || 'Choose a unit video';
    const hasVideo=!!next?.asset_id, canComment=!!commentVideoId(next)&&(hasVideo||next?.is_unit_lesson);
    $('[data-capture]').hidden=!hasVideo;
    $('[data-captured]').hidden=!hasVideo;
    $('[data-form] label').textContent=hasVideo?'Add a timestamped comment':'Add a comment';
    $('.stage-heading .eyebrow').textContent=next?.is_unit_lesson?'LESSON · POSTED BY TEACHER':'UNIT VIDEO · POSTED BY TEACHER';
    renderVideoTextContent($('.unit-watch'), {
      videoNodes: ['.unit-player','.unit-timeline','.unit-controls','.unit-markers'].map($),
      hasVideo, textSection: $('[data-description]'), textBody: $('[data-description-body]'),
      nodes: next?.description
    });
    $('.unit-comments').hidden=!canComment;
    root.classList.toggle('no-comments',!canComment);
    $('[data-feedback]').hidden=!canComment;
    player.hidden=!hasVideo; $('.unit-empty').hidden=hasVideo;
    const form = $('[data-form]'); form.hidden = !canComment;
    const pending=next&&readPending(next);
    if(pending){commentDrafts.set(draftKey(next),{...pending,captured:true,file:pending.jobId?{name:'Video comment'}:null});}
    const entryDraft = draft(); $('#unit-comment-body').value = entryDraft?.body || '';
    const actions = $('[data-actions]'); actions.replaceChildren();
    if(next?.is_unit_lesson){
      for(const [direction,label] of [[-1,'Previous lesson'],[1,'Next lesson']]){
        const neighbor=adjacentUnitEntry(entries,next.id,direction);
        const button=document.createElement('button');button.type='button';button.className='quiet small';button.textContent=label;
        button.disabled=!neighbor;button.onclick=()=>neighbor&&onNavigate?.(neighbor);actions.append(button);
      }
    } else if (isTeacher) {
      const titleField = document.createElement('input'); titleField.type = 'text'; titleField.maxLength = 200; titleField.placeholder = 'Video title'; titleField.setAttribute('aria-label', 'Unit video title (optional)'); titleField.dataset.uploadTitle = '';
      const upload = document.createElement('button'); upload.type = 'button'; upload.className = 'primary small'; upload.textContent = 'Post videos'; upload.onclick = () => {$('[data-files]').files.length ? void postFiles($('[data-files]').files) : $('[data-files]').click();};
      const files = document.createElement('input'); files.type = 'file'; files.accept = 'video/*'; files.multiple = true; files.hidden = true; files.dataset.files = '';
      files.onchange = () => void postFiles(files.files);
      const record = document.createElement('button'); record.type = 'button'; record.className = 'quiet small'; record.textContent = 'Record video'; record.onclick = () => {const target = selectedUnit; void recordStudentSubmission({title: 'Record unit video', onSubmit: async file => {await storage.saveVideo(file, {kind: 'unit_feedback', unit_id: target.id, title: 'Unit recording', filename: file.name || 'unit-recording.webm'});}}).catch(error => say(error.message, true));};
      const chooseLibrary = document.createElement('button');
      chooseLibrary.type='button';chooseLibrary.className='quiet small';chooseLibrary.textContent='Add from Library';
      chooseLibrary.onclick=()=>void openLessonLibraryPicker();
      actions.append(titleField, files, upload, chooseLibrary, record);
      if (next?.asset_id) {
        const saveLibrary = document.createElement('button');
        saveLibrary.type='button';saveLibrary.className='quiet small';saveLibrary.textContent='Save to Library';
        saveLibrary.onclick=()=>void saveCurrentLessonToLibrary();
        actions.append(saveLibrary);
      }
      if (next) {const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'quiet small danger'; remove.textContent = 'Remove video'; remove.onclick = async () => {if (!confirm(`Remove “${next.title}” and its comments?`)) return; try {await request(`/api/feedback/videos/${next.id}`, {method: 'DELETE'}); await onChanged(next);} catch (error) {say(error.message, true);}}; actions.append(remove);}
    }
    if (next?.asset_id) {
      // Unit discussion owns a separate storage facade; provide the same
      // authenticated asset date as Studio so the retention scheduler does
      // not misclassify new lesson videos as age-unknown.
      if (next.asset_id) storage.records.set(next.asset_id,{
        id:next.asset_id,created_at:next.created_at,
        archive_expires_at:next.archive_expires_at || null
      });
      const requestedId = next.id;
      const olderButton = document.createElement('button');
      olderButton.type='button';
      olderButton.className='quiet small';
      olderButton.textContent='Download older video';
      olderButton.hidden=true;
      actions.append(olderButton);
      olderButton.addEventListener('click', async () => {
        olderButton.disabled=true;
        try {
          await storage.bindPlayer(player, next.asset_id, {userInitiated:true,onError:error => say(error.message,true)});
          if (selected?.id === requestedId) olderButton.hidden=true;
        } catch(error) {say(error.message,true);}
        finally {olderButton.disabled=false;}
      });
      void storage.bindPlayer(player, next.asset_id, {
        automatic:true,
        onDeferred:()=>{if(selected?.id===requestedId && !storage.getNoAutoDownload())olderButton.hidden=false;},
        onError:error => say(error.message,true)
      }).then(() => {if (selected?.id === requestedId) player.playbackRate = playbackSpeed;});
    }
    renderComments(); updateTimeline();
    if(canComment){void loadComments();if(pending)void postPending(next,pending);}
  }
  async function postFiles(fileList) {
    if (uploading || !selectedUnit?.id) return;
    const files = [...fileList]; if (!files.length) return;
    uploading = true;
    try {
      for (const [index, file] of files.entries()) {
        const title = (files.length === 1 && $('[data-upload-title]').value.trim()) || file.name.replace(/\.[^.]+$/, '') || 'Unit video';
        await storage.saveVideo(file, {kind: 'unit_feedback', unit_id: selectedUnit.id, title: title.slice(0, 200), filename: file.name || 'unit-video.webm'});
        const remaining = new DataTransfer(); for (const pending of files.slice(index + 1)) remaining.items.add(pending);
        $('[data-files]').files = remaining.files;
      }
      $('[data-upload-title]').value = '';
      say('Videos saved locally.');
    } catch (error) {say(`${error.message} Any videos already posted are saved.`, true);}
    finally {uploading = false; const upload = $('[data-actions] button'); if (upload) upload.textContent = $('[data-files]').files.length ? 'Retry remaining video' : 'Post videos';}
  }
  player.addEventListener('timeupdate', updateTimeline); player.addEventListener('loadedmetadata', updateTimeline); player.addEventListener('durationchange', updateTimeline);
  player.addEventListener("play", updatePlayback); player.addEventListener("pause", updatePlayback);
  $("[data-play]").onclick = () => {
    if (!selected) return;
    if (player.paused) {
      const pending=requestMediaPlayerPlay(player);
      if (pending) {void pending.catch(error=>say(error.message,true));return;}
      void player.play().catch(error=>say(error.message,true));
    } else player.pause();
  };
  $("[data-back]").onclick = () => seek((player.currentTime || 0) - 0.1);
  $("[data-forward]").onclick = () => seek((player.currentTime || 0) + 0.1);
  $("[data-feedback]").onclick = () => {const panel = $(".unit-comments"); panel.scrollIntoView({behavior: "smooth", block: "nearest"}); $("#unit-comment-body").focus({preventScroll: true});};
  player.ondblclick = () => $("[data-fullscreen]").click();
  range.oninput = () => seek(Number(range.value));
  attachPlaybackSpeedControls(player,{container:$('[data-speed]'),initialRate:playbackSpeed,onChange:rate=>{playbackSpeed=rate;},fullscreenButton:$('[data-fullscreen]'),fullscreenTarget:$('.unit-player'),onFullscreenError:error=>say(error.message,true)});
  $('[data-refresh]').onclick = () => {void loadComments();const pending=selected&&readPending(selected);if(pending)void postPending(selected,pending);};
  $('[data-filter]').value = commentFilter; $('[data-filter]').onchange = event => {commentFilter = event.target.value; renderComments();};
  $('[data-capture]').onclick = () => {const entryDraft = draft(); if (!entryDraft) return; if (!entryDraft.captured) entryDraft.resume = !player.paused; entryDraft.timestamp = hasLessonVideo()?Math.min(player.currentTime || 0, Number(selected.duration) || player.currentTime || 0):null; entryDraft.captured = true; player.pause(); updateTimeline();};
  function captureForVideo() {if (selected && !draft()?.captured) $('[data-capture]').click();}
  async function saveCommentFile(file, id) {
    const entryDraft = commentDrafts.get(id);
    if (!entryDraft) throw new Error('The comment draft is no longer available.');
    const saved = await storage.saveVideo(file, {kind: 'unit_comment', feedback_video_id: entryDraft.targetId,
      filename: file.name || 'video-feedback.webm'});
    entryDraft.file = file;
    entryDraft.localId = saved.id;
    entryDraft.jobId = saved.job_id;
    entryDraft.assetId = null;
    if (selected && draftKey(selected) === id) updateTimeline();
  }
  $('[data-record-feedback]').onclick = () => {
    if (!selected || posting) return;
    captureForVideo();
    const id = draftKey(selected);
    void recordStudentSubmission({title: 'Record video feedback', onSubmit: file => saveCommentFile(file, id)})
      .catch(error => say(error.message, true));
  };
  $('[data-upload-feedback]').onclick = () => {if (selected && !posting) {captureForVideo(); $('[data-comment-file]').click();}};
  $('[data-comment-file]').onchange = event => {
    const file = event.target.files?.[0], id = selected && draftKey(selected);
    event.target.value = '';
    if (!id || !file || posting) return;
    if (!file.type.startsWith('video/')) {say('Choose a video file.', true); return;}
    openVideoPopup({file, title: 'Preview video feedback', onUse: () => saveCommentFile(file, id), isUploader: true});
  };
  $('[data-preview-feedback]').onclick = () => {const localId = draft()?.localId; if (localId) openVideoPopup({assetId:localId, storage, title: 'Preview video feedback', isUploader: true});};
  $('[data-remove-feedback]').onclick = () => {const entryDraft = draft(); if (entryDraft && !posting) {entryDraft.file = null; entryDraft.assetId = null; entryDraft.jobId=null; entryDraft.localId=null; updateTimeline();}};
  $('#unit-comment-body').onfocus = () => {const entryDraft = draft(); if (entryDraft && !entryDraft.captured) $('[data-capture]').click();};
  $('#unit-comment-body').oninput = event => {const entryDraft = draft(); if (entryDraft) {entryDraft.body = event.target.value; updateTimeline();}};
  $('#unit-comment-body').onkeydown = event => {if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); if (!$('[data-submit]').disabled) $('[data-form]').requestSubmit();}};
  async function postPending(target,record){
    if(!target||!record||posting)return;
    const key=draftKey(target), session=storage.mediaSession;
    posting=true;updateTimeline();
    say(record.jobId?'Synchronizing video comment… You may continue to another lesson.':'Posting comment…');
    let task=postingTasks.get(key);
    if(!task){
      task=(async()=>{
        let assetId=record.assetId||null;
        if(record.jobId&&!assetId){
          const synced=await session.awaitSynced(record.jobId);
          assetId=synced.asset_id||synced.asset?.id||synced.receipt?.asset_id;
          if(!assetId)throw new Error('The saved video has no server asset.');
        }
        if(storage.user?.id!==userId)throw new Error('The active account changed.');
        await request(commentPath(target),{method:'POST',body:JSON.stringify({
          comment_id:record.commentId,timestamp:record.timestamp,body:record.body,asset_id:assetId
        })});
        if(readPending(target)?.commentId===record.commentId)localStorage.removeItem(pendingKey(target));
        drafts.delete(key);
      })();
      postingTasks.set(key,task);
      void task.finally(()=>{if(postingTasks.get(key)===task)postingTasks.delete(key);}).catch(()=>{});
    }
    try{
      await task;
      if(!destroyed&&selected?.id===target.id){
        $('#unit-comment-body').value='';
        await loadComments();
        if(record.resume&&hasLessonVideo())await player.play().catch(()=>{});
        say('Comment posted.');
      }
    }catch(error){
      if(!destroyed)say('Comment saved locally. Refresh to retry: '+error.message,true);
    }finally{posting=false;updateTimeline();}
  }
  const retryPending=()=>{const pending=selected&&readPending(selected);if(pending)void postPending(selected,pending);};
  window.addEventListener('online',retryPending);
  $('[data-form]').onsubmit=event=>{
    event.preventDefault();
    const target=selected,entryDraft=draft();
    if(!target||!commentVideoId(target)||posting)return;
    const existing=readPending(target);
    if(existing){void postPending(target,existing);return;}
    if(!entryDraft?.body.trim()&&!entryDraft?.file)return;
    if(!entryDraft.captured)$('[data-capture]').click();
    const record={targetId:commentVideoId(target),commentId:entryDraft.commentId,body:entryDraft.body,
      timestamp:target.asset_id?entryDraft.timestamp:null,jobId:entryDraft.jobId||null,
      assetId:entryDraft.assetId||null,localId:entryDraft.localId||null,resume:entryDraft.resume};
    try{persistPending(target,record);}catch(error){say('Could not save the comment locally: '+error.message,true);return;}
    void postPending(target,record);
  };
  void choose(entry);
  return {player, destroy() {destroyed=true;clearMediaPlayer(player);window.removeEventListener('online',retryPending);window.removeEventListener('still-video-saved', onVideoSaved);window.removeEventListener('still-local-cache-cleared', onLocalCacheCleared); ++requestId; player.pause(); player.removeAttribute('src'); player.load(); player.removeEventListener('timeupdate', updateTimeline); player.removeEventListener('loadedmetadata', updateTimeline); player.removeEventListener('durationchange', updateTimeline); player.removeEventListener("play", updatePlayback); player.removeEventListener("pause", updatePlayback); root.replaceChildren();}};
}
