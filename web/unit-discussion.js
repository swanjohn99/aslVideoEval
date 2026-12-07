import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {renderVideoTextContent} from './teaching-description.js';

import {adjacentUnitEntry} from './unit-lesson-sidebar.js';
import {sortAndFilterThreadComments} from './lesson-comment-filter.js';
import {nextUnansweredQuestion, clampQuizSeek, extractVideoQuestionCheckpoints} from './quiz-core.js';
import {RELEASE_ID} from './release-id.js';
import {saveComposerDraft, loadComposerDraft, clearComposerDraft, hasUnsavedComposerDraft, isPromptEditorDirty} from './studio-draft-state.js';
import {summarizeAssignmentNotice} from '../shared/classes-data/instructional-content.js';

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

function richTextToPlain(description) {
  if (typeof description === 'string') return description;
  if (!Array.isArray(description)) return '';
  return description
    .map(node => {
      if (typeof node?.text === 'string') return node.text;
      if (Array.isArray(node?.children)) return node.children.map(c => c?.text || '').join('');
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function plainToRichText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  return trimmed.split(/\n{2,}/).map(para => ({type: 'paragraph', children: [{text: para.trim()}]}));
}

export function mountUnitDiscussion(root, {entry, isTeacher, userId, storage = defaultStorage, entries = [], onNavigate, onItemUpdated, onSavePrompt = null, onSaveLibraryComments = null, initialEditPrompt = false, fromClasses = false, backHref = null, backLabel = 'Back to Classes'}) {
  if (userId && storage.user?.id !== userId) storage.setUser({id: userId});
  let selected = entry, comments = [], requestId = 0, posting = false, initialized = false, commentDrafts = drafts;
  let blobState = null, replyTarget = null, focusedComment = null;
  let promptEditOpen = false, promptEditAssetId = null, promptEditSaving = false, autoEditPrompt = Boolean(initialEditPrompt);
  let promptEditBaseline = null, evaluationSnapshot = null;
  let activeCheckpoint = null, checkpointSubmitting = false;
  let videoWarningDismissed = false;
  let commentSort = entry?.is_assignment && isTeacher ? 'assignment_first' : 'chronological';
  const effectiveBackHref = backHref || (fromClasses ? '/classes2' : null);
  const isLibraryEntry = item => Boolean(item?.is_library_entry && item?.id);
  const isBlobLesson = item => Boolean((item?.class_blobs && item?.class_id && item?.id) || isLibraryEntry(item));
  const canSavePrompt = item => isLibraryEntry(item) ? Boolean(onSavePrompt) : Boolean(item?.class_blobs && item?.class_id && storage.teacherClassStore?.saveItemContent);
  const blobCommentsPath = item => `/api/classes-data/lessons/${encodeURIComponent(item.id)}/comments?class_id=${encodeURIComponent(item.class_id)}${item?.is_assignment ? '&private=1' : ''}`;

  root.innerHTML = `<div class="unit-watch review-stage"><header class="stage-heading"><div><span class="eyebrow" data-eyebrow>LESSON · POSTED BY TEACHER</span><h1 data-title></h1></div><div class="unit-actions stage-actions" data-actions></div></header><div class="unit-edit-mode-banner" data-edit-mode-banner hidden><span data-edit-mode-label>Editing mode</span><div class="unit-edit-mode-banner-actions"><button type="button" class="primary small" data-exit-edit-mode>Return to evaluation</button><button type="button" class="quiet small" data-back-to-classes hidden>Back to Classes</button></div></div><div class="unit-stage-banner" data-stage-banner hidden><span data-stage-label></span><button type="button" class="quiet small" data-stage-reset>Back to prompt</button></div><form class="unit-prompt-editor" data-prompt-editor hidden><h2>Edit prompt</h2><label>Title<input type="text" data-edit-title maxlength="200" required></label><label>Instructions / text<textarea rows="5" data-edit-body placeholder="Write instructions or lesson text…"></textarea></label><div class="unit-prompt-video-row"><button type="button" class="quiet small" data-edit-record-video>Record video</button><button type="button" class="quiet small" data-edit-upload-video>Upload video</button><input type="file" accept="video/*" data-edit-video-file hidden><span data-edit-video-label></span><button type="button" class="quiet small" data-edit-remove-video hidden>Remove video</button></div><div class="unit-prompt-editor-actions"><button type="button" class="quiet small" data-edit-cancel>Cancel</button><button type="submit" class="primary small" data-edit-save>Save changes</button></div></form><div class="unit-assignment-notice" data-assignment-notice role="note" hidden></div><section class="unit-lesson-description student-rich-description" data-description hidden><h2 data-description-heading>Lesson description</h2><div data-description-body></div></section><section class="unit-lesson-description unit-focused-text" data-focused-text hidden><h2 data-focused-text-heading>Comment</h2><div data-focused-text-body></div></section><div class="unit-player video-shell"><video playsinline preload="metadata" aria-label="Lesson video"></video><div class="unit-video-warning" data-video-warning role="alert" hidden><div class="unit-video-warning-card"><span class="eyebrow">ASSIGNMENT RESTRICTIONS</span><ul class="unit-video-warning-list" data-video-warning-list></ul><button type="button" class="primary" data-video-warning-play>▶ Play video</button></div></div><div class="unit-empty" hidden>Choose a lesson from the list.</div></div><section class="unit-quiz-checkpoint" data-quiz-checkpoint hidden><header><span class="unit-teacher-badge">Quiz checkpoint</span><strong data-checkpoint-time></strong></header><p data-checkpoint-prompt></p><div class="unit-checkpoint-choices" data-checkpoint-choices></div><textarea rows="2" data-checkpoint-text placeholder="Type your answer…" hidden></textarea><div class="unit-checkpoint-actions"><button type="button" class="primary small" data-checkpoint-submit>Submit answer</button></div></section><div class="unit-timeline"><span data-current>00:00</span><input type="range" min="0" max="1" step="0.1" value="0" aria-label="Video timeline"><span data-duration>00:00</span></div><div class="unit-controls transport"><div class="playback-main"><button class="icon-button" type="button" data-back aria-label="Seek backward 0.1 seconds">‹</button><button class="play-button" type="button" data-play aria-label="Play video">▶</button><button class="icon-button" type="button" data-forward aria-label="Seek forward 0.1 seconds">›</button><span data-speed></span><button class="quiet small" type="button" data-fullscreen>Full screen</button><button class="primary small" type="button" data-feedback aria-controls="unit-comments-panel">Feedback</button></div></div><div class="unit-markers" data-markers></div></div><aside class="unit-comments feedback-panel" id="unit-comments-panel"><header><div><span class="eyebrow" data-thread-eyebrow>CLASS DISCUSSION</span><h2>Comments</h2></div><div class="unit-header-controls"><label class="unit-filter-label">Show<select data-filter aria-label="Comment filter"><option value="all">Everyone</option><option value="mine">My comments</option><option value="other_role">${isTeacher ? 'Student comments' : 'Teacher comments'}</option></select></label><label class="unit-filter-label">Sort<select data-sort aria-label="Comment sort"><option value="chronological">Chronological</option><option value="assignment_first">By student (first + video)</option><option value="by_student">By student (all)</option></select></label><button type="button" class="quiet small" data-refresh>Refresh</button></div></header><p class="unit-status" role="status" aria-live="polite"></p><div class="unit-comment-list" data-comments></div><form data-form><div class="unit-reply-banner" data-reply-banner hidden><span data-reply-label></span><button type="button" class="unit-text-button" data-cancel-reply>Cancel</button></div><label for="unit-comment-body">Add a timestamped comment</label><textarea id="unit-comment-body" rows="3" maxlength="2000" placeholder="Share what you noticed…"></textarea><div class="unit-question-box" data-question-box hidden><label class="unit-question-toggle-label"><input type="checkbox" data-question-toggle> Add as timestamped quiz checkpoint</label><div class="unit-question-fields" data-question-fields hidden><label>Choices (one per line; leave blank for open-ended)<textarea rows="3" data-question-choices placeholder="Option A&#10;Option B"></textarea></label><label>Correct choice<select data-question-correct></select></label></div></div><div class="unit-compose-row"><button type="button" class="quiet small" data-capture>Capture ${time(0)}</button><span class="unit-captured" data-captured></span><button type="button" class="quiet small" data-save-draft>Save draft</button><button class="primary small" type="submit" data-submit>Publish</button></div><div class="unit-video-compose"><button type="button" class="quiet small" data-record-feedback>Record video</button><button type="button" class="quiet small" data-upload-feedback>Upload video</button><input type="file" accept="video/*" data-comment-file hidden><span class="unit-video-selected" data-video-selected></span><button type="button" class="quiet small" data-preview-feedback hidden>Preview</button><button type="button" class="quiet small" data-remove-feedback hidden>Remove</button></div></form><div class="unit-reply-overlay" data-reply-overlay hidden><header class="unit-reply-overlay-header"><strong data-overlay-title>Video reply</strong><button type="button" class="quiet small" data-close-overlay>Close</button></header><div class="unit-reply-overlay-body"><video playsinline controls preload="metadata" data-overlay-video></video></div></div></aside>`;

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
  const persistComposerDraft = (target = selected, entryDraft = null) => {
    const targetId = commentVideoId(target);
    if (!targetId) return;
    const current = entryDraft || commentDrafts.get(draftKey(target));
    saveComposerDraft(localStorage, userId, targetId, current, target?.id === selected?.id ? replyTarget : null);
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
    persistComposerDraft();
    updateReplyBanner();
  };

  const onLocalCacheCleared = () => {
    if (destroyed || !selected || !root.isConnected) return;
    initialized = false;
    void choose(selected);
  };
  window.addEventListener('still-local-cache-cleared', onLocalCacheCleared);

  function currentCheckpoints() {
    if (isTeacher || !hasStageVideo()) return {questions: [], answeredIds: new Set(), answersByQuestionId: new Map()};
    return extractVideoQuestionCheckpoints(comments, {
      parentCommentId: focusedComment && !focusedComment.is_prompt ? focusedComment.id : null,
      studentId: userId
    });
  }

  function hideQuizCheckpoint() {
    activeCheckpoint = null;
    const box = $('[data-quiz-checkpoint]');
    if (box) box.hidden = true;
  }

  function showQuizCheckpoint(checkpoint) {
    if (!checkpoint) { hideQuizCheckpoint(); return; }
    activeCheckpoint = checkpoint;
    const box = $('[data-quiz-checkpoint]');
    if (!box) return;
    $('[data-checkpoint-time]').textContent = time(checkpoint.at_seconds);
    $('[data-checkpoint-prompt]').textContent = checkpoint.prompt;
    const choicesBox = $('[data-checkpoint-choices]');
    const textInput = $('[data-checkpoint-text]');
    choicesBox.replaceChildren();
    textInput.value = '';
    if (checkpoint.choices.length) {
      textInput.hidden = true;
      checkpoint.choices.forEach((choiceText, idx) => {
        const label = document.createElement('label');
        label.className = 'unit-checkpoint-choice';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'unit-checkpoint-choice';
        radio.value = String(idx);
        const span = document.createElement('span');
        span.textContent = choiceText;
        label.append(radio, span);
        choicesBox.append(label);
      });
    } else {
      textInput.hidden = false;
    }
    $('[data-checkpoint-submit]').disabled = false;
    box.hidden = false;
  }

  async function submitCheckpointAnswer() {
    if (!activeCheckpoint || checkpointSubmitting || !selected || !isBlobLesson(selected)) return;
    const checkpoint = activeCheckpoint;
    let answerText = '';
    if (checkpoint.choices.length) {
      const checked = root.querySelector('input[name="unit-checkpoint-choice"]:checked');
      if (!checked) { say('Select an answer to continue.', true); return; }
      const idx = Number(checked.value);
      answerText = checkpoint.choices[idx] ?? checked.value;
    } else {
      answerText = $('[data-checkpoint-text]').value.trim();
      if (!answerText) { say('Enter an answer to continue.', true); return; }
    }
    checkpointSubmitting = true;
    $('[data-checkpoint-submit]').disabled = true;
    say('Submitting checkpoint answer…');
    try {
      const latest = await request(blobCommentsPath(selected));
      const ownThread = (latest.student_threads || []).find(t => t.student_id === userId);
      const existingComments = ownThread?.comments || [];
      const nextComments = [
        ...existingComments,
        {
          id: crypto.randomUUID(),
          timestamp: checkpoint.at_seconds,
          parent_comment_id: checkpoint.id,
          comment_kind: 'text',
          body: answerText,
          asset_id: null,
          status: 'published',
          created_at: Date.now()
        }
      ];
      await request(`/api/classes-data/lessons/${encodeURIComponent(selected.id)}/student-comments`, {
        method: 'POST',
        body: JSON.stringify({
          class_id: selected.class_id,
          expected_student_revision: ownThread?.student_revision || 0,
          client_request_id: crypto.randomUUID(),
          comments: nextComments
        })
      });
      hideQuizCheckpoint();
      await loadComments();
      say('Checkpoint answered.');
      void player.play().catch(() => {});
    } catch (error) {
      say(error.message, true);
      $('[data-checkpoint-submit]').disabled = false;
    } finally {
      checkpointSubmitting = false;
    }
  }

  $('[data-checkpoint-submit]').onclick = () => { void submitCheckpointAnswer(); };

  const seek = timestamp => {
    if (!selected || !hasStageVideo() || !Number.isFinite(timestamp)) return;
    const duration = Number.isFinite(player.duration) ? player.duration : Math.max(timestamp, Number(selected?.duration) || 0);
    const {questions, answeredIds} = currentCheckpoints();
    const nextQ = nextUnansweredQuestion(questions, answeredIds);
    const targetTime = nextQ
      ? clampQuizSeek(timestamp, nextQ, duration)
      : Math.max(0, Math.min(timestamp, duration));
    player.currentTime = targetTime;
    if (nextQ && targetTime >= nextQ.at_seconds - 0.05) {
      player.pause();
      showQuizCheckpoint(nextQ);
    }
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
    if (!isTeacher && hasStageVideo()) {
      const {questions, answeredIds} = currentCheckpoints();
      const nextQ = nextUnansweredQuestion(questions, answeredIds);
      if (nextQ && player.currentTime >= nextQ.at_seconds) {
        if (!player.paused) player.pause();
        if (player.currentTime > nextQ.at_seconds + 0.05) player.currentTime = nextQ.at_seconds;
        if (activeCheckpoint?.id !== nextQ.id) showQuizCheckpoint(nextQ);
      } else if (activeCheckpoint && answeredIds.has(activeCheckpoint.id)) {
        hideQuizCheckpoint();
      }
    }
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
    const showQuestionComposer = Boolean(isTeacher && isBlobLesson(selected) && hasStageVideo() && !replyTarget && !(focusedComment && !focusedComment.is_teacher));
    $('[data-question-box]').hidden = !showQuestionComposer;
    if (!showQuestionComposer) {
      $('[data-question-toggle]').checked = false;
      $('[data-question-fields]').hidden = true;
    }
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
    if (isLibraryEntry(selected) && onSaveLibraryComments) {
      const updated = await onSaveLibraryComments(nextComments);
      selected = {...selected, ...(updated || {}), comments: nextComments};
      return;
    }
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

  function syncAssignmentNotice() {
    const noticeBar = $('[data-assignment-notice]');
    const videoWarning = $('[data-video-warning]');
    const videoWarningList = $('[data-video-warning-list]');
    const showingPrompt = Boolean(selected?.is_assignment && !focusedComment && !promptEditOpen);
    if (!showingPrompt) {
      noticeBar.hidden = true;
      videoWarning.hidden = true;
      return;
    }
    const notice = summarizeAssignmentNotice(selected);
    if (!notice.noticeItems.length) {
      noticeBar.hidden = true;
      videoWarning.hidden = true;
      return;
    }
    const hasVideo = Boolean(selected?.asset_id);
    if (hasVideo) {
      if (notice.hasRestrictions && !videoWarningDismissed) {
        videoWarningList.replaceChildren(...notice.noticeItems.map(text => {
          const li = document.createElement('li');
          li.textContent = text;
          return li;
        }));
        videoWarning.hidden = false;
        noticeBar.hidden = true;
        noticeBar.classList.remove('is-slim');
      } else {
        videoWarning.hidden = true;
        noticeBar.textContent = notice.summaryText;
        noticeBar.classList.add('is-slim');
        noticeBar.classList.toggle('has-restrictions', notice.hasRestrictions);
        noticeBar.hidden = false;
      }
    } else {
      videoWarning.hidden = true;
      noticeBar.textContent = notice.summaryText;
      noticeBar.classList.remove('is-slim');
      noticeBar.classList.toggle('has-restrictions', notice.hasRestrictions);
      noticeBar.hidden = false;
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

    syncAssignmentNotice();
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
      if (item.comment_kind === 'question') {
        const qBadge = document.createElement('span');
        qBadge.className = 'unit-teacher-badge';
        qBadge.textContent = 'Quiz checkpoint';
        heading.append(qBadge);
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
        const result = isLibraryEntry(selected)
          ? {teacher_comments: selected.comments || [], teacher_revision: 0, student_threads: [], comments_private: Boolean(selected.is_assignment)}
          : await request(blobCommentsPath(selected));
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
    videoWarningDismissed = false;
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
    } else if (next && !commentDrafts.has(draftKey(next))) {
      const savedDraft = loadComposerDraft(localStorage, userId, commentVideoId(next));
      if (savedDraft) {
        commentDrafts.set(draftKey(next), {
          body: savedDraft.body || '',
          timestamp: savedDraft.timestamp ?? 0,
          captured: Boolean(savedDraft.captured),
          resume: false,
          targetId: commentVideoId(next),
          commentId: savedDraft.commentId || crypto.randomUUID(),
          localId: savedDraft.localId || null,
          jobId: savedDraft.jobId || null,
          assetId: savedDraft.assetId || null,
          file: savedDraft.localId || savedDraft.jobId || savedDraft.assetId ? {name: savedDraft.fileName || 'Video comment'} : null
        });
        if (savedDraft.replyTarget) replyTarget = savedDraft.replyTarget;
      }
    }
    const entryDraft = draft();
    $('#unit-comment-body').value = entryDraft?.body || '';

    const isLinkedLibrary = item => Boolean(
      item?.linked_library ||
      item?.source?.mode === 'link' ||
      item?.reuse_mode === 'link' ||
      (item?.library_id && item?.source?.mode !== 'copy' && item?.reuse_mode !== 'copy')
    );
    const actions = $('[data-actions]');
    actions.replaceChildren();
    if (next) {
      if (isTeacher && canSavePrompt(next)) {
        if (!isLinkedLibrary(next)) {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'quiet small';
          editBtn.dataset.editPrompt = '1';
          editBtn.textContent = 'Edit prompt';
          editBtn.onclick = () => openPromptEditor();
          actions.append(editBtn);
        }

        if (!isLibraryEntry(next)) {
          const pubBtn = document.createElement('button');
          pubBtn.type = 'button';
          pubBtn.className = 'quiet small';
          pubBtn.dataset.toggleItemPublish = '1';
          pubBtn.textContent = next.publication_state === 'draft' ? 'Publish' : 'Move to draft';
          pubBtn.onclick = async () => {
            const nextState = selected.publication_state === 'draft' ? 'published' : 'draft';
            pubBtn.disabled = true;
            say(nextState === 'published' ? 'Publishing…' : 'Moving to draft…');
            try {
              const saved = await storage.teacherClassStore.saveItemContent(selected.class_id, selected.id, {publication_state: nextState});
              selected = {...selected, publication_state: saved.item.publication_state, starts_at: saved.item.starts_at};
              $('[data-eyebrow]').textContent = `${selected.is_assignment ? 'ASSIGNMENT' : 'LESSON'} · POSTED BY TEACHER${selected.publication_state === 'draft' ? ' · DRAFT' : ''}`;
              pubBtn.textContent = selected.publication_state === 'draft' ? 'Publish' : 'Move to draft';
              onItemUpdated?.(saved);
              say(nextState === 'published' ? 'Published.' : 'Moved to draft.');
            } catch (error) {
              say(error.message, true);
            } finally {
              pubBtn.disabled = false;
            }
          };
          actions.append(pubBtn);
        }
      }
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
    closePromptEditor();
    if (autoEditPrompt && next && isTeacher && canSavePrompt(next) && !isLinkedLibrary(next)) {
      autoEditPrompt = false;
      openPromptEditor();
    }
    syncAssignmentNotice();
    hideQuizCheckpoint();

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
  player.addEventListener('play', () => {
    if (!videoWarningDismissed) {
      videoWarningDismissed = true;
      syncAssignmentNotice();
    }
    updatePlayback();
  });
  player.addEventListener('pause', updatePlayback);

  const startStagePlayback = () => {
    if (!selected) return;
    if (!videoWarningDismissed) {
      videoWarningDismissed = true;
      syncAssignmentNotice();
    }
    const pending = requestMediaPlayerPlay(player);
    if (pending) { void pending.catch(error => say(error.message, true)); return; }
    void player.play().catch(error => say(error.message, true));
  };

  $('[data-video-warning-play]').onclick = () => startStagePlayback();
  $('[data-play]').onclick = () => {
    if (!selected) return;
    if (player.paused) startStagePlayback();
    else player.pause();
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
    persistComposerDraft(selected, entryDraft);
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
    saveComposerDraft(localStorage, userId, entryDraft.targetId, entryDraft, selected && draftKey(selected) === id ? replyTarget : null);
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
      persistComposerDraft(selected, entryDraft);
      updateTimeline();
    }
  };
  $('#unit-comment-body').onfocus = () => { const entryDraft = draft(); if (entryDraft && !entryDraft.captured) $('[data-capture]').click(); };
  $('#unit-comment-body').oninput = event => { const entryDraft = draft(); if (entryDraft) { entryDraft.body = event.target.value; persistComposerDraft(selected, entryDraft); updateTimeline(); } };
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
          const latest = isLibraryEntry(target)
            ? {teacher_comments: selected?.comments || [], teacher_revision: 0, student_threads: []}
            : await request(blobCommentsPath(target));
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
                  comment_kind: record.commentKind || (assetId ? 'video' : 'text'),
                  ...(record.question ? {question: record.question} : {}),
                  body: bodyText,
                  asset_id: assetId,
                  status: statusValue,
                  created_at: createdAt
                }];
            if (isLibraryEntry(target)) {
              await saveUpdatedTeacherComments(nextComments);
            } else {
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
            }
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
        clearComposerDraft(localStorage, userId, commentVideoId(target));
      })();
      postingTasks.set(key, task);
      void task.finally(() => { if (postingTasks.get(key) === task) postingTasks.delete(key); }).catch(() => {});
    }
    try {
      await task;
      if (!destroyed && selected?.id === target.id) {
        $('#unit-comment-body').value = '';
        $('[data-question-toggle]').checked = false;
        $('[data-question-fields]').hidden = true;
        $('[data-question-choices]').value = '';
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

  function syncQuestionChoicesSelect() {
    const rawLines = ($('[data-question-choices]').value || '').split('\n').map(s => s.trim()).filter(Boolean);
    const select = $('[data-question-correct]');
    const prev = select.value;
    select.replaceChildren();
    if (!rawLines.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Open-ended (no auto-graded key)';
      select.append(opt);
      select.disabled = true;
      return;
    }
    select.disabled = false;
    rawLines.forEach((choice, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${idx + 1}. ${choice}`;
      select.append(opt);
    });
    if ([...select.options].some(o => o.value === prev)) select.value = prev;
  }

  $('[data-question-toggle]').onchange = event => {
    $('[data-question-fields]').hidden = !event.target.checked;
    if (event.target.checked) syncQuestionChoicesSelect();
  };
  $('[data-question-choices]').oninput = () => syncQuestionChoicesSelect();

  function updatePromptEditorVideoUI() {
    $('[data-edit-video-label]').textContent = promptEditAssetId ? 'Video attached' : 'No prompt video';
    $('[data-edit-remove-video]').hidden = !promptEditAssetId;
  }

  function currentPromptEditorState() {
    return {
      title: $('[data-edit-title]')?.value || '',
      body: $('[data-edit-body]')?.value || '',
      assetId: promptEditAssetId || null
    };
  }

  function hasUnsavedPromptEdits() {
    return Boolean(promptEditOpen && isPromptEditorDirty(promptEditBaseline, currentPromptEditorState()));
  }

  function updateEditModeBanner() {
    const banner = $('[data-edit-mode-banner]');
    if (!banner) return;
    banner.hidden = !promptEditOpen;
    if (!promptEditOpen) return;
    const hasEvalContext = Boolean(evaluationSnapshot?.focusedComment || evaluationSnapshot?.replyTarget || hasUnsavedComposerDraft(draft()));
    $('[data-edit-mode-label]').textContent = hasEvalContext
      ? 'Editing prompt · your in-progress evaluation session is preserved'
      : `Editing ${isLibraryEntry(selected) ? 'Library ' : ''}${selected?.is_assignment ? 'assignment' : 'lesson'} prompt`;
    $('[data-exit-edit-mode]').textContent = !isLibraryEntry(selected) && (selected?.is_assignment || hasEvalContext) ? 'Return to evaluation' : 'Done editing';
    const backBtn = $('[data-back-to-classes]');
    backBtn.hidden = !effectiveBackHref;
    backBtn.textContent = backLabel;
  }

  function openPromptEditor() {
    if (!selected || !isTeacher || !isBlobLesson(selected)) return;
    if (selected.linked_library || selected.source?.mode === 'link' || selected.reuse_mode === 'link' || (selected.library_id && selected.source?.mode !== 'copy' && selected.reuse_mode !== 'copy')) return;
    if (!promptEditOpen) {
      persistComposerDraft();
      evaluationSnapshot = {
        focusedCommentId: focusedComment?.id || null,
        focusedComment: focusedComment || null,
        replyTarget: replyTarget ? {...replyTarget} : null,
        playbackTime: Number.isFinite(player.currentTime) ? player.currentTime : 0,
        commentSort
      };
    }
    promptEditOpen = true;
    promptEditAssetId = selected.asset_id || null;
    const initialTitle = selected.title || '';
    const initialBody = richTextToPlain(selected.description);
    promptEditBaseline = {title: initialTitle, body: initialBody, assetId: promptEditAssetId};
    $('[data-edit-title]').value = initialTitle;
    $('[data-edit-body]').value = initialBody;
    updatePromptEditorVideoUI();
    updateEditModeBanner();
    $('[data-prompt-editor]').hidden = false;
    syncAssignmentNotice();
    if (focusedComment) void focusCommentOnStage(null);
    $('[data-edit-title]').focus();
  }

  function closePromptEditor() {
    promptEditOpen = false;
    promptEditBaseline = null;
    $('[data-prompt-editor]').hidden = true;
    $('[data-edit-mode-banner]').hidden = true;
    syncAssignmentNotice();
  }

  async function exitEditMode({skipConfirm = false} = {}) {
    if (!promptEditOpen) return true;
    if (!skipConfirm && hasUnsavedPromptEdits()) {
      if (!confirm('You have unsaved prompt changes. Discard them and exit edit mode?')) return false;
    }
    const snapshot = evaluationSnapshot;
    evaluationSnapshot = null;
    closePromptEditor();
    if (snapshot) {
      commentSort = snapshot.commentSort || (selected?.is_assignment && isTeacher ? 'assignment_first' : 'chronological');
      $('[data-sort]').value = commentSort;
      replyTarget = snapshot.replyTarget ? {...snapshot.replyTarget} : null;
      if (snapshot.focusedCommentId) {
        const match = comments.find(c => c.id === snapshot.focusedCommentId) || snapshot.focusedComment;
        if (match) {
          await focusCommentOnStage(match);
          if (snapshot.playbackTime > 0 && hasStageVideo()) {
            const targetTime = snapshot.playbackTime;
            const restoreSeek = () => {
              if (!destroyed && focusedComment?.id === match.id) seek(targetTime);
            };
            if (player.readyState >= 1) restoreSeek();
            else player.addEventListener('loadedmetadata', restoreSeek, {once: true});
          }
        }
      }
      renderComments();
      updateReplyBanner();
      updateTimeline();
    } else if (selected?.is_assignment && isTeacher) {
      commentSort = 'assignment_first';
      $('[data-sort]').value = commentSort;
      renderComments();
    }
    return true;
  }

  async function uploadPromptVideoFile(file) {
    if (!selected) return;
    say('Uploading prompt video…');
    const saved = await storage.saveVideo(file, {
      kind: 'unit_comment',
      feedback_video_id: commentVideoId(selected),
      filename: file.name || 'prompt-video.webm'
    });
    const synced = await storage.mediaSession.awaitSynced(saved.job_id);
    const assetId = synced.asset_id || synced.asset?.id || synced.receipt?.asset_id;
    if (!assetId) throw new Error('Uploaded video has no server asset.');
    promptEditAssetId = assetId;
    updatePromptEditorVideoUI();
    say('Prompt video ready. Click Save changes to apply.');
  }

  $('[data-edit-record-video]').onclick = () => {
    if (!selected || promptEditSaving) return;
    void recordStudentSubmission({
      title: 'Record prompt video',
      onSubmit: file => uploadPromptVideoFile(file)
    }).catch(error => say(error.message, true));
  };
  $('[data-edit-upload-video]').onclick = () => { if (!promptEditSaving) $('[data-edit-video-file]').click(); };
  $('[data-edit-video-file]').onchange = event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || promptEditSaving) return;
    if (!file.type.startsWith('video/')) { say('Choose a video file.', true); return; }
    openVideoPopup({file, title: 'Preview prompt video', onUse: () => uploadPromptVideoFile(file), isUploader: true});
  };
  $('[data-edit-remove-video]').onclick = () => {
    if (promptEditSaving) return;
    promptEditAssetId = null;
    updatePromptEditorVideoUI();
  };
  $('[data-edit-cancel]').onclick = () => { void exitEditMode(); };
  $('[data-exit-edit-mode]').onclick = () => { void exitEditMode(); };
  $('[data-back-to-classes]').onclick = () => {
    const destLabel = isLibraryEntry(selected) ? 'Library' : 'Classes';
    if (hasUnsavedPromptEdits() && !confirm(`You have unsaved prompt changes. Discard them and return to ${destLabel}?`)) return;
    persistComposerDraft();
    if (effectiveBackHref) location.assign(effectiveBackHref);
  };
  $('[data-prompt-editor]').onsubmit = async event => {
    event.preventDefault();
    if (!selected || promptEditSaving || !canSavePrompt(selected)) return;
    const nextTitle = $('[data-edit-title]').value.trim();
    if (!nextTitle) { say('Title is required.', true); return; }
    const nextDescription = plainToRichText($('[data-edit-body]').value);
    promptEditSaving = true;
    $('[data-edit-save]').disabled = true;
    say('Saving changes…');
    try {
      const saved = isLibraryEntry(selected) && onSavePrompt
        ? await onSavePrompt({title: nextTitle, description: nextDescription, asset_id: promptEditAssetId})
        : await storage.teacherClassStore.saveItemContent(selected.class_id, selected.id, {
            title: nextTitle,
            description: nextDescription,
            asset_id: promptEditAssetId
          });
      const savedItem = saved?.item || saved || {};
      selected = {
        ...selected,
        ...savedItem,
        title: savedItem.title || nextTitle,
        description: nextDescription,
        asset_id: savedItem.asset_id ?? promptEditAssetId ?? null,
        video_asset_id: savedItem.asset_id ?? promptEditAssetId ?? null
      };
      promptEditAssetId = selected.asset_id || null;
      promptEditBaseline = {title: selected.title || '', body: richTextToPlain(selected.description), assetId: promptEditAssetId};
      $('[data-title]').textContent = selected.title || 'Untitled';
      renderVideoTextContent({
        videoNodes: ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($),
        hasVideo: Boolean(selected.asset_id),
        textSection: $('[data-description]'),
        textBody: $('[data-description-body]'),
        nodes: selected.description,
        storage,
        notify: say
      });
      await focusCommentOnStage(null);
      updatePromptEditorVideoUI();
      updateEditModeBanner();
      onItemUpdated?.(saved);
      say(isLibraryEntry(selected)
        ? 'Saved Library changes. Add timestamped notes or quiz checkpoints, or click Back to Library when done.'
        : 'Saved changes. Add timestamped notes or quiz checkpoints, or click Return to evaluation when done.');
    } catch (error) {
      say(error.message, true);
    } finally {
      promptEditSaving = false;
      $('[data-edit-save]').disabled = false;
    }
  };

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

    const isQuizQuestion = Boolean(isTeacher && !effectiveReplyTarget && hasStageVideo() && $('[data-question-toggle]')?.checked);
    let questionPayload = null;
    if (isQuizQuestion) {
      const choices = ($('[data-question-choices]').value || '').split('\n').map(s => s.trim()).filter(Boolean);
      const correctRaw = $('[data-question-correct]').value;
      questionPayload = {
        prompt: entryDraft.body.trim() || 'Question',
        choices,
        ...(choices.length && correctRaw !== '' ? {correct_choice: Number(correctRaw)} : {})
      };
    }

    const record = {
      targetId: commentVideoId(target),
      commentId: entryDraft.commentId,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      body: entryDraft.body,
      status: statusValue,
      replyTarget: effectiveReplyTarget,
      parentCommentId,
      commentKind: isQuizQuestion ? 'question' : (entryDraft.file ? 'video' : 'text'),
      question: questionPayload,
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
  const onBeforeUnload = event => {
    persistComposerDraft();
    if (hasUnsavedComposerDraft(draft()) || hasUnsavedPromptEdits()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('online', retryPending);
  window.addEventListener('beforeunload', onBeforeUnload);
  $('[data-form]').onsubmit = event => { event.preventDefault(); submitComposer('published'); };
  $('[data-save-draft]').onclick = () => submitComposer('draft');

  void choose(entry);
  return {
    player,
    destroy() {
      persistComposerDraft();
      destroyed = true;
      closeReplyOverlay();
      clearMediaPlayer(player);
      window.removeEventListener('online', retryPending);
      window.removeEventListener('beforeunload', onBeforeUnload);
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
