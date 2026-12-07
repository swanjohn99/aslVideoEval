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
  let blobState = null, replyTarget = null;
  const isBlobLesson = item => Boolean(item?.class_blobs && item?.class_id && item?.id);
  const blobCommentsPath = item => `/api/classes-data/lessons/${encodeURIComponent(item.id)}/comments?class_id=${encodeURIComponent(item.class_id)}`;
  root.innerHTML = `<div class="unit-watch review-stage"><header class="stage-heading"><div><span class="eyebrow">LESSON · POSTED BY TEACHER</span><h1 data-title></h1></div><div class="unit-actions stage-actions" data-actions></div></header><section class="unit-lesson-description student-rich-description" data-description hidden><h2>Lesson description</h2><div data-description-body></div></section><div class="unit-player video-shell"><video playsinline preload="metadata" aria-label="Lesson video"></video><div class="unit-empty" hidden>Choose a lesson from the list.</div></div><div class="unit-timeline"><span data-current>00:00</span><input type="range" min="0" max="1" step="0.1" value="0" aria-label="Video timeline"><span data-duration>00:00</span></div><div class="unit-controls transport"><div class="playback-main"><button class="icon-button" type="button" data-back aria-label="Seek backward 0.1 seconds">‹</button><button class="play-button" type="button" data-play aria-label="Play video">▶</button><button class="icon-button" type="button" data-forward aria-label="Seek forward 0.1 seconds">›</button><span data-speed></span><button class="quiet small" type="button" data-fullscreen>Full screen</button><button class="primary small" type="button" data-feedback aria-controls="unit-comments-panel">Feedback</button></div></div><div class="unit-markers" data-markers></div></div><aside class="unit-comments feedback-panel" id="unit-comments-panel"><header><div><span class="eyebrow">CLASS DISCUSSION</span><h2>Comments</h2></div><label class="unit-filter-label">Show<select data-filter aria-label="Comment filter"><option value="all">Everyone</option><option value="mine">My comments</option><option value="other_role">${isTeacher ? 'Student comments' : 'Teacher comments'}</option></select></label><button type="button" class="quiet small" data-refresh>Refresh</button></header><p class="unit-status" role="status" aria-live="polite"></p><div class="unit-comment-list" data-comments></div><form data-form><div class="unit-reply-banner" data-reply-banner hidden><span data-reply-label></span><button type="button" class="unit-text-button" data-cancel-reply>Cancel</button></div><label for="unit-comment-body">Add a timestamped comment</label><textarea id="unit-comment-body" rows="3" maxlength="2000" placeholder="Share what you noticed…"></textarea><div class="unit-compose-row"><button type="button" class="quiet small" data-capture>Capture ${time(0)}</button><span class="unit-captured" data-captured></span><button class="primary small" type="submit" data-submit>Post comment</button></div><div class="unit-video-compose"><button type="button" class="quiet small" data-record-feedback>Record video</button><button type="button" class="quiet small" data-upload-feedback>Upload video</button><input type="file" accept="video/*" data-comment-file hidden><span class="unit-video-selected" data-video-selected></span><button type="button" class="quiet small" data-preview-feedback hidden>Preview</button><button type="button" class="quiet small" data-remove-feedback hidden>Remove</button></div></form></aside>`;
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
  const updateReplyBanner = () => {
    const banner = $('[data-reply-banner]');
    if (!banner) return;
    banner.hidden = !replyTarget;
    if (replyTarget) $('[data-reply-label]').textContent = `Replying to ${replyTarget.author_name}`;
  };
  $('[data-cancel-reply]').onclick = () => {replyTarget = null; updateReplyBanner();};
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
  function mergeBlobComments(state) {
    const merged = [];
    for (const c of state?.teacher_comments || []) {
      merged.push({
        ...c,
        author_id: state.teacher_id,
        author_name: state.teacher_name || 'Teacher',
        is_teacher: true,
        can_delete: isTeacher,
        teacher_replies: []
      });
    }
    for (const thread of state?.student_threads || []) {
      const repliesByTarget = new Map();
      for (const r of thread.teacher_replies || []) {
        const list = repliesByTarget.get(r.target_comment_id) || [];
        list.push(r);
        repliesByTarget.set(r.target_comment_id, list);
      }
      for (const c of thread.comments || []) {
        merged.push({
          ...c,
          author_id: thread.student_id,
          author_name: thread.student_name || 'Student',
          is_teacher: false,
          can_delete: !isTeacher && thread.student_id === userId,
          teacher_replies: (repliesByTarget.get(c.id) || []).sort((a,b)=>(a.created_at||0)-(b.created_at||0))
        });
      }
    }
    return merged.sort((a, b) => {
      const ta = a.timestamp == null ? Number.POSITIVE_INFINITY : Number(a.timestamp);
      const tb = b.timestamp == null ? Number.POSITIVE_INFINITY : Number(b.timestamp);
      if (ta !== tb) return ta - tb;
      if ((a.created_at || 0) !== (b.created_at || 0)) return (a.created_at || 0) - (b.created_at || 0);
      return String(a.id).localeCompare(String(b.id));
    });
  }
  async function deleteBlobComment(item) {
    if (!selected || !blobState) return;
    if (item.is_teacher && isTeacher) {
      const next = (blobState.teacher_comments || []).filter(c => c.id !== item.id);
      await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/teacher-comments`, {
        method: 'POST',
        body: JSON.stringify({class_id: selected.class_id, expected_revision: blobState.teacher_revision || 0, client_request_id: crypto.randomUUID(), comments: next})
      });
    } else if (!item.is_teacher && !isTeacher && item.author_id === userId) {
      const ownThread = (blobState.student_threads || []).find(t => t.student_id === userId);
      const next = (ownThread?.comments || []).filter(c => c.id !== item.id);
      await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/student-comments`, {
        method: 'POST',
        body: JSON.stringify({class_id: selected.class_id, expected_student_revision: ownThread?.student_revision || 0, client_request_id: crypto.randomUUID(), comments: next})
      });
    }
  }
  async function deleteBlobTeacherReply(studentId, replyId) {
    if (!selected || !blobState || !isTeacher) return;
    const thread = (blobState.student_threads || []).find(t => t.student_id === studentId);
    if (!thread) return;
    const next = (thread.teacher_replies || []).filter(r => r.id !== replyId);
    await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/student-comments/${encodeURIComponent(studentId)}/replies`, {
      method: 'POST',
      body: JSON.stringify({class_id: selected.class_id, expected_teacher_revision: thread.teacher_revision || 0, client_request_id: crypto.randomUUID(), replies: next})
    });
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
      if (isBlobLesson(selected)) {
        // Students clicking Reply only position their new comment at that timestamp/spot.
        // Only teachers attach a reply to a student's comment.
        if (!isTeacher || !item.is_teacher) {
          const replyBtn = document.createElement('button');
          replyBtn.type = 'button'; replyBtn.className = 'unit-text-button'; replyBtn.textContent = 'Reply';
          replyBtn.onclick = () => {
            if (isTeacher && !item.is_teacher) {
              replyTarget = {student_id: item.author_id, comment_id: item.id, author_name: item.author_name};
              updateReplyBanner();
            } else {
              replyTarget = null;
              updateReplyBanner();
              const entryDraft = draft();
              if (entryDraft && item.timestamp != null && hasLessonVideo()) {
                entryDraft.timestamp = item.timestamp;
                entryDraft.captured = true;
                seek(item.timestamp);
                player.pause();
                updateTimeline();
              }
            }
            $('#unit-comment-body').focus();
          };
          footer.append(replyBtn);
        }
      }
      if (item.can_delete) {const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'unit-text-button'; remove.textContent = 'Delete'; remove.onclick = async () => {try {if (isBlobLesson(selected)) await deleteBlobComment(item); else await request(`${commentPath(selected)}/${encodeURIComponent(item.id)}`, {method: 'DELETE'}); await loadComments();} catch (error) {say(error.message, true);}}; footer.append(remove);}
      article.append(heading);
      if (item.asset_id) {
        const play = document.createElement('button');
        play.type = 'button'; play.className = 'quiet small unit-play-feedback'; play.textContent = 'Play video feedback';
        play.onclick = () => openVideoPopup({assetId:item.asset_id, storage, title: `Video feedback from ${item.author_name}`, isUploader: item.author_id === userId});
        article.append(play);
      }
      if (String(item.body || '').trim()) article.append(body);
      article.append(footer);
      if (Array.isArray(item.teacher_replies) && item.teacher_replies.length) {
        const repliesBox = document.createElement('div');
        repliesBox.className = 'unit-teacher-replies';
        for (const reply of item.teacher_replies) {
          const replyEl = document.createElement('article');
          replyEl.className = 'unit-comment unit-teacher-reply';
          const rHead = document.createElement('header');
          const rAuthor = document.createElement('strong'); rAuthor.textContent = blobState?.teacher_name || 'Teacher';
          const rBadge = document.createElement('span'); rBadge.className = 'unit-teacher-badge'; rBadge.textContent = 'Teacher reply';
          rHead.append(rAuthor, rBadge);
          replyEl.append(rHead);
          if (reply.asset_id) {
            const play = document.createElement('button');
            play.type = 'button'; play.className = 'quiet small unit-play-feedback'; play.textContent = 'Play video feedback';
            play.onclick = () => openVideoPopup({assetId:reply.asset_id, storage, title: `Video reply from ${blobState?.teacher_name || 'Teacher'}`, isUploader: isTeacher});
            replyEl.append(play);
          }
          if (String(reply.body || '').trim()) {
            const rBody = document.createElement('p'); rBody.textContent = reply.body; replyEl.append(rBody);
          }
          const rFoot = document.createElement('footer');
          const rDate = document.createElement('time'); rDate.dateTime = new Date(reply.created_at).toISOString(); rDate.textContent = new Date(reply.created_at).toLocaleString();
          rFoot.append(rDate);
          if (isTeacher) {
            const delReply = document.createElement('button');
            delReply.type = 'button'; delReply.className = 'unit-text-button'; delReply.textContent = 'Delete';
            delReply.onclick = async () => {try {await deleteBlobTeacherReply(item.author_id, reply.id); await loadComments();} catch (error) {say(error.message, true);}};
            rFoot.append(delReply);
          }
          replyEl.append(rFoot);
          repliesBox.append(replyEl);
        }
        article.append(repliesBox);
      }
      list.append(article);
      if(item.timestamp==null || !hasLessonVideo())continue;
      const marker = document.createElement('button'); marker.type = 'button'; marker.className = 'unit-marker'; marker.textContent = '●'; marker.title = `${time(item.timestamp)} · ${item.author_name}: ${item.body}`; marker.setAttribute('aria-label', marker.title); marker.dataset.timestamp = item.timestamp; marker.style.left = `${Math.min(100, item.timestamp / (Number(selected.duration) || 1) * 100)}%`; marker.onclick = () => seek(item.timestamp); $('[data-markers]').append(marker);
    }
    updateTimeline();
  }
  async function loadComments() {
    const id = commentVideoId(selected), selectedId = selected?.id, sequence = ++requestId;
    if (!id) return;
    say('Loading comments…');
    try {
      if (isBlobLesson(selected)) {
        const result = await request(blobCommentsPath(selected));
        if (destroyed || sequence !== requestId || selected?.id !== selectedId) return;
        blobState = result;
        comments = mergeBlobComments(result);
        const all=$('[data-filter]').querySelector('option[value="all"]');
        all.textContent=result.comments_private&&!isTeacher?'My and teacher comments':'Everyone';
        renderComments(); say('');
        return;
      }
      const result = await request(commentPath(selected)); if (destroyed || sequence !== requestId || selected?.id !== selectedId) return; comments = result.comments;
      const all=$('[data-filter]').querySelector('option[value="all"]');
      all.textContent=result.comments_private&&!isTeacher?'My and teacher comments':'Everyone';
      renderComments(); say('');
    }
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
        if(isBlobLesson(target)){
          const latest=await request(blobCommentsPath(target));
          const createdAt=record.createdAt||Date.now();
          const bodyText=String(record.body||'').trim()||(assetId?'Video feedback':'');
          if(isTeacher&&record.replyTarget){
            const thread=(latest.student_threads||[]).find(t=>t.student_id===record.replyTarget.student_id);
            const existingReplies=thread?.teacher_replies||[];
            const nextReplies=existingReplies.some(r=>r.id===record.commentId)
              ?existingReplies
              :[...existingReplies,{id:record.commentId,target_comment_id:record.replyTarget.comment_id,body:bodyText,asset_id:assetId,created_at:createdAt}];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments/${encodeURIComponent(record.replyTarget.student_id)}/replies`,{
              method:'POST',
              body:JSON.stringify({
                class_id:target.class_id,
                expected_teacher_revision:thread?.teacher_revision||0,
                client_request_id:record.requestId||record.commentId,
                replies:nextReplies
              })
            });
          }else if(isTeacher){
            const existingComments=latest.teacher_comments||[];
            const nextComments=existingComments.some(c=>c.id===record.commentId)
              ?existingComments
              :[...existingComments,{id:record.commentId,timestamp:record.timestamp,body:bodyText,asset_id:assetId,created_at:createdAt}];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/teacher-comments`,{
              method:'POST',
              body:JSON.stringify({
                class_id:target.class_id,
                expected_revision:latest.teacher_revision||0,
                client_request_id:record.requestId||record.commentId,
                comments:nextComments
              })
            });
          }else{
            const ownThread=(latest.student_threads||[]).find(t=>t.student_id===userId);
            const existingComments=ownThread?.comments||[];
            const nextComments=existingComments.some(c=>c.id===record.commentId)
              ?existingComments
              :[...existingComments,{id:record.commentId,timestamp:record.timestamp,body:bodyText,asset_id:assetId,created_at:createdAt}];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments`,{
              method:'POST',
              body:JSON.stringify({
                class_id:target.class_id,
                expected_student_revision:ownThread?.student_revision||0,
                client_request_id:record.requestId||record.commentId,
                comments:nextComments
              })
            });
          }
        }else{
          await request(commentPath(target),{method:'POST',body:JSON.stringify({
            comment_id:record.commentId,timestamp:record.timestamp,body:record.body,asset_id:assetId
          })});
        }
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
        replyTarget=null;updateReplyBanner();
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
    const record={targetId:commentVideoId(target),commentId:entryDraft.commentId,requestId:crypto.randomUUID(),
      createdAt:Date.now(),body:entryDraft.body,replyTarget:isTeacher?replyTarget:null,
      timestamp:target.asset_id?entryDraft.timestamp:null,jobId:entryDraft.jobId||null,
      assetId:entryDraft.assetId||null,localId:entryDraft.localId||null,resume:entryDraft.resume};
    try{persistPending(target,record);}catch(error){say('Could not save the comment locally: '+error.message,true);return;}
    void postPending(target,record);
  };
  void choose(entry);
  return {player, destroy() {destroyed=true;clearMediaPlayer(player);window.removeEventListener('online',retryPending);window.removeEventListener('still-local-cache-cleared', onLocalCacheCleared); ++requestId; player.pause(); player.removeAttribute('src'); player.load(); player.removeEventListener('timeupdate', updateTimeline); player.removeEventListener('loadedmetadata', updateTimeline); player.removeEventListener('durationchange', updateTimeline); player.removeEventListener("play", updatePlayback); player.removeEventListener("pause", updatePlayback); root.replaceChildren();}};
}
