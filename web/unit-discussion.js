import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {renderVideoTextContent} from './teaching-description.js';

import {adjacentUnitEntry} from './unit-lesson-sidebar.js';
import {sortAndFilterThreadComments} from './lesson-comment-filter.js';
import {RELEASE_ID} from './release-id.js';

const defaultStorage = new CloudflareStorage();
const drafts = new Map();
const postingTasks = new Map();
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

function summarizeRichText(description, fallback = '') {
  if (typeof description === 'string' && description.trim()) return description.trim();
  if (Array.isArray(description)) {
    const parts = [];
    const walk = nodes => {
      for (const node of nodes || []) {
        if (typeof node?.text === 'string') parts.push(node.text);
        if (Array.isArray(node?.children)) walk(node.children);
      }
    };
    walk(description);
    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) return joined.length > 180 ? `${joined.slice(0, 177)}…` : joined;
  }
  return fallback;
}

export function mountUnitDiscussion(root, {entry, isTeacher, userId, storage = defaultStorage, entries = [], onNavigate}) {
  if (userId && storage.user?.id !== userId) storage.setUser({id: userId});
  let selected = entry, comments = [], requestId = 0, posting = false, initialized = false, commentDrafts = drafts;
  let blobState = null, replyTarget = null, focusedComment = null;
  let commentSort = entry?.is_assignment && isTeacher ? 'assignment_first' : 'chronological';
  const isBlobLesson = item => Boolean(item?.class_blobs && item?.class_id && item?.id);
  const blobCommentsPath = item => `/api/classes-data/lessons/${encodeURIComponent(item.id)}/comments?class_id=${encodeURIComponent(item.class_id)}${item?.is_assignment ? '&private=1' : ''}`;

  root.innerHTML = `<div class="unit-watch review-stage"><header class="stage-heading"><div><span class="eyebrow" data-eyebrow>LESSON · POSTED BY TEACHER</span><h1 data-title></h1></div><div class="unit-actions stage-actions" data-actions></div></header><div class="unit-stage-banner" data-stage-banner hidden><span data-stage-label></span><button type="button" class="quiet small" data-stage-reset>Back to prompt</button></div><section class="unit-lesson-description student-rich-description" data-description hidden><h2 data-description-heading>Lesson description</h2><div data-description-body></div></section><section class="unit-lesson-description unit-focused-text" data-focused-text hidden><h2 data-focused-text-heading>Comment</h2><div data-focused-text-body></div></section><div class="unit-player video-shell"><video playsinline preload="metadata" aria-label="Lesson video"></video><div class="unit-empty" hidden>Choose a lesson from the list.</div></div><div class="unit-timeline"><span data-current>00:00</span><input type="range" min="0" max="1" step="0.1" value="0" aria-label="Video timeline"><span data-duration>00:00</span></div><div class="unit-controls transport"><div class="playback-main"><button class="icon-button" type="button" data-back aria-label="Seek backward 0.1 seconds">‹</button><button class="play-button" type="button" data-play aria-label="Play video">▶</button><button class="icon-button" type="button" data-forward aria-label="Seek forward 0.1 seconds">›</button><span data-speed></span><button class="quiet small" type="button" data-fullscreen>Full screen</button><button class="primary small" type="button" data-feedback aria-controls="unit-comments-panel">Feedback</button></div></div><div class="unit-markers" data-markers></div></div><aside class="unit-comments feedback-panel" id="unit-comments-panel"><header><div><span class="eyebrow" data-thread-eyebrow>CLASS DISCUSSION</span><h2>Comments</h2></div><div class="unit-header-controls"><label class="unit-filter-label">Show<select data-filter aria-label="Comment filter"><option value="all">Everyone</option><option value="mine">My comments</option><option value="other_role">${isTeacher ? 'Student comments' : 'Teacher comments'}</option></select></label><label class="unit-filter-label">Sort<select data-sort aria-label="Comment sort"><option value="chronological">Chronological</option><option value="assignment_first">By student (first + video)</option><option value="by_student">By student (all)</option></select></label><button type="button" class="quiet small" data-refresh>Refresh</button></div></header><p class="unit-status" role="status" aria-live="polite"></p><div class="unit-comment-list" data-comments></div><form data-form><div class="unit-reply-banner" data-reply-banner hidden><span data-reply-label></span><button type="button" class="unit-text-button" data-cancel-reply>Cancel</button></div><label for="unit-comment-body">Add a timestamped comment</label><textarea id="unit-comment-body" rows="3" maxlength="2000" placeholder="Share what you noticed…"></textarea><div class="unit-compose-row"><button type="button" class="quiet small" data-capture>Capture ${time(0)}</button><span class="unit-captured" data-captured></span><button type="button" class="quiet small" data-save-draft>Save draft</button><button class="primary small" type="submit" data-submit>Publish</button></div><div class="unit-video-compose"><button type="button" class="quiet small" data-record-feedback>Record video</button><button type="button" class="quiet small" data-upload-feedback>Upload video</button><input type="file" accept="video/*" data-comment-file hidden><span class="unit-video-selected" data-video-selected></span><button type="button" class="quiet small" data-preview-feedback hidden>Preview</button><button type="button" class="quiet small" data-remove-feedback hidden>Remove</button></div></form><div class="unit-reply-overlay" data-reply-overlay hidden><header class="unit-reply-overlay-header"><strong data-overlay-title>Video reply</strong><button type="button" class="quiet small" data-close-overlay>Close</button></header><div class="unit-reply-overlay-body"><video playsinline controls preload="metadata" data-overlay-video></video></div></div></aside>`;

  // Keep async upload completion bound to this mount, even after navigation.
  const children = [...root.children];
  const $ = selector => children.map(node => node.matches(selector) ? node : node.querySelector(selector)).find(Boolean);
  let destroyed = false;
  const player = $('video'), status = $('.unit-status'), range = $('.unit-timeline input');
  const overlay = $('[data-reply-overlay]'), overlayVideo = $('[data-overlay-video]'), overlayTitle = $('[data-overlay-title]');

  const commentVideoId = item => item?.id ? `${item.is_assignment ? 'assignment' : 'lesson'}:${item.id}` : null;
  const commentPath = item => `/api/feedback/videos/${encodeURIComponent(commentVideoId(item))}/comments`;
  const activeStageAssetId = () => focusedComment ? (focusedComment.asset_id || null) : (selected?.asset_id || null);
  const hasStageVideo = () => Boolean(activeStageAssetId());
  const draftKey = item => String(userId || '') + ':' + commentVideoId(item);
  const draft = () => {
    if (!selected) return null;
    const key = draftKey(selected);
    if (!commentDrafts.has(key)) commentDrafts.set(key, {body: '', timestamp: 0, captured: false, resume: false, targetId: commentVideoId(selected), commentId: crypto.randomUUID()});
    return commentDrafts.get(key);
  };
  const pendingKey = item => 'clipresponse:pending-comment:' + draftKey(item);
  const readPending = item => {
    try {
      const record = JSON.parse(localStorage.getItem(pendingKey(item)) || 'null');
      if (RELEASE_ID && record && record.release_id !== RELEASE_ID) {
        localStorage.removeItem(pendingKey(item));
        return null;
      }
      return record;
    } catch { return null; }
  };
  const persistPending = (item, record) => localStorage.setItem(pendingKey(item), JSON.stringify({...record, ...(RELEASE_ID ? {release_id: RELEASE_ID} : {})}));
  const say = (text, error = false) => {status.textContent = text; status.classList.toggle('error', error);};

  function closeReplyOverlay() {
    if (!overlay) return;
    clearMediaPlayer(overlayVideo);
    overlayVideo.pause();
    overlayVideo.removeAttribute('src');
    overlayVideo.load();
    overlay.hidden = true;
  }

  function openReplyOverlay({assetId, title}) {
    if (!overlay || !assetId) return;
    overlayTitle.textContent = title || 'Video reply';
    overlay.hidden = false;
    clearMediaPlayer(overlayVideo);
    overlayVideo.pause();
    overlayVideo.removeAttribute('src');
    overlayVideo.load();
    void storage.bindPlayer(overlayVideo, assetId, {
      userInitiated: true,
      onError: error => say(error.message, true)
    });
  }

  $('[data-close-overlay]').onclick = () => closeReplyOverlay();

  const updateReplyBanner = () => {
    const banner = $('[data-reply-banner]');
    if (!banner) return;
    const effectiveTarget = replyTarget || (isTeacher && focusedComment && !focusedComment.is_teacher && !focusedComment.is_prompt
      ? {student_id: focusedComment.author_id, comment_id: focusedComment.id, author_name: focusedComment.author_name, auto: true}
      : null);
    banner.hidden = !effectiveTarget;
    if (effectiveTarget) {
      $('[data-reply-label]').textContent = effectiveTarget.auto
        ? `Responding on ${effectiveTarget.author_name}'s video`
        : `Replying to ${effectiveTarget.author_name}`;
    }
  };
  $('[data-cancel-reply]').onclick = () => {
    replyTarget = null;
    if (isTeacher && focusedComment && !focusedComment.is_teacher) {
      void focusCommentOnStage(null);
    }
    updateReplyBanner();
  };

  const onLocalCacheCleared = () => {
    if (destroyed || !selected || !root.isConnected) return;
    initialized = false;
    void choose(selected);
  };
  window.addEventListener('still-local-cache-cleared', onLocalCacheCleared);

  const seek = timestamp => {
    if (!selected || !hasStageVideo() || !Number.isFinite(timestamp)) return;
    player.currentTime = Math.max(0, Math.min(timestamp, Number.isFinite(player.duration) ? player.duration : timestamp));
    updateTimeline();
  };
  const updatePlayback = () => {
    const button = $('[data-play]');
    button.textContent = player.paused ? '▶' : '❚❚';
    button.setAttribute('aria-label', player.paused ? 'Play video' : 'Pause video');
  };

  function updateTimeline() {
    if (destroyed) return;
    const duration = Number.isFinite(player.duration) ? player.duration : Number(selected?.duration) || 0;
    $('[data-current]').textContent = time(player.currentTime);
    $('[data-duration]').textContent = time(duration);
    range.max = duration || 1; range.value = player.currentTime || 0;
    updatePlayback();
    $('[data-capture]').textContent = `Capture ${time(draft()?.captured ? draft().timestamp : player.currentTime)}`;
    $('[data-captured]').textContent = draft()?.captured ? 'Timestamp captured' : '';
    const attached = draft()?.file;
    const emptyDraft = !draft()?.body.trim() && !attached;
    $('[data-submit]').disabled = posting || emptyDraft;
    $('[data-save-draft]').disabled = posting || emptyDraft || !isBlobLesson(selected);
    $('[data-save-draft]').hidden = !isBlobLesson(selected);
    $('#unit-comment-body').readOnly = posting || !!(selected && readPending(selected));
    $('[data-video-selected]').textContent = attached ? attached.name || 'Recorded video' : '';
    $('[data-preview-feedback]').hidden = !attached;
    $('[data-remove-feedback]').hidden = !attached;
    for (const selector of ['[data-record-feedback]', '[data-upload-feedback]', '[data-preview-feedback]', '[data-remove-feedback]']) {
      $(selector).disabled = posting || !!(selected && readPending(selected));
    }
    for (const node of root.querySelectorAll('[data-timestamp]')) {
      node.classList.toggle('active', Math.abs(Number(node.dataset.timestamp) - player.currentTime) < 2);
    }
  }

  function buildPromptComment(item, state) {
    if (!item) return null;
    const hasDesc = Array.isArray(item.description) ? item.description.length > 0 : Boolean(String(item.description || '').trim());
    const hasVid = Boolean(item.asset_id);
    if (!hasDesc && !hasVid) return null;
    return {
      id: '__prompt__',
      is_prompt: true,
      is_teacher: true,
      author_id: state?.teacher_id || '__teacher__',
      author_name: state?.teacher_name || 'Teacher',
      body: summarizeRichText(item.description, hasVid ? (item.is_assignment ? 'Assignment video prompt' : 'Lesson video') : ''),
      description: item.description,
      asset_id: item.asset_id || null,
      status: item.publication_state === 'draft' ? 'draft' : 'published',
      timestamp: null,
      created_at: item.starts_at || item.created_at || 0,
      can_delete: false,
      teacher_replies: []
    };
  }

  function mergeBlobComments(state) {
    const merged = [];
    const promptComment = buildPromptComment(selected, state);
    if (promptComment) merged.push(promptComment);
    for (const c of state?.teacher_comments || []) {
      merged.push({
        ...c,
        status: c.status === 'draft' ? 'draft' : 'published',
        author_id: state.teacher_id,
        author_name: state.teacher_name || 'Teacher',
        is_teacher: true,
        can_delete: isTeacher,
        can_toggle_status: isTeacher,
        teacher_replies: []
      });
    }
    for (const thread of state?.student_threads || []) {
      const repliesByTarget = new Map();
      for (const r of thread.teacher_replies || []) {
        const list = repliesByTarget.get(r.target_comment_id) || [];
        list.push({...r, status: r.status === 'draft' ? 'draft' : 'published'});
        repliesByTarget.set(r.target_comment_id, list);
      }
      for (const c of thread.comments || []) {
        merged.push({
          ...c,
          status: c.status === 'draft' ? 'draft' : 'published',
          author_id: thread.student_id,
          author_name: thread.student_name || 'Student',
          is_teacher: false,
          can_delete: !isTeacher && thread.student_id === userId,
          can_toggle_status: !isTeacher && thread.student_id === userId,
          teacher_replies: (repliesByTarget.get(c.id) || []).sort((a, b) => (a.created_at || 0) - (b.created_at || 0))
        });
      }
    }
    return merged;
  }

  async function saveUpdatedTeacherComments(nextComments) {
    await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/teacher-comments`, {
      method: 'POST',
      body: JSON.stringify({
        class_id: selected.class_id,
        expected_revision: blobState.teacher_revision || 0,
        client_request_id: crypto.randomUUID(),
        comments: nextComments
      })
    });
  }

  async function saveUpdatedStudentComments(ownThread, nextComments) {
    await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/student-comments`, {
      method: 'POST',
      body: JSON.stringify({
        class_id: selected.class_id,
        expected_student_revision: ownThread?.student_revision || 0,
        client_request_id: crypto.randomUUID(),
        comments: nextComments
      })
    });
  }

  async function saveUpdatedTeacherReplies(studentId, thread, nextReplies) {
    await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/student-comments/${encodeURIComponent(studentId)}/replies`, {
      method: 'POST',
      body: JSON.stringify({
        class_id: selected.class_id,
        expected_teacher_revision: thread.teacher_revision || 0,
        client_request_id: crypto.randomUUID(),
        replies: nextReplies
      })
    });
  }

  async function deleteBlobComment(item) {
    if (!selected || !blobState) return;
    if (item.is_teacher && isTeacher) {
      await saveUpdatedTeacherComments((blobState.teacher_comments || []).filter(c => c.id !== item.id));
    } else if (!item.is_teacher && !isTeacher && item.author_id === userId) {
      const ownThread = (blobState.student_threads || []).find(t => t.student_id === userId);
      await saveUpdatedStudentComments(ownThread, (ownThread?.comments || []).filter(c => c.id !== item.id));
    }
  }

  async function toggleBlobCommentStatus(item) {
    if (!selected || !blobState) return;
    const nextStatus = item.status === 'draft' ? 'published' : 'draft';
    if (item.is_teacher && isTeacher) {
      const next = (blobState.teacher_comments || []).map(c => c.id === item.id ? {...c, status: nextStatus} : c);
      await saveUpdatedTeacherComments(next);
    } else if (!item.is_teacher && !isTeacher && item.author_id === userId) {
      const ownThread = (blobState.student_threads || []).find(t => t.student_id === userId);
      const next = (ownThread?.comments || []).map(c => c.id === item.id ? {...c, status: nextStatus} : c);
      await saveUpdatedStudentComments(ownThread, next);
    }
  }

  async function deleteBlobTeacherReply(studentId, replyId) {
    if (!selected || !blobState || !isTeacher) return;
    const thread = (blobState.student_threads || []).find(t => t.student_id === studentId);
    if (!thread) return;
    await saveUpdatedTeacherReplies(studentId, thread, (thread.teacher_replies || []).filter(r => r.id !== replyId));
  }

  async function toggleBlobTeacherReplyStatus(studentId, reply) {
    if (!selected || !blobState || !isTeacher) return;
    const thread = (blobState.student_threads || []).find(t => t.student_id === studentId);
    if (!thread) return;
    const nextStatus = reply.status === 'draft' ? 'published' : 'draft';
    const next = (thread.teacher_replies || []).map(r => r.id === reply.id ? {...r, status: nextStatus} : r);
    await saveUpdatedTeacherReplies(studentId, thread, next);
  }

  function renderStageMarkers() {
    const markers = $('[data-markers]');
    markers.replaceChildren();
    if (!hasStageVideo()) return;
    const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : (Number(selected?.duration) || 1);
    const items = [];
    if (focusedComment && !focusedComment.is_prompt) {
      for (const reply of focusedComment.teacher_replies || []) {
        if (reply.timestamp != null) items.push({timestamp: reply.timestamp, author_name: blobState?.teacher_name || 'Teacher', body: reply.body || 'Video reply'});
      }
      for (const child of comments) {
        if (child.parent_comment_id === focusedComment.id && child.timestamp != null) {
          items.push({timestamp: child.timestamp, author_name: child.author_name, body: child.body || 'Video comment'});
        }
      }
    } else {
      for (const item of comments) {
        if (!item.is_prompt && !item.parent_comment_id && item.timestamp != null) {
          items.push({timestamp: item.timestamp, author_name: item.author_name, body: item.body || 'Video comment'});
        }
      }
    }
    for (const item of items) {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'unit-marker';
      marker.textContent = '●';
      marker.title = `${time(item.timestamp)} · ${item.author_name}: ${item.body}`;
      marker.setAttribute('aria-label', marker.title);
      marker.dataset.timestamp = item.timestamp;
      marker.style.left = `${Math.min(100, (item.timestamp / duration) * 100)}%`;
      marker.onclick = () => seek(item.timestamp);
      markers.append(marker);
    }
  }

  async function focusCommentOnStage(item) {
    focusedComment = item && !item.is_prompt ? item : null;
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();

    const banner = $('[data-stage-banner]');
    const focusedTextSection = $('[data-focused-text]');
    const focusedTextHeading = $('[data-focused-text-heading]');
    const focusedTextBody = $('[data-focused-text-body]');
    const hasVideo = hasStageVideo();
    const videoNodes = ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($);

    $('[data-capture]').hidden = !hasVideo;
    $('[data-captured]').hidden = !hasVideo;
    $('[data-form] label').textContent = hasVideo ? 'Add a timestamped comment' : 'Add a comment';

    if (focusedComment) {
      banner.hidden = false;
      $('[data-stage-label]').textContent = focusedComment.asset_id
        ? `Viewing video comment by ${focusedComment.author_name}`
        : `Viewing text comment by ${focusedComment.author_name}`;
      $('[data-description]').hidden = true;
      for (const node of videoNodes) node.hidden = !hasVideo;
      player.hidden = !hasVideo;
      $('.unit-empty').hidden = true;
      if (hasVideo) {
        focusedTextSection.hidden = !String(focusedComment.body || '').trim();
        focusedTextHeading.textContent = `${focusedComment.author_name}'s note`;
        focusedTextBody.textContent = focusedComment.body || '';
        const targetCommentId = focusedComment.id;
        void storage.bindPlayer(player, focusedComment.asset_id, {
          userInitiated: true,
          onError: error => say(error.message, true)
        }).then(() => {
          if (focusedComment?.id === targetCommentId) player.playbackRate = playbackSpeed;
        });
      } else {
        focusedTextSection.hidden = false;
        focusedTextHeading.textContent = `Comment by ${focusedComment.author_name}`;
        focusedTextBody.textContent = focusedComment.body || '';
      }
    } else {
      banner.hidden = true;
      focusedTextSection.hidden = true;
      renderVideoTextContent($('.unit-watch'), {
        videoNodes,
        hasVideo: !!selected?.asset_id,
        textSection: $('[data-description]'),
        textBody: $('[data-description-body]'),
        nodes: selected?.description,
        storage,
        notify: say
      });
      player.hidden = !selected?.asset_id;
      $('.unit-empty').hidden = !!selected?.asset_id || !$('[data-description]').hidden;
      if (selected?.asset_id) {
        const requestedId = selected.id;
        void storage.bindPlayer(player, selected.asset_id, {
          automatic: true,
          onError: error => say(error.message, true)
        }).then(() => {
          if (selected?.id === requestedId && !focusedComment) player.playbackRate = playbackSpeed;
        });
      }
    }

    updateReplyBanner();
    renderStageMarkers();
    renderComments();
    updateTimeline();
  }

  $('[data-stage-reset]').onclick = () => {void focusCommentOnStage(null);};

  function renderComments() {
    const list = $('[data-comments]');
    list.replaceChildren();
    const {items: visible, hiddenByStudent} = sortAndFilterThreadComments(comments, {
      filter: commentFilter,
      sortMode: commentSort,
      isTeacher,
      userId
    });
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'unit-comment-empty';
      empty.textContent = comments.length ? 'No comments match this filter.' : 'Start the discussion with a text or video comment.';
      list.append(empty);
    }

    const renderedStudentHiddenNote = new Set();
    for (const item of visible) {
      const article = document.createElement('article');
      const isSelected = (item.is_prompt && !focusedComment) || (focusedComment && focusedComment.id === item.id);
      article.className = `unit-comment${isSelected ? ' selected' : ''}${item.status === 'draft' ? ' is-draft' : ''}${item.is_prompt ? ' is-prompt' : ''}`;
      if (item.timestamp != null && !focusedComment && selected?.asset_id) article.dataset.timestamp = item.timestamp;

      const heading = document.createElement('header');
      const author = document.createElement('strong');
      author.textContent = item.author_name;
      heading.append(author);
      if (item.is_prompt) {
        const badge = document.createElement('span');
        badge.className = 'unit-teacher-badge';
        badge.textContent = selected?.is_assignment ? 'Assignment' : 'Prompt';
        heading.append(badge);
      } else if (item.is_teacher) {
        const badge = document.createElement('span');
        badge.className = 'unit-teacher-badge';
        badge.textContent = 'Teacher';
        heading.append(badge);
      }
      if (item.status === 'draft') {
        const draftBadge = document.createElement('span');
        draftBadge.className = 'unit-draft-badge';
        draftBadge.textContent = 'Draft';
        heading.append(draftBadge);
      }
      if (item.timestamp != null && hasStageVideo()) {
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'unit-comment-time';
        jump.textContent = time(item.timestamp);
        jump.setAttribute('aria-label', `Jump to ${time(item.timestamp)}`);
        jump.onclick = event => {event.stopPropagation(); seek(item.timestamp);};
        heading.append(jump);
      }

      const body = document.createElement('p');
      body.textContent = item.body;

      const footer = document.createElement('footer');
      if (item.created_at) {
        const date = document.createElement('time');
        date.dateTime = new Date(item.created_at).toISOString();
        date.textContent = new Date(item.created_at).toLocaleString();
        footer.append(date);
      } else {
        footer.append(document.createElement('span'));
      }

      const actionsWrap = document.createElement('span');
      actionsWrap.className = 'unit-comment-actions';

      if (isBlobLesson(selected) && !item.is_prompt) {
        if (!isTeacher || !item.is_teacher) {
          const replyBtn = document.createElement('button');
          replyBtn.type = 'button';
          replyBtn.className = 'unit-text-button';
          replyBtn.textContent = 'Reply';
          replyBtn.onclick = event => {
            event.stopPropagation();
            if (isTeacher && !item.is_teacher) {
              replyTarget = {student_id: item.author_id, comment_id: item.id, author_name: item.author_name};
              if (item.asset_id) void focusCommentOnStage(item);
              updateReplyBanner();
            } else {
              replyTarget = null;
              updateReplyBanner();
              const entryDraft = draft();
              if (entryDraft && item.timestamp != null && hasStageVideo()) {
                entryDraft.timestamp = item.timestamp;
                entryDraft.captured = true;
                seek(item.timestamp);
                player.pause();
                updateTimeline();
              }
            }
            $('#unit-comment-body').focus();
          };
          actionsWrap.append(replyBtn);
        }
      }

      if (item.can_toggle_status && isBlobLesson(selected)) {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'unit-text-button';
        toggleBtn.textContent = item.status === 'draft' ? 'Publish' : 'Turn to draft';
        toggleBtn.onclick = async event => {
          event.stopPropagation();
          try {
            await toggleBlobCommentStatus(item);
            await loadComments();
          } catch (error) { say(error.message, true); }
        };
        actionsWrap.append(toggleBtn);
      }

      if (item.can_delete) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'unit-text-button';
        remove.textContent = 'Delete';
        remove.onclick = async event => {
          event.stopPropagation();
          try {
            if (isBlobLesson(selected)) await deleteBlobComment(item);
            else await request(`${commentPath(selected)}/${encodeURIComponent(item.id)}`, {method: 'DELETE'});
            if (focusedComment?.id === item.id) await focusCommentOnStage(null);
            await loadComments();
          } catch (error) { say(error.message, true); }
        };
        actionsWrap.append(remove);
      }
      footer.append(actionsWrap);

      article.append(heading);
      if (item.asset_id) {
        const openStageBtn = document.createElement('button');
        openStageBtn.type = 'button';
        openStageBtn.className = 'quiet small unit-play-feedback';
        openStageBtn.textContent = item.is_prompt ? 'View prompt video' : 'Open video in player';
        openStageBtn.onclick = event => {
          event.stopPropagation();
          void focusCommentOnStage(item.is_prompt ? null : item);
        };
        article.append(openStageBtn);
      }
      if (String(item.body || '').trim()) article.append(body);
      article.append(footer);

      // Clicking any comment card brings its text or video into the middle panel.
      article.tabIndex = 0;
      article.setAttribute('role', 'button');
      article.onclick = () => {
        void focusCommentOnStage(item.is_prompt ? null : item);
      };
      article.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          void focusCommentOnStage(item.is_prompt ? null : item);
        }
      };

      if (Array.isArray(item.teacher_replies) && item.teacher_replies.length) {
        const repliesBox = document.createElement('div');
        repliesBox.className = 'unit-teacher-replies';
        for (const reply of item.teacher_replies) {
          const replyEl = document.createElement('article');
          replyEl.className = `unit-comment unit-teacher-reply${reply.status === 'draft' ? ' is-draft' : ''}`;
          if (reply.timestamp != null && focusedComment?.id === item.id) replyEl.dataset.timestamp = reply.timestamp;

          const rHead = document.createElement('header');
          const rAuthor = document.createElement('strong');
          rAuthor.textContent = blobState?.teacher_name || 'Teacher';
          const rBadge = document.createElement('span');
          rBadge.className = 'unit-teacher-badge';
          rBadge.textContent = 'Teacher reply';
          rHead.append(rAuthor, rBadge);
          if (reply.status === 'draft') {
            const dBadge = document.createElement('span');
            dBadge.className = 'unit-draft-badge';
            dBadge.textContent = 'Draft';
            rHead.append(dBadge);
          }
          if (reply.timestamp != null) {
            const rJump = document.createElement('button');
            rJump.type = 'button';
            rJump.className = 'unit-comment-time';
            rJump.textContent = time(reply.timestamp);
            rJump.onclick = event => {
              event.stopPropagation();
              if (item.asset_id && focusedComment?.id !== item.id) {
                void focusCommentOnStage(item).then(() => seek(reply.timestamp));
              } else {
                seek(reply.timestamp);
              }
            };
            rHead.append(rJump);
          }
          replyEl.append(rHead);
          if (reply.asset_id) {
            const play = document.createElement('button');
            play.type = 'button';
            play.className = 'quiet small unit-play-feedback';
            play.textContent = 'Play video reply';
            play.onclick = event => {
              event.stopPropagation();
              openReplyOverlay({
                assetId: reply.asset_id,
                title: `Video reply from ${blobState?.teacher_name || 'Teacher'}${reply.timestamp != null ? ` · ${time(reply.timestamp)}` : ''}`
              });
            };
            replyEl.append(play);
          }
          if (String(reply.body || '').trim()) {
            const rBody = document.createElement('p');
            rBody.textContent = reply.body;
            replyEl.append(rBody);
          }
          const rFoot = document.createElement('footer');
          const rDate = document.createElement('time');
          rDate.dateTime = new Date(reply.created_at).toISOString();
          rDate.textContent = new Date(reply.created_at).toLocaleString();
          rFoot.append(rDate);
          if (isTeacher) {
            const rActions = document.createElement('span');
            rActions.className = 'unit-comment-actions';
            const toggleReply = document.createElement('button');
            toggleReply.type = 'button';
            toggleReply.className = 'unit-text-button';
            toggleReply.textContent = reply.status === 'draft' ? 'Publish' : 'Turn to draft';
            toggleReply.onclick = async event => {
              event.stopPropagation();
              try { await toggleBlobTeacherReplyStatus(item.author_id, reply); await loadComments(); }
              catch (error) { say(error.message, true); }
            };
            const delReply = document.createElement('button');
            delReply.type = 'button';
            delReply.className = 'unit-text-button';
            delReply.textContent = 'Delete';
            delReply.onclick = async event => {
              event.stopPropagation();
              try { await deleteBlobTeacherReply(item.author_id, reply.id); await loadComments(); }
              catch (error) { say(error.message, true); }
            };
            rActions.append(toggleReply, delReply);
            rFoot.append(rActions);
          }
          replyEl.append(rFoot);
          repliesBox.append(replyEl);
        }
        article.append(repliesBox);
      }

      list.append(article);

      if (!item.is_teacher && !item.is_prompt && hiddenByStudent.has(item.author_id) && !renderedStudentHiddenNote.has(item.author_id)) {
        const remainingForStudent = visible.filter(v => v.author_id === item.author_id);
        if (remainingForStudent[remainingForStudent.length - 1]?.id === item.id) {
          renderedStudentHiddenNote.add(item.author_id);
          const count = hiddenByStudent.get(item.author_id);
          const moreBtn = document.createElement('button');
          moreBtn.type = 'button';
          moreBtn.className = 'unit-text-button unit-more-student-comments';
          moreBtn.textContent = `+${count} more response${count === 1 ? '' : 's'} from ${item.author_name} (show all)`;
          moreBtn.onclick = () => {
            commentSort = 'by_student';
            $('[data-sort]').value = commentSort;
            renderComments();
          };
          list.append(moreBtn);
        }
      }
    }

    renderStageMarkers();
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
        if (focusedComment) {
          focusedComment = comments.find(c => c.id === focusedComment.id) || null;
        }
        const all = $('[data-filter]').querySelector('option[value="all"]');
        all.textContent = result.comments_private && !isTeacher ? 'My and teacher comments' : 'Everyone';
        renderComments();
        say('');
        return;
      }
      const result = await request(commentPath(selected));
      if (destroyed || sequence !== requestId || selected?.id !== selectedId) return;
      const promptComment = buildPromptComment(selected, null);
      comments = promptComment ? [promptComment, ...result.comments] : result.comments;
      const all = $('[data-filter]').querySelector('option[value="all"]');
      all.textContent = result.comments_private && !isTeacher ? 'My and teacher comments' : 'Everyone';
      renderComments();
      say('');
    } catch (error) {
      if (sequence === requestId) say(error.message, true);
    }
  }

  async function choose(next) {
    if (initialized && selected?.id === next?.id) return;
    initialized = true;
    ++requestId;
    closeReplyOverlay();
    focusedComment = null;
    replyTarget = null;
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();
    selected = next;
    comments = [];
    commentSort = next?.is_assignment && isTeacher ? 'assignment_first' : 'chronological';
    $('[data-sort]').value = commentSort;
    $('[data-eyebrow]').textContent = `${next?.is_assignment ? 'ASSIGNMENT' : 'LESSON'} · POSTED BY TEACHER${next?.publication_state === 'draft' ? ' · DRAFT' : ''}`;
    $('[data-thread-eyebrow]').textContent = next?.is_assignment ? 'ASSIGNMENT THREAD (PRIVATE)' : 'CLASS DISCUSSION';
    $('[data-description-heading]').textContent = next?.is_assignment ? 'Assignment prompt' : 'Lesson description';
    $('[data-title]').textContent = next?.title || (next?.is_assignment ? 'Choose an assignment' : 'Choose a lesson');

    const hasVideo = !!next?.asset_id, canComment = !!commentVideoId(next);
    $('[data-stage-banner]').hidden = true;
    $('[data-focused-text]').hidden = true;
    $('[data-capture]').hidden = !hasVideo;
    $('[data-captured]').hidden = !hasVideo;
    $('[data-form] label').textContent = hasVideo ? 'Add a timestamped comment' : 'Add a comment';

    renderVideoTextContent($('.unit-watch'), {
      videoNodes: ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($),
      hasVideo, textSection: $('[data-description]'), textBody: $('[data-description-body]'),
      nodes: next?.description, storage, notify: say
    });
    $('.unit-comments').hidden = !canComment;
    root.classList.toggle('no-comments', !canComment);
    $('[data-feedback]').hidden = !canComment;
    player.hidden = !hasVideo;
    $('.unit-empty').hidden = hasVideo;
    $('[data-form]').hidden = !canComment;

    const pending = next && readPending(next);
    if (pending) {
      commentDrafts.set(draftKey(next), {...pending, captured: true, file: pending.jobId ? {name: 'Video comment'} : null});
    }
    const entryDraft = draft();
    $('#unit-comment-body').value = entryDraft?.body || '';

    const actions = $('[data-actions]');
    actions.replaceChildren();
    if (next) {
      const unitKindLabel = next.is_assignment ? 'assignment' : 'lesson';
      for (const [direction, label] of [[-1, `Previous ${unitKindLabel}`], [1, `Next ${unitKindLabel}`]]) {
        const neighbor = adjacentUnitEntry(entries, next.id, direction);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'quiet small';
        button.textContent = label;
        button.disabled = !neighbor;
        button.onclick = () => neighbor && onNavigate?.(neighbor);
        actions.append(button);
      }
    }

    if (next?.asset_id) {
      storage.records.set(next.asset_id, {
        id: next.asset_id, created_at: next.created_at,
        archive_expires_at: next.archive_expires_at || null
      });
      const requestedId = next.id;
      const olderButton = document.createElement('button');
      olderButton.type = 'button';
      olderButton.className = 'quiet small';
      olderButton.textContent = 'Download older video';
      olderButton.hidden = true;
      actions.append(olderButton);
      olderButton.addEventListener('click', async () => {
        olderButton.disabled = true;
        try {
          await storage.bindPlayer(player, next.asset_id, {userInitiated: true, onError: error => say(error.message, true)});
          if (selected?.id === requestedId) olderButton.hidden = true;
        } catch (error) { say(error.message, true); }
        finally { olderButton.disabled = false; }
      });
      void storage.bindPlayer(player, next.asset_id, {
        automatic: true,
        onDeferred: () => { if (selected?.id === requestedId && !storage.getNoAutoDownload()) olderButton.hidden = false; },
        onError: error => say(error.message, true)
      }).then(() => { if (selected?.id === requestedId && !focusedComment) player.playbackRate = playbackSpeed; });
    }

    updateReplyBanner();
    renderComments();
    updateTimeline();
    if (canComment) {
      void loadComments();
      if (pending) void postPending(next, pending);
    }
  }

  player.addEventListener('timeupdate', updateTimeline);
  player.addEventListener('loadedmetadata', () => { renderStageMarkers(); updateTimeline(); });
  player.addEventListener('durationchange', () => { renderStageMarkers(); updateTimeline(); });
  player.addEventListener('play', updatePlayback);
  player.addEventListener('pause', updatePlayback);

  $('[data-play]').onclick = () => {
    if (!selected) return;
    if (player.paused) {
      const pending = requestMediaPlayerPlay(player);
      if (pending) { void pending.catch(error => say(error.message, true)); return; }
      void player.play().catch(error => say(error.message, true));
    } else player.pause();
  };
  $('[data-back]').onclick = () => seek((player.currentTime || 0) - 0.1);
  $('[data-forward]').onclick = () => seek((player.currentTime || 0) + 0.1);
  $('[data-feedback]').onclick = () => {
    const panel = $('.unit-comments');
    panel.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    $('#unit-comment-body').focus({preventScroll: true});
  };
  player.ondblclick = () => $('[data-fullscreen]').click();
  range.oninput = () => seek(Number(range.value));
  attachPlaybackSpeedControls(player, {
    container: $('[data-speed]'),
    initialRate: playbackSpeed,
    onChange: rate => { playbackSpeed = rate; },
    fullscreenButton: $('[data-fullscreen]'),
    fullscreenTarget: $('.unit-player'),
    onFullscreenError: error => say(error.message, true)
  });

  $('[data-refresh]').onclick = () => {
    void loadComments();
    const pending = selected && readPending(selected);
    if (pending) void postPending(selected, pending);
  };
  $('[data-filter]').value = commentFilter;
  $('[data-filter]').onchange = event => { commentFilter = event.target.value; renderComments(); };
  $('[data-sort]').value = commentSort;
  $('[data-sort]').onchange = event => { commentSort = event.target.value; renderComments(); };

  $('[data-capture]').onclick = () => {
    const entryDraft = draft();
    if (!entryDraft) return;
    if (!entryDraft.captured) entryDraft.resume = !player.paused;
    entryDraft.timestamp = hasStageVideo()
      ? Math.min(player.currentTime || 0, (Number.isFinite(player.duration) ? player.duration : Number(selected?.duration)) || player.currentTime || 0)
      : null;
    entryDraft.captured = true;
    player.pause();
    updateTimeline();
  };

  function captureForVideo() { if (selected && !draft()?.captured) $('[data-capture]').click(); }

  async function saveCommentFile(file, id) {
    const entryDraft = commentDrafts.get(id);
    if (!entryDraft) throw new Error('The comment draft is no longer available.');
    const saved = await storage.saveVideo(file, {
      kind: 'unit_comment',
      feedback_video_id: entryDraft.targetId,
      filename: file.name || 'video-feedback.webm'
    });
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
    void recordStudentSubmission({title: 'Record video comment', onSubmit: file => saveCommentFile(file, id)})
      .catch(error => say(error.message, true));
  };
  $('[data-upload-feedback]').onclick = () => { if (selected && !posting) { captureForVideo(); $('[data-comment-file]').click(); } };
  $('[data-comment-file]').onchange = event => {
    const file = event.target.files?.[0], id = selected && draftKey(selected);
    event.target.value = '';
    if (!id || !file || posting) return;
    if (!file.type.startsWith('video/')) { say('Choose a video file.', true); return; }
    openVideoPopup({file, title: 'Preview video comment', onUse: () => saveCommentFile(file, id), isUploader: true});
  };
  $('[data-preview-feedback]').onclick = () => {
    const localId = draft()?.localId;
    if (localId) openVideoPopup({assetId: localId, storage, title: 'Preview video comment', isUploader: true});
  };
  $('[data-remove-feedback]').onclick = () => {
    const entryDraft = draft();
    if (entryDraft && !posting) {
      entryDraft.file = null; entryDraft.assetId = null; entryDraft.jobId = null; entryDraft.localId = null;
      updateTimeline();
    }
  };
  $('#unit-comment-body').onfocus = () => { const entryDraft = draft(); if (entryDraft && !entryDraft.captured) $('[data-capture]').click(); };
  $('#unit-comment-body').oninput = event => { const entryDraft = draft(); if (entryDraft) { entryDraft.body = event.target.value; updateTimeline(); } };
  $('#unit-comment-body').onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!$('[data-submit]').disabled) $('[data-form]').requestSubmit();
    }
  };

  async function postPending(target, record) {
    if (!target || !record || posting) return;
    const key = draftKey(target), session = storage.mediaSession;
    posting = true; updateTimeline();
    say(record.jobId ? 'Synchronizing video comment… You may continue to another item.' : (record.status === 'draft' ? 'Saving draft…' : 'Posting comment…'));
    let task = postingTasks.get(key);
    if (!task) {
      task = (async () => {
        let assetId = record.assetId || null;
        if (record.jobId && !assetId) {
          const synced = await session.awaitSynced(record.jobId);
          assetId = synced.asset_id || synced.asset?.id || synced.receipt?.asset_id;
          if (!assetId) throw new Error('The saved video has no server asset.');
        }
        if (storage.user?.id !== userId) throw new Error('The active account changed.');
        if (isBlobLesson(target)) {
          const latest = await request(blobCommentsPath(target));
          const createdAt = record.createdAt || Date.now();
          const bodyText = String(record.body || '').trim() || (assetId ? 'Video comment' : '');
          const statusValue = record.status === 'draft' ? 'draft' : 'published';
          if (isTeacher && record.replyTarget) {
            const thread = (latest.student_threads || []).find(t => t.student_id === record.replyTarget.student_id);
            const existingReplies = thread?.teacher_replies || [];
            const nextReplies = existingReplies.some(r => r.id === record.commentId)
              ? existingReplies
              : [...existingReplies, {
                  id: record.commentId,
                  target_comment_id: record.replyTarget.comment_id,
                  timestamp: record.timestamp ?? null,
                  body: bodyText,
                  asset_id: assetId,
                  status: statusValue,
                  created_at: createdAt
                }];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments/${encodeURIComponent(record.replyTarget.student_id)}/replies`, {
              method: 'POST',
              body: JSON.stringify({
                class_id: target.class_id,
                expected_teacher_revision: thread?.teacher_revision || 0,
                client_request_id: record.requestId || record.commentId,
                replies: nextReplies
              })
            });
          } else if (isTeacher) {
            const existingComments = latest.teacher_comments || [];
            const nextComments = existingComments.some(c => c.id === record.commentId)
              ? existingComments
              : [...existingComments, {
                  id: record.commentId,
                  timestamp: record.timestamp,
                  parent_comment_id: record.parentCommentId || null,
                  body: bodyText,
                  asset_id: assetId,
                  status: statusValue,
                  created_at: createdAt
                }];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/teacher-comments`, {
              method: 'POST',
              body: JSON.stringify({
                class_id: target.class_id,
                expected_revision: latest.teacher_revision || 0,
                client_request_id: record.requestId || record.commentId,
                comments: nextComments,
                ...(target.is_assignment ? {comments_private: true} : {})
              })
            });
          } else {
            const ownThread = (latest.student_threads || []).find(t => t.student_id === userId);
            const existingComments = ownThread?.comments || [];
            const nextComments = existingComments.some(c => c.id === record.commentId)
              ? existingComments
              : [...existingComments, {
                  id: record.commentId,
                  timestamp: record.timestamp,
                  parent_comment_id: record.parentCommentId || null,
                  body: bodyText,
                  asset_id: assetId,
                  status: statusValue,
                  created_at: createdAt
                }];
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments`, {
              method: 'POST',
              body: JSON.stringify({
                class_id: target.class_id,
                expected_student_revision: ownThread?.student_revision || 0,
                client_request_id: record.requestId || record.commentId,
                comments: nextComments
              })
            });
          }
        } else {
          await request(commentPath(target), {
            method: 'POST',
            body: JSON.stringify({
              comment_id: record.commentId,
              timestamp: record.timestamp,
              body: record.body,
              asset_id: assetId
            })
          });
        }
        if (readPending(target)?.commentId === record.commentId) localStorage.removeItem(pendingKey(target));
        drafts.delete(key);
      })();
      postingTasks.set(key, task);
      void task.finally(() => { if (postingTasks.get(key) === task) postingTasks.delete(key); }).catch(() => {});
    }
    try {
      await task;
      if (!destroyed && selected?.id === target.id) {
        $('#unit-comment-body').value = '';
        replyTarget = null;
        updateReplyBanner();
        await loadComments();
        if (record.resume && hasStageVideo()) await player.play().catch(() => {});
        say(record.status === 'draft' ? 'Draft saved.' : 'Comment published.');
      }
    } catch (error) {
      if (!destroyed) say('Comment saved locally. Refresh to retry: ' + error.message, true);
    } finally {
      posting = false;
      updateTimeline();
    }
  }

  function submitComposer(statusValue = 'published') {
    const target = selected, entryDraft = draft();
    if (!target || !commentVideoId(target) || posting) return;
    const existing = readPending(target);
    if (existing) { void postPending(target, existing); return; }
    if (!entryDraft?.body.trim() && !entryDraft?.file) return;
    if (!entryDraft.captured) $('[data-capture]').click();

    const autoReplyTarget = isTeacher && !replyTarget && focusedComment && !focusedComment.is_teacher && !focusedComment.is_prompt
      ? {student_id: focusedComment.author_id, comment_id: focusedComment.id, author_name: focusedComment.author_name}
      : null;
    const effectiveReplyTarget = isTeacher ? (replyTarget || autoReplyTarget) : null;
    const parentCommentId = !effectiveReplyTarget && focusedComment && !focusedComment.is_prompt && focusedComment.asset_id
      ? focusedComment.id
      : null;

    const record = {
      targetId: commentVideoId(target),
      commentId: entryDraft.commentId,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      body: entryDraft.body,
      status: statusValue,
      replyTarget: effectiveReplyTarget,
      parentCommentId,
      timestamp: hasStageVideo() ? entryDraft.timestamp : null,
      jobId: entryDraft.jobId || null,
      assetId: entryDraft.assetId || null,
      localId: entryDraft.localId || null,
      resume: entryDraft.resume
    };
    try { persistPending(target, record); }
    catch (error) { say('Could not save the comment locally: ' + error.message, true); return; }
    void postPending(target, record);
  }

  const retryPending = () => { const pending = selected && readPending(selected); if (pending) void postPending(selected, pending); };
  window.addEventListener('online', retryPending);
  $('[data-form]').onsubmit = event => { event.preventDefault(); submitComposer('published'); };
  $('[data-save-draft]').onclick = () => submitComposer('draft');

  void choose(entry);
  return {
    player,
    destroy() {
      destroyed = true;
      closeReplyOverlay();
      clearMediaPlayer(player);
      window.removeEventListener('online', retryPending);
      window.removeEventListener('still-local-cache-cleared', onLocalCacheCleared);
      ++requestId;
      player.pause();
      player.removeAttribute('src');
      player.load();
      player.removeEventListener('timeupdate', updateTimeline);
      player.removeEventListener('play', updatePlayback);
      player.removeEventListener('pause', updatePlayback);
      root.replaceChildren();
    }
  };
}
