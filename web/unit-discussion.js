import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {renderVideoTextContent} from './teaching-description.js';

import {adjacentUnitEntry} from './unit-lesson-sidebar.js';
import {commentMatchesFilter} from './lesson-comment-filter.js';
import {RELEASE_ID} from './release-id.js';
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

export function mountUnitDiscussion(root, {entry, isTeacher, userId, storage=defaultStorage, entries=[], onNavigate}) {
  if (userId && storage.user?.id !== userId) storage.setUser({id:userId});
  let selected = entry, comments = [], requestId = 0, posting = false, initialized = false, commentDrafts = drafts;
  root.innerHTML = `<div class="unit-watch review-stage"><header class="stage-heading"><div><span class="eyebrow">LESSON · POSTED BY TEACHER</span><h1 data-title></h1></div><div class="unit-actions stage-actions" data-actions></div></header><section class="unit-lesson-description student-rich-description" data-description hidden><h2>Lesson description</h2><div data-description-body></div></section><div class="unit-player video-shell"><video playsinline preload="metadata" aria-label="Lesson video"></video><div class="unit-empty" hidden>Choose a lesson from the list.</div></div><div class="unit-timeline"><span data-current>00:00</span><input type="range" min="0" max="1" step="0.1" value="0" aria-label="Video timeline"><span data-duration>00:00</span></div><div class="unit-controls transport"><div class="playback-main"><button class="icon-button" type="button" data-back aria-label="Seek backward 0.1 seconds">‹</button><button class="play-button" type="button" data-play aria-label="Play video">▶</button><button class="icon-button" type="button" data-forward aria-label="Seek forward 0.1 seconds">›</button><span data-speed></span><button class="quiet small" type="button" data-fullscreen>Full screen</button><button class="primary small" type="button" data-feedback aria-controls="unit-comments-panel">Feedback</button></div></div><div class="unit-markers" data-markers></div></div><aside class="unit-comments feedback-panel" id="unit-comments-panel"><header><div><span class="eyebrow">CLASS DISCUSSION</span><h2>Comments</h2></div><label class="unit-filter-label">Show<select data-filter aria-label="Comment filter"><option value="all">Everyone</option><option value="mine">My comments</option><option value="other_role">${isTeacher ? 'Student comments' : 'Teacher comments'}</option></select></label><button type="button" class="quiet small" data-refresh>Refresh</button></header><p class="unit-status" role="status" aria-live="polite"></p><div class="unit-comment-list" data-comments></div><form data-form><label for="unit-comment-body">Add a timestamped comment</label><textarea id="unit-comment-body" rows="3" maxlength="2000" placeholder="Share what you noticed…"></textarea><div class="unit-compose-row"><button type="button" class="quiet small" data-capture>Capture ${time(0)}</button><span class="unit-captured" data-captured></span><button class="primary small" type="submit" data-submit>Post comment</button></div><div class="unit-video-compose"><button type="button" class="quiet small" data-record-feedback>Record video</button><button type="button" class="quiet small" data-upload-feedback>Upload video</button><input type="file" accept="video/*" data-comment-file hidden><span class="unit-video-selected" data-video-selected></span><button type="button" class="quiet small" data-preview-feedback hidden>Preview</button><button type="button" class="quiet small" data-remove-feedback hidden>Remove</button></div></form></aside>`;
  // Keep async upload completion bound to this mount, even after navigation.
  const children=[...root.children];
  const $ = selector => children.map(node=>node.matches(selector)?node:node.querySelector(selector)).find(Boolean);
  let destroyed=false;
  const player = $('video'), status = $('.unit-status'), range = $('.unit-timeline input');
  const commentVideoId = item => item?.id ? 'lesson:'+item.id : null;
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
  const readPending=item=>{
    try{
      const record=JSON.parse(localStorage.getItem(pendingKey(item))||'null');
      if(RELEASE_ID&&record&&record.release_id!==RELEASE_ID){
        localStorage.removeItem(pendingKey(item));
        return null;
      }
      return record;
    }catch{return null;}
  };
  const persistPending=(item,record)=>localStorage.setItem(pendingKey(item),JSON.stringify({...record,...(RELEASE_ID?{release_id:RELEASE_ID}:{})}));
  const say = (text, error = false) => {status.textContent = text; status.classList.toggle('error', error);};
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
  async function choose(next) {
    if (initialized && selected?.id === next?.id) return;
    initialized = true;
    ++requestId; clearMediaPlayer(player); player.pause(); player.removeAttribute('src'); player.load();
    selected = next; comments = []; $('[data-title]').textContent = next?.title || 'Choose a lesson';
    const hasVideo=!!next?.asset_id, canComment=!!commentVideoId(next);
    $('[data-capture]').hidden=!hasVideo;
    $('[data-captured]').hidden=!hasVideo;
    $('[data-form] label').textContent=hasVideo?'Add a timestamped comment':'Add a comment';
    renderVideoTextContent($('.unit-watch'), {
      videoNodes: ['.unit-player','.unit-timeline','.unit-controls','.unit-markers'].map($),
      hasVideo, textSection: $('[data-description]'), textBody: $('[data-description-body]'),
      nodes: next?.description,storage,notify:say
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
    if(next){
      for(const [direction,label] of [[-1,'Previous lesson'],[1,'Next lesson']]){
        const neighbor=adjacentUnitEntry(entries,next.id,direction);
        const button=document.createElement('button');button.type='button';button.className='quiet small';button.textContent=label;
        button.disabled=!neighbor;button.onclick=()=>neighbor&&onNavigate?.(neighbor);actions.append(button);
      }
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
  return {player, destroy() {destroyed=true;clearMediaPlayer(player);window.removeEventListener('online',retryPending);window.removeEventListener('still-local-cache-cleared', onLocalCacheCleared); ++requestId; player.pause(); player.removeAttribute('src'); player.load(); player.removeEventListener('timeupdate', updateTimeline); player.removeEventListener('loadedmetadata', updateTimeline); player.removeEventListener('durationchange', updateTimeline); player.removeEventListener("play", updatePlayback); player.removeEventListener("pause", updatePlayback); root.replaceChildren();}};
}
