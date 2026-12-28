import {composerModeLabels} from './studio-composer-labels.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
export {composerModeLabels};
import {bindQuestionCheckpointControls} from './studio-question-controls.js';
import {createCommentController} from './classes-data/comment-controller.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {mountTeacherEvaluation} from './teacher-studio-evaluation.js?v=20261211-shared-evaluation';
import {publicVideoFeedback} from '../shared/classes-data/video-feedback.js';
import {DEFAULT_KEYS} from './core.js';
import {appendStudioMarkers, time, bindStudioTransport, updateStudioTimeline, updateStudioPlayback} from './studio-transport.js';
import {bindStudioVideoAspect,syncStudioPositionButtons} from './studio-layout.js?v=20261208-studio-layout';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {mountLocalVideoDownload} from './video-actions.js';
import {createCommentEditor,renderCommentRichText,renderCommentPreview,ensureCommentAttachmentsReady,hasStudioText} from './studio-comment-rich-text.js';

import {isStudioInstruction, showStudioCommentAuthor, studioStageAuthor, studioParticipationStart, studioParticipationEnd, studioParticipationMessage, studioResponseButtonLabel, studioParticipationNextChange, studioCommentOptions, studioCommentFormatAllowed, partitionStudioDiscussion, orderDiscussionThreads, studentTimedCommentVideo} from './studio-discussion-order.js';
import {groupStudentReviews,reviewCounts} from './student-thread-review.js';
import {nextUnansweredQuestion, clampQuizSeek, extractVideoQuestionCheckpoints} from './quiz-core.js';
import {commentAttachments} from '../shared/classes-data/comment-rich-text.js';
import {RELEASE_ID} from './release-id.js';
import {saveComposerDraft, loadComposerDraft, clearComposerDraft, hasUnsavedComposerDraft} from './studio-draft-state.js';
import {summarizeAssignmentNotice} from '../shared/classes-data/instructional-content.js';

/** @type {CloudflareStorage | undefined} */
let defaultStorage;
const drafts = new Map();
const postingTasks = new Map();
let playbackSpeed = 1;

const formatShortDate = value => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  } catch {
    return new Date(value).toLocaleString();
  }
};

function createVideoThumbnailTile({assetId, storage, label, timestamp = null, active = false, onClick}) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = `unit-video-tile${active ? ' is-active' : ''}`;
  tile.setAttribute('aria-label', label);
  tile.onclick = onClick;

  const thumb = document.createElement('span');
  thumb.className = 'unit-video-tile-thumb';

  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  const localUrl = storage?.thumbnailUrl?.(assetId) || '';
  let triedEnsure = false;
  const applySrc = url => {
    if (!url) { img.hidden = true; return; }
    img.hidden = false;
    img.src = url;
  };
  img.onerror = () => {
    const cached = storage?.thumbnailUrl?.(assetId) || '';
    if (cached && img.src !== cached) { applySrc(cached); return; }
    if (!triedEnsure && storage?.ensureThumbnail) {
      triedEnsure = true;
      void storage.ensureThumbnail(assetId).then(url => {
        if (url && img.isConnected) applySrc(url);
        else img.hidden = true;
      }).catch(() => { img.hidden = true; });
      return;
    }
    img.hidden = true;
  };
  applySrc(localUrl);
  if (!localUrl && storage?.ensureThumbnail) {
    triedEnsure = true;
    void storage.ensureThumbnail(assetId).then(url => {
      if (url && img.isConnected) applySrc(url);
    }).catch(() => {});
  }

  const playBadge = document.createElement('span');
  playBadge.className = 'unit-video-tile-play';
  playBadge.setAttribute('aria-hidden', 'true');
  playBadge.textContent = '▶';
  thumb.append(img, playBadge);

  if (timestamp != null) {
    const tsBadge = document.createElement('span');
    tsBadge.className = 'unit-video-tile-ts';
    tsBadge.textContent = time(timestamp);
    thumb.append(tsBadge);
  }

  const caption = document.createElement('span');
  caption.className = 'unit-video-tile-caption';
  caption.textContent = label;

  tile.append(thumb, caption);
  return tile;
}

async function rawRequest(path, options = {}) {
  const response = await fetch(path, {credentials: 'same-origin', ...options, headers: {'Content-Type': 'application/json', ...options.headers}});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error?.message || result.error || 'The request could not be completed.'),{status:response.status,code:result.error?.code||result.code});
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

// Pre-lock teacher videos and text comments on an assignment belong to the assignment itself
// (its study material). Once the first student starts working and locks the assignment,
// subsequent teacher comments belong to the separate comments thread as clarifications or replies.
export function hasStudentSubmissionLock(item, studentThreads = []) {
  if (!item?.is_assignment) return false;
  if (item.locked || item.student_started) return true;
  return Array.isArray(studentThreads) && studentThreads.some(thread => Array.isArray(thread?.comments) && thread.comments.length > 0);
}

export function shouldStoreTeacherCommentInItem({item, studentThreads = [], isDraftIsolated = false} = {}) {
  if (!item) return false;
  if (item.is_library_entry && item.id) return true;
  if (!item.class_blobs || !item.class_id || !item.id) return false;
  if (item.is_assignment) return !hasStudentSubmissionLock(item, studentThreads);
  return Boolean(isDraftIsolated || item.publication_state === 'draft');
}

function assertEmbeddedWorkspace(embedded, readOnly, isTeacher, entry, onSaveLibraryComments) {
  if (embedded && (!isTeacher || !entry?.id || (!readOnly && !onSaveLibraryComments))) {
    throw Error('Missing instructional workspace.');
  }
}

function buildCommentController(embedded, userId, storage, isTeacher, accountRequest) {
  if (embedded || !userId) return null;
  return storage.getCommentController?.(isTeacher, accountRequest) || createCommentController({accountId: userId, isTeacher, request: accountRequest});
}

function mountLibraryReplaceControl(root, {storage, onSaveLibraryContent, choose, getSelected, isDestroyed, say}) {
  const controls = document.createElement('div'); controls.className = 'studio-rich-comment-toolbar';
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'video/*'; input.hidden = true;
  const replace = document.createElement('button'); replace.type = 'button'; replace.className = 'secondary'; replace.textContent = 'Upload / replace instruction video';
  replace.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files?.[0]; input.value = ''; if (!file || isDestroyed()) return;
    if (!confirm('Replace the instructional video? Existing discussion messages stay visible, but old timestamps may lose their context.')) return;
    replace.disabled = true;
    try {
      const queued = await storage.saveVideo(file, {kind: 'reference', filename: file.name});
      const uploaded = queued.job_id ? await storage.mediaSession.awaitSynced(queued.job_id) : queued;
      if (isDestroyed()) return;
      const assetId = uploaded.asset_id || uploaded.asset?.id;
      if (!assetId) throw Error('Video upload was not confirmed.');
      const saved = await onSaveLibraryContent({asset_id: assetId});
      if (!isDestroyed()) await choose({...getSelected(), ...saved.item});
    } catch (error) { say(error.message, true); } finally { replace.disabled = false; }
  };
  controls.append(replace, input); root.prepend(controls);
}

function createDiscussionReaders(embedded, commentController, blobCommentsPath) {
  const request = embedded
    ? async () => { throw Error('Discussion is unavailable while viewing instructional content.'); }
    : commentController?.request || rawRequest;
  const readDiscussion = (item, options) => embedded
    ? request()
    : commentController ? commentController.load(blobCommentsPath(item), options) : rawRequest(blobCommentsPath(item));
  return {request, readDiscussion};
}

function subscribeDiscussionUpdates({embedded, isTeacher, storage, commentController, renderPendingVideoComments, onCommentChange}) {
  const unsubscribeMedia = isTeacher && !embedded ? storage.mediaSession?.subscribe(renderPendingVideoComments) : null;
  const unsubscribeComments = embedded ? null : commentController?.subscribe(onCommentChange);
  return {unsubscribeMedia, unsubscribeComments};
}

export function mountUnitDiscussion(root, /** @type {any} */ {isDraftIsolated = false, onExitDraftMode = null, stageHeaderTarget = null, onStageTargetChange = null, ...rest} = {}) { const {entry, mode, canWrite, onInstructionAction, isTeacher, userId, storage, onItemUpdated, onSaveLibraryContent, onSaveLibraryComments, onQueueInstructionVideo, fromClasses, backHref, backLabel, onNavigateBack, onReviewCounts, chooseFeedbackLibrary, saveFeedbackLibrary, getFeedbackShortcuts, isQuizMode, onAddQuickQuestion} = normalizeDiscussionOptions({isDraftIsolated, onExitDraftMode, ...rest});
  const embedded = mode === 'edit' || mode === 'read-only';
  const readOnly = mode === 'read-only';
  assertEmbeddedWorkspace(embedded, readOnly, isTeacher, entry, onSaveLibraryComments);
  let destroyed = false, initialSelection = false;
  const writable = () => !embedded || (!readOnly && !destroyed && canWrite());
  if (userId && storage.user?.id !== userId) storage.setUser({id: userId});
  const accountRequest=async(path,options)=>{
    if(storage.user?.id!==userId)throw Object.assign(Error('The active account changed.'),{status:401});
    const result=await rawRequest(path,options);
    if(storage.user?.id!==userId)throw Object.assign(Error('The active account changed.'),{status:401});
    return result;
  };
  const commentController = buildCommentController(embedded, userId, storage, isTeacher, accountRequest);
  const blobCommentsPath = item => `/api/classes-data/lessons/${encodeURIComponent(item.id)}/comments?class_id=${encodeURIComponent(item.class_id)}${item?.is_assignment ? '&private=1' : ''}`;
  const {request, readDiscussion} = createDiscussionReaders(embedded, commentController, blobCommentsPath);
  const syncDiscussion=async(item,options)=>{
    if(commentController?.sync)return commentController.sync(blobCommentsPath(item),options);
    return {state:await readDiscussion(item,options),changed:true};
  };
  let selected = entry, comments = [], requestId = 0, posting = false, initialized = false, commentDrafts = drafts;
  let blobState = null, replyTarget = null, focusedComment = null, activeReplyOverlay = null;
  const reviewsSaving=new Set();
  let composerOpen = false, commentRecordingActive = false;
  let participationTimer = null;
  let activeCheckpoint = null, checkpointSubmitting = false;
  let videoWarningDismissed = false;
  const instructionCollapseKey = item => `clipresponse:instructions-collapsed:${userId || ''}:${commentVideoId(item)}`;
  const effectiveBackHref = backHref || (fromClasses ? '/classes' : null);
  // Both embedded workspaces and independent Library entries provide their own
  // instruction snapshots and save callbacks, without fetching class threads.
  const usesInstructionSnapshot = item => Boolean((embedded || item?.is_library_entry) && item?.id);
  const isBlobLesson = item => Boolean((item?.class_blobs && item?.class_id && item?.id) || usesInstructionSnapshot(item));
  const usesStudyComments = (item, state) => embedded || shouldStoreTeacherCommentInItem({
    item,
    studentThreads: state?.student_threads || [],
    isDraftIsolated
  }) && (usesInstructionSnapshot(item) ? Boolean(onSaveLibraryComments) : Boolean(storage.teacherClassStore?.saveItemContent));

  const cloneTemplate = id => root.ownerDocument.getElementById(id).content.cloneNode(true);
  root.replaceChildren(cloneTemplate('studio-discussion-template'));

  if (isTeacher && onSaveLibraryContent) {
    mountLibraryReplaceControl(root, {storage, onSaveLibraryContent, choose, getSelected: () => selected, isDestroyed: () => destroyed, say: (msg, err) => say(msg, err)});
  }

  // Keep async upload completion bound to this mount, even after navigation.
  const dockedHeading = stageHeaderTarget ? root.querySelector('.unit-stage-heading') : null;
  if (dockedHeading) stageHeaderTarget.append(dockedHeading);
  const children = [...root.children, ...(dockedHeading ? [dockedHeading] : [])];
  const $ = selector => children.map(node => node.matches(selector) ? node : node.querySelector(selector)).find(Boolean);
  const player = $('video'), status = $('.unit-status'), range = $('.unit-timeline input');
  player.preload = 'metadata';
  const unbindStudioAspect = bindStudioVideoAspect(player, $('.unit-player'));
  syncStudioPositionButtons(root, root.closest('.workspace')?.dataset.studioPanelSide || 'right');
  const overlay = $('[data-reply-overlay]'), overlayVideo = $('[data-overlay-video]'), overlayTitle = $('[data-overlay-title]');

  const commentVideoId = item => item?.id ? (embedded ? mode + ':' + entry.class_id + ':' : '') + `${item.is_assignment ? 'assignment' : 'lesson'}:${item.id}` : null;
  const commentPath = item => `/api/feedback/videos/${encodeURIComponent(commentVideoId(item))}/comments`;
  const activeStageAssetId = () => focusedComment ? (focusedComment.asset_id || null) : (selected?.asset_id || null);
  const hasStageVideo = () => Boolean(activeStageAssetId());
  let pendingStudentSeek = null;
  const stageDownload = mountLocalVideoDownload($('[data-download-video]'), {
    players: [player],
    getTarget: () => {
      const assetId = activeStageAssetId();
      if (destroyed || root.hidden || storage.user?.id !== userId ||
          !assetId || player.dataset.mediaAssetId !== String(assetId)) return null;
      // Keep student quiz/checkpoint playback restrictions intact.
      if (!isTeacher && selected?.is_assignment) {
        if (Number(selected.quiz_question_count || 0) > 0 || selected.extra_time_seconds != null) return null;
        const {questions, answeredIds} = currentCheckpoints();
        if (nextUnansweredQuestion(questions, answeredIds)) return null;
      }
      const asset = storage.records.get(assetId);
      return {player, assetId, filename: asset?.filename || asset?.original || asset?.name || assetId};
    },
    notify: (message, error) => say(message, error)
  });
  const draftKey = item => String(userId || '') + ':' + commentVideoId(item);
  const draft = () => {
    if (!selected) return null;
    const key = draftKey(selected);
    if (!commentDrafts.has(key)) commentDrafts.set(key, {body: '', timestamp: 0, captured: false, resume: false, targetId: commentVideoId(selected), commentId: crypto.randomUUID()});
    return commentDrafts.get(key);
  };
  const persistComposerDraft = (target = selected, entryDraft = null) => {
    const targetId = commentVideoId(target);
    if (readOnly || !targetId) return;
    const current = entryDraft || commentDrafts.get(draftKey(target));
    if(current&&!isTeacher&&target?.definition_revision)current.assignmentVersion??=target.definition_revision;
    saveComposerDraft(localStorage, userId, targetId, current, target?.id === selected?.id ? replyTarget : null);
  };
  const pendingKey = item => 'clipresponse:pending-comment:' + draftKey(item);
  const readPending = item => {
    if (readOnly) return null;
    try {
      const record = JSON.parse(localStorage.getItem(pendingKey(item)) || 'null');
      if (RELEASE_ID && record && record.release_id !== RELEASE_ID && (isTeacher||!item.is_assignment)) {
        localStorage.removeItem(pendingKey(item));
        return null;
      }
      return record;
    } catch { return null; }
  };
  const persistPending = (item, record) => localStorage.setItem(pendingKey(item), JSON.stringify({...record, ...(RELEASE_ID ? {release_id: RELEASE_ID} : {})}));
  const say = (text, error = false) => {status.textContent = text; status.classList.toggle('error', error);};
  const teacherEvaluation=mountTeacherEvaluation(root,{player,storage,notify:say,chooseLibrary:chooseFeedbackLibrary,saveLibrary:saveFeedbackLibrary,getShortcuts:getFeedbackShortcuts,allowAuthoring:isTeacher&&!readOnly});

  const questionControls = bindQuestionCheckpointControls(root);
  const legacyBody = $('#unit-comment-body');
  const composerEditor = createCommentEditor({
    storage,canAttach:()=>isBlobLesson(selected)&&!questionControls.isChecked(),
    onError: message=>say(message,true),
    onPendingChange: isPending=>{
      if(isPending)say('Preparing attachments…');
      else if(status.textContent==='Preparing attachments…')say('');
      updateTimeline();
    },
    onChange: value=>{
      const entryDraft=draft();if(!entryDraft)return;
      Object.assign(entryDraft,value);legacyBody.value=value.body;
      persistComposerDraft(selected,entryDraft);updateTimeline();
    }
  });
  legacyBody.after(composerEditor.element);
  legacyBody.hidden=true;
  const clearRestrictedText=document.createElement('button');clearRestrictedText.type='button';clearRestrictedText.className='quiet small';clearRestrictedText.textContent='Discard draft text (text comments disabled)';clearRestrictedText.hidden=true;
  composerEditor.element.after(clearRestrictedText);
  clearRestrictedText.onclick=()=>{const d=draft();if(!d)return;d.body='';delete d.rich_text;legacyBody.value='';composerEditor.set({});persistComposerDraft();updateTimeline();};
  composerEditor.editor.addEventListener('focus',()=>{const d=draft();if(d&&!d.captured)$('[data-capture]').click();});
  function syncComposerEditor(){composerEditor.set(draft()||{});}
  // Thread authoring is independent of the displayed video; video controls and replies retain context.
  function setComposerContext(standalone) {
    const entryDraft = draft();
    if (!entryDraft) return;
    if (standalone || Boolean(entryDraft.standalone) !== standalone) {
      entryDraft.timestamp = null;
      entryDraft.captured = false;
      entryDraft.resume = false;
    }
    entryDraft.standalone = standalone;
    if (standalone) replyTarget = null;
    persistComposerDraft(selected, entryDraft);
  }

  const composerHasVideo = () => !draft()?.standalone && hasStageVideo();
  const isInstructionVideo = () => !focusedComment || Boolean(focusedComment.is_teacher && focusedComment.is_study_material);
  const canAuthorQuizCheckpoint = () => Boolean(writable() && isTeacher && selected?.is_assignment && isBlobLesson(selected) && usesStudyComments(selected, blobState) && (composerHasVideo() || (embedded && hasStageVideo())) && isInstructionVideo() && !replyTarget);

  const evaluationLocked = (item=selected) => !isTeacher && Boolean(item?.is_assignment && item.id===selected?.id && blobState?.locked);
  const evaluationLockMessage = 'Your teacher has started working on your submission.';
  const instructionLockMessage = 'Students have already started working on this assignment. Instructions are locked.';
  const instructionsLocked = (item=selected,state=blobState) => isTeacher && (embedded || !usesInstructionSnapshot(item)) && hasStudentSubmissionLock(item,state?.student_threads||[]);
  const lockedInstruction = item => instructionsLocked() && !item?.replyStudentId && isStudioInstruction(item,{isAssignment:true});
  const participationMessage = item => evaluationLocked(item)?evaluationLockMessage:studioParticipationMessage(item,{isTeacher});
  const participationBlocked = (item=selected) => !writable() || evaluationLocked(item) || studioParticipationStart(item,{isTeacher})!==null || studioParticipationEnd(item,{isTeacher})!==null;

  const commentOptions=(item=selected,isSubmission=false)=>studioCommentOptions(item,{isTeacher,isSubmission});
  const composerOptions=()=>commentOptions(selected,Boolean(draft()?.standalone&&!draft()?.parentId));
  const noComments=options=>!options.text&&!options.video;
  const disabledCommentMessage='Student comments have been disabled by the teacher.';
  const draftHasText=value=>Boolean(String(value?.body||'').trim()||commentAttachments(value?.rich_text||[]).length);
  const draftHasVideo=value=>Boolean(value?.file||value?.jobId||value?.assetId||value?.localId);
  const draftAllowed=(value,options)=>studioCommentFormatAllowed(options,{text:draftHasText(value),video:draftHasVideo(value)});
  const storedSubmission=(item,target=selected)=>Boolean(target?.is_assignment&&!item?.parent_comment_id&&item?.timestamp==null);
  const storedCommentAllowed=item=>studioCommentFormatAllowed(commentOptions(selected,storedSubmission(item)),{video:Boolean(item.asset_id),text:!(item.asset_id&&item.body==='Video comment')&&draftHasText(item)});

  function syncParticipationControls() {
    const options={isTeacher,now:Date.now()};
    const message=evaluationLocked()?evaluationLockMessage:studioParticipationMessage(selected,options);
    const quickBar=$('[data-quick-bar]');
    const openBtn=$('[data-open-composer]');
    const stageBtn=$('[data-feedback]');
    openBtn.textContent=evaluationLocked()?'🔒 Add response':studioResponseButtonLabel(selected,options);
    const quickMessage=message||(noComments(commentOptions(selected,true))?disabledCommentMessage:'');
    const checkingAssignmentLock=!isTeacher&&selected?.is_assignment&&isBlobLesson(selected)&&!blobState;
    const stageMessage=message||(checkingAssignmentLock?'Checking assignment lock…':'')||(noComments(commentOptions())?disabledCommentMessage:'');
    openBtn.disabled=Boolean(quickMessage);stageBtn.disabled=Boolean(stageMessage);
    quickBar.title=openBtn.title=quickMessage;stageBtn.title=stageMessage||(canEvaluateVideo()?`${isInstructionTarget(focusedComment)?'Add timed instruction':'Add feedback'} (${feedbackShortcut()})`:'');
    if(quickMessage){
      quickBar.tabIndex=0;
      quickBar.setAttribute('aria-label',openBtn.textContent+'. '+quickMessage);
      openBtn.setAttribute('aria-description',quickMessage);
    }else{
      quickBar.removeAttribute('tabindex');
      quickBar.removeAttribute('aria-label');
      openBtn.removeAttribute('aria-description');
    }
    if(stageMessage)stageBtn.setAttribute('aria-description',stageMessage);else stageBtn.removeAttribute('aria-description');
  }

  function scheduleParticipationRefresh(){
    clearTimeout(participationTimer);
    const next=studioParticipationNextChange(selected,{isTeacher});
    if(next!==null)participationTimer=setTimeout(()=>{
      if(destroyed)return;
      updateTimeline();
      renderComments();
      scheduleParticipationRefresh();
    },Math.min(2147483647,Math.max(1,next-Date.now())));
  }

  const canOpenComposerFor = (standalone, instruction, parentId) => {
    if (embedded && (!writable() || !instruction || instructionsLocked())) return false;
    if (instruction && instructionsLocked()) { say(instructionLockMessage, true); return false; }
    return Boolean(commentVideoId(selected) && !participationBlocked() && !noComments(commentOptions(selected, standalone && !parentId)));
  };

  function openComposer({focus = true, standalone = false, instruction = false, parentId = null, preserveReply = false} = {}) {
    if (!canOpenComposerFor(standalone, instruction, parentId)) return;
    if (!preserveReply) replyTarget = null;
    setComposerContext(standalone);
    const entryDraft = draft();
    entryDraft.instruction = Boolean(instruction);
    entryDraft.parentId = parentId;
    persistComposerDraft(selected, entryDraft);
    composerOpen = true;
    $('[data-form]').hidden = false;
    $('.unit-watch').classList.add('composer-open');
    $('.unit-watch').classList.toggle('composer-standalone', standalone);
    if (standalone) player.pause();
    $('[data-open-composer]').setAttribute('aria-expanded', 'true');
    updateReplyBanner();
    syncComposerLabels();
    updateTimeline();
    if (!standalone) $('[data-form]').scrollIntoView({behavior: 'smooth', block: 'nearest'});
    syncComposerEditor();
    if (focus) (composerOptions().text?composerEditor.editor:$('[data-record-feedback]')).focus({preventScroll: true});
  }

  function closeComposer() {
    composerOpen = false;
    $('[data-form]').hidden = true;
    $('.unit-watch').classList.remove('composer-open', 'composer-standalone');
    $('[data-open-composer]').setAttribute('aria-expanded', 'false');
  }

  function closeReplyOverlay() {
    activeReplyOverlay = null;
    if (!overlay) return;
    clearMediaPlayer(overlayVideo);
    overlayVideo.pause();
    overlayVideo.removeAttribute('src');
    overlayVideo.load();
    overlay.hidden = true;
  }

  function openReplyOverlay({assetId, title, replyId = null, studentId = null}) {
    if (!overlay || !assetId) return;
    activeReplyOverlay = {assetId, replyId, studentId};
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
  $('[data-open-composer]').onclick = () => openComposer({focus: true, standalone: true});
  $('[data-close-composer]').onclick = () => closeComposer();

  const updateReplyBanner = () => {
    const banner = $('[data-reply-banner]');
    if (!banner) return;
    const explicitParent = comments.find(c => c.id === draft()?.parentId);
    const effectiveTarget = draft()?.standalone ? null : replyTarget || (explicitParent ? {author_name: explicitParent.author_name} : null) || (isTeacher && focusedComment && !focusedComment.is_teacher && !focusedComment.is_prompt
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
    if (draft()) { draft().parentId = null; draft().standalone = true; }
    if (isTeacher && focusedComment && !focusedComment.is_teacher) {
      void focusCommentOnStage(null);
    }
    persistComposerDraft();
    updateReplyBanner();
    updateTimeline();
  };

  const onLocalCacheCleared = () => {
    if (destroyed || !selected || !root.isConnected) return;
    initialized = false;
    void choose(selected);
  };
  window.addEventListener('still-local-cache-cleared', onLocalCacheCleared);

  let previewQuestions = [];
  function previewQuiz(questions) {
    if (!embedded || !questions.length || activeCheckpoint) return;
    player.pause();
    previewQuestions = [...questions];
    $('[data-checkpoint-submit]').textContent = 'Continue preview';
    showQuizCheckpoint(previewQuestions.shift());
    $('[data-quiz-checkpoint]').scrollIntoView({block:'nearest'});
  }

  function currentCheckpoints() {
    if (isTeacher || !selected?.is_assignment || participationBlocked() || !hasStageVideo()) return {questions: [], answeredIds: new Set(), answersByQuestionId: new Map()};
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

  function startCheckpoint(){
    if(!isTeacher&&selected?.definition_revision&&!participationBlocked())
      void storage.studentResponseStore?.markStarted({assignment_id:selected.id,class_id:selected.class_id,
        assignment_version:selected.definition_revision}).catch(error=>say(error.message));
  }
  $('[data-quiz-checkpoint]').oninput=startCheckpoint;

  function advanceEmbeddedQuizPreview() {
    if (previewQuestions.length) showQuizCheckpoint(previewQuestions.shift());
    else hideQuizCheckpoint();
  }

  async function submitCheckpointAnswer() {
    if (embedded) { advanceEmbeddedQuizPreview(); return; }
    if (!activeCheckpoint || checkpointSubmitting || !selected || !isBlobLesson(selected) || participationBlocked()) return;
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
    startCheckpoint();
    checkpointSubmitting = true;
    $('[data-checkpoint-submit]').disabled = true;
    say('Submitting checkpoint answer…');
    try {
      const latest = await readDiscussion(selected,{local:true});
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
          assignment_version: selected.definition_revision,
          expected_student_revision: ownThread?.student_revision || 0,
          client_request_id: crypto.randomUUID(),
          comments: nextComments
        })
      });
      hideQuizCheckpoint();
      await loadComments({local:true});
      say('Checkpoint answered.');
      void player.play().catch(() => {});
    } catch (error) {
      if(selected?.definition_revision&&storage.studentResponseStore){
        await storage.studentResponseStore.keepForReview(selected.id,{kind:'Checkpoint',body:answerText,
          class_id:selected.class_id,assignment_version:selected.definition_revision});
        say('Your checkpoint answer is saved in Saved work. Contact your teacher before retrying.',true);
      }else say(error.message, true);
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
  const updatePlayback = () => updateStudioPlayback($, player);

  function effectiveStageDuration() {
    if (Number.isFinite(player.duration) && player.duration > 0) return player.duration;
    const seekableEnd = player.seekable?.length ? player.seekable.end(player.seekable.length - 1) : 0;
    if (Number.isFinite(seekableEnd) && seekableEnd > 0) return seekableEnd;
    return Number(selected?.duration) || 0;
  }
  function updateTimeline() {
    if (destroyed) return;
    const duration = effectiveStageDuration();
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
    updateStudioTimeline($, player, range, duration);
    updatePlayback();
    $('[data-composer-timestamp]').hidden = !composerHasVideo();
    $('[data-capture]').textContent = `Capture ${time(draft()?.captured ? draft().timestamp : player.currentTime)}`;
    $('[data-captured]').textContent = draft()?.captured ? 'Timestamp captured' : '';
    const attached = draft()?.file;
    const options=composerOptions();
    const emptyDraft = (!draft()?.body.trim() && !attached) || !composerEditor.isValid() || !draftAllowed(draft(),options) || (draft()?.instruction&&instructionsLocked());
    composerEditor.element.hidden=!options.text;
    clearRestrictedText.hidden=options.text||!draftHasText(draft())||posting||Boolean(selected&&readPending(selected));
    $('[data-record-feedback]').hidden=$('[data-upload-feedback]').hidden=!options.video;
    $('[data-submit]').disabled = posting || emptyDraft || participationBlocked();
    $('[data-save-draft]').disabled = posting || emptyDraft || !isBlobLesson(selected) || participationBlocked();
    $('[data-save-draft]').hidden = !isBlobLesson(selected);
    const showQuestionComposer = canAuthorQuizCheckpoint();
    questionControls.setVisible(showQuestionComposer);
    $('#unit-comment-body').readOnly = posting || !!(selected && readPending(selected));
    composerEditor.setDisabled(!options.text || posting || !!(selected && readPending(selected)) || participationBlocked());
    $('[data-video-selected]').textContent = attached ? attached.name || 'Recorded video' : '';
    $('[data-preview-feedback]').hidden = !attached;
    $('[data-remove-feedback]').hidden = !attached;
    syncComposerLabels();
    for (const selector of ['[data-record-feedback]', '[data-upload-feedback]', '[data-preview-feedback]', '[data-remove-feedback]']) {
      $(selector).disabled = posting || !!(selected && readPending(selected)) || participationBlocked() || Boolean(draft()?.instruction&&instructionsLocked());
    }
    for (const node of root.querySelectorAll('[data-timestamp]')) {
      node.classList.toggle('active', Math.abs(Number(node.dataset.timestamp) - player.currentTime) < 2);
    }
  }

  function isInstructionAuthoringMode() {
    return Boolean(isTeacher && (composerOpen ? draft()?.instruction : !replyTarget && !focusedComment && usesStudyComments(selected, blobState)));
  }

  const inQuizMode=()=>Boolean(embedded&&selected?.is_assignment&&isQuizMode());
  const feedbackShortcut=()=>String(getFeedbackShortcuts()?.feedback||DEFAULT_KEYS.feedback).toUpperCase();
  function syncFeedbackButton(){
    const stageBtn=$('[data-feedback]');
    if(inQuizMode()){
      stageBtn.hidden=readOnly||!commentVideoId(selected)||!hasStageVideo()||!isInstructionVideo();
      stageBtn.textContent='Add quiz question';
      stageBtn.disabled=!writable()||Boolean(selected?.locked);
      stageBtn.removeAttribute('aria-keyshortcuts');
      stageBtn.setAttribute('aria-controls','studio-evaluation-panel');
      stageBtn.title=selected?.locked?'Assignment is locked after a student has started.':'Add quiz question at the current video time';
      onStageTargetChange?.();
      return;
    }
    stageBtn.hidden=readOnly||!commentVideoId(selected)||Boolean(isTeacher&&focusedComment?.asset_id&&!canEvaluateVideo());
    if(!canEvaluateVideo()){stageBtn.removeAttribute('aria-keyshortcuts');stageBtn.setAttribute('aria-controls','unit-stage-composer');onStageTargetChange?.();return;}
    const label=isInstructionTarget(focusedComment)?'Add timed instruction':'Add feedback';
    const key=document.createElement('kbd');key.textContent=feedbackShortcut();
    stageBtn.replaceChildren(document.createTextNode(label+' '),key);
    stageBtn.setAttribute('aria-keyshortcuts',feedbackShortcut());
    stageBtn.setAttribute('aria-controls','studio-evaluation-panel');
    onStageTargetChange?.();
  }
  function syncComposerLabels() {
    const labels = composerModeLabels({
      isStudyMaterial: isInstructionAuthoringMode(),
      hasVideo: composerHasVideo()
    });
    const stageBtn = $('[data-feedback]');
    const stageLocked=!isTeacher&&(evaluationLocked()||studioParticipationEnd(selected)!==null);
    if (stageBtn && !inQuizMode()) stageBtn.textContent = canEvaluateVideo()? (isInstructionTarget(focusedComment)?'Add timed instruction':'Add feedback') : (stageLocked?'🔒 ':'')+labels.stageButton;
    syncFeedbackButton();
    const heading = $('[data-composer-heading]');
    if (heading) heading.textContent = labels.heading;
    const bodyInput = $('#unit-comment-body');
    if (bodyInput) bodyInput.placeholder = labels.placeholder;
    composerEditor.editor.dataset.placeholder=labels.placeholder;
    const recordBtn = $('[data-record-feedback]');
    if (recordBtn) recordBtn.textContent = labels.recordButton;
    const uploadBtn = $('[data-upload-feedback]');
    if (uploadBtn) uploadBtn.textContent = labels.uploadButton;
    syncParticipationControls();
  }

  function buildPromptComment(item, state, studyComments = []) {
    if (!item) return null;
    const hasDesc = Array.isArray(item.description) ? item.description.length > 0 : Boolean(String(item.description || '').trim());
    const duplicatedInStudy = Boolean(
      item.asset_id &&
      studyComments.some(c => c && !c.parent_comment_id && c.timestamp == null && c.asset_id === item.asset_id && (isTeacher || c.status !== 'draft'))
    );
    const promptAssetId = duplicatedInStudy ? null : (item.asset_id || null);
    const hasVid = Boolean(promptAssetId);
    if (!hasDesc && !hasVid) return null;
    return {
      id: '__prompt__',
      is_prompt: true,
      is_teacher: true,
      author_id: state?.teacher_id || '__teacher__',
      author_name: state?.teacher_name || 'Teacher',
      body: summarizeRichText(item.description, hasVid ? (item.is_assignment ? 'Assignment video prompt' : 'Lesson video') : ''),
      description: item.description,
      asset_id: promptAssetId,
      status: item.publication_state === 'draft' ? 'draft' : 'published',
      timestamp: null,
      created_at: item.starts_at || item.created_at || 0,
      can_delete: false,
      teacher_replies: []
    };
  }

  const canToggleStudyStatus = assignmentLocked =>
    isTeacher && writable() && (!assignmentLocked || (!embedded && usesInstructionSnapshot(selected)));

  function mergeBlobComments(state) {
    const merged = [];
    const seenIds = new Set();
    const assignmentLocked = instructionsLocked(selected,state);
    const studyComments = usesInstructionSnapshot(selected)
      ? (state?.teacher_comments || [])
      : (Array.isArray(selected?.comments) ? selected.comments : []);
    const promptComment = buildPromptComment(selected, state, studyComments);
    if (promptComment) {
      merged.push(promptComment);
      seenIds.add(promptComment.id);
    }
    for (const c of studyComments) {
      if (!c || seenIds.has(c.id)) continue;
      if (!isTeacher && c.status === 'draft') continue;
      seenIds.add(c.id);
      merged.push({
        ...c,
        status: c.status === 'draft' ? 'draft' : 'published',
        author_id: state?.teacher_id || '__teacher__',
        author_name: state?.teacher_name || 'Teacher',
        is_teacher: true,
        is_study_material: true,
        can_delete: isTeacher && writable(),
        can_toggle_status: canToggleStudyStatus(assignmentLocked),
        teacher_replies: []
      });
    }
    if (!usesInstructionSnapshot(selected)) {
      for (const c of state?.teacher_comments || []) {
        if (!c || seenIds.has(c.id)) continue;
        seenIds.add(c.id);
        merged.push({
          ...c,
          status: c.status === 'draft' ? 'draft' : 'published',
          author_id: state.teacher_id,
          author_name: state.teacher_name || 'Teacher',
          is_teacher: true,
          is_study_material: false,
          can_delete: isTeacher,
          can_toggle_status: isTeacher,
          teacher_replies: []
        });
      }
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
          can_delete: !isTeacher && thread.student_id === userId && !evaluationLocked(),
          can_toggle_status: !isTeacher && thread.student_id === userId && !evaluationLocked(),
          teacher_replies: (repliesByTarget.get(c.id) || []).sort((a, b) => (a.created_at || 0) - (b.created_at || 0))
        });
      }
    }
    return merged;
  }

  async function saveUpdatedStudyComments(nextComments) {
    if (!writable() || (embedded && !onSaveLibraryComments)) throw Error('This Studio is read-only.');
    if (usesInstructionSnapshot(selected) && onSaveLibraryComments) {
      const updated = await onSaveLibraryComments(nextComments);
      selected = {...selected, ...(updated?.item || updated || {}), comments: nextComments};
      return;
    }
    const target=selected;
    const saved = await storage.teacherClassStore.saveItemContent(target.class_id, target.id, {comments: nextComments});
    if(selected?.id===target.id&&selected?.class_id===target.class_id)selected = {...selected, comments: saved?.item?.comments || nextComments};
    onItemUpdated?.(saved);
  }

  async function saveUpdatedTeacherComments(nextComments) {
    if (embedded) return saveUpdatedStudyComments(nextComments);
    if (usesInstructionSnapshot(selected) && onSaveLibraryComments) {
      const updated = await onSaveLibraryComments(nextComments);
      selected = {...selected, ...(updated?.item || updated || {}), comments: nextComments};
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
        assignment_version: selected.definition_revision,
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

  // Evaluation is not a comment. Each video has its own original feedback array.
  const isInstructionTarget=target=>Boolean(target?.is_teacher&&target.is_study_material&&!target.is_prompt);
  const canEvaluateVideo=()=>Boolean(writable()&&teacherEvaluation&&isTeacher&&blobState&&isBlobLesson(selected)&&focusedComment?.asset_id&&!focusedComment.is_prompt&&
    (!focusedComment.is_teacher||(!focusedComment.replyStudentId&&!lockedInstruction(focusedComment)&&
    (!isInstructionTarget(focusedComment)||usesInstructionSnapshot(selected)||storage.teacherClassStore?.saveItemContent))));
  function evaluationEntries(target){
    if(!target)return [];
    const thread=blobState?.student_threads?.find(t=>t.student_id===target.author_id);
    const feedback=target.is_teacher?target.feedback||[]:thread?.teacher_evaluations?.find(e=>e.target_comment_id===target.id)?.feedback||[];
    return isTeacher?feedback:publicVideoFeedback(feedback);
  }
  const canViewEvaluation=()=>Boolean(teacherEvaluation&&blobState&&hasStageVideo()&&focusedComment?.asset_id&&
    (canEvaluateVideo()||evaluationEntries(focusedComment).length));
  function openTeacherEvaluation(createNew=false,entryId=null,show=true){
    if(inQuizMode()||!canViewEvaluation()||(createNew&&!canEvaluateVideo()))return false;
    const target=focusedComment,itemId=selected.id,classId=selected.class_id;
    const currentTarget=()=>!destroyed&&selected?.id===itemId&&selected?.class_id===classId&&
      focusedComment?.id===target.id&&focusedComment?.asset_id===target.asset_id;
    const context={
      key:JSON.stringify([classId,itemId,target.id,target.asset_id]),
      title:selected.title,
      canView:()=>currentTarget()&&Boolean(blobState)&&hasStageVideo(),
      canEdit:()=>currentTarget()&&canEvaluateVideo(),
      entries:evaluationEntries(target),
      seek(timestamp){
        if(!currentTarget())return false;
        // An unanswered quiz checkpoint takes precedence over evaluation playback.
        seek(timestamp);
        return !activeCheckpoint&&Math.abs(player.currentTime-timestamp)<.15;
      }
    };
    if(canEvaluateVideo())context.save=async(entry,remove,expectedEntries)=>{
        if(!context.canEdit())throw Error('The selected video changed or is locked.');
        const currentTargetComment=focusedComment;
        const latest=evaluationEntries(currentTargetComment);
        // Never overwrite a refreshed evaluation with a stale draft.
        if(JSON.stringify(latest)!==JSON.stringify(expectedEntries))throw Error('Feedback changed. Reopen the video before saving.');
        const next=latest.filter(e=>e.id!==entry.id);
        if(!remove)next.push(entry);
        next.sort((a,b)=>a.start-b.start);
        if(isInstructionTarget(currentTargetComment)){
          const current=usesInstructionSnapshot(selected)?blobState.teacher_comments||[]:selected.comments||[];
          if(!current.some(c=>c.id===target.id))throw Error('Instruction video not found.');
          await saveUpdatedStudyComments(current.map(c=>c.id===target.id?{...c,feedback:next}:c));
        }else if(currentTargetComment.is_teacher){
          const current=blobState.teacher_comments||[];
          if(!current.some(c=>c.id===target.id))throw Error('Teacher video not found.');
          await saveUpdatedTeacherComments(current.map(c=>c.id===target.id?{...c,feedback:next}:c));
        }else{
          const thread=blobState.student_threads.find(t=>t.student_id===target.author_id);
          if(!thread)throw Error('Student thread not found.');
          await request(`/api/classes-data/lessons/${encodeURIComponent(itemId)}/student-comments/${encodeURIComponent(target.author_id)}/evaluations`,{
            method:'POST',body:JSON.stringify({class_id:classId,expected_teacher_revision:thread.teacher_revision,
              client_request_id:crypto.randomUUID(),evaluation:{target_comment_id:target.id,feedback:next}})
          });
        }
        await loadComments({local:true});
        return next;
    };
    return teacherEvaluation.open(context,{createNew,entryId,show});
  }

  // Editing text reuses the same revision-checked writes as deletion/status changes.
  // Preserve the immutable ID, author, target, timestamp, video and publication state.
  function canEditComment(item){
    return Boolean(item&&!item.asset_id&&!item.is_prompt&&item.comment_kind!=='question'&&!lockedInstruction(item)&&
      (item.can_delete||item.replyStudentId&&isTeacher)&&isBlobLesson(selected)&&
      !participationBlocked()&&commentOptions(selected,storedSubmission(item)).text&&(!item.is_study_material||usesStudyComments(selected,blobState)));
  }
  function editDraftKey(item){
    return 'clipresponse:comment-edit:'+JSON.stringify([userId,selected?.class_id,selected?.id,item.id,item.replyStudentId||null]);
  }
  function getEditDraft(item){
    try{return JSON.parse(localStorage.getItem(editDraftKey(item))||'null');}catch{return null;}
  }
  const fingerprint=item=>JSON.stringify([item?.body||'',item?.rich_text||null]);
  let editingKey=null,activeEditEditor=null;
  function projectedComment(item){
    const local=canEditComment(item)?getEditDraft(item):null;
    return local?.queued&&local.original===fingerprint(item)?{...item,...local.value}:item;
  }
  function findCurrentComment(item){
    if(item.replyStudentId){
      const parent=comments.find(c=>c.author_id===item.replyStudentId&&c.teacher_replies?.some(r=>r.id===item.id));
      const reply=parent?.teacher_replies.find(r=>r.id===item.id);
      return reply?{...reply,is_teacher:true,author_name:blobState?.teacher_name||'Teacher',replyStudentId:item.replyStudentId}:null;
    }
    return comments.find(c=>c.id===item.id)||null;
  }
  async function saveEditedComment(item,value){
    if(!canEditComment(item)||!blobState)throw Error('This comment is no longer editable.');
    const latest=findCurrentComment(item);
    if(!latest||fingerprint(latest)!==fingerprint(item)||!canEditComment(latest))throw Error('The comment changed. Reopen it before saving.');
    const update=list=>{
      if(!list.some(c=>c.id===item.id))throw Error('The comment no longer exists.');
      return list.map(c=>c.id===item.id?{...c,...value}:c);
    };
    if(item.replyStudentId){
      const thread=blobState.student_threads.find(t=>t.student_id===item.replyStudentId);
      if(!thread)throw Error('The student thread is no longer available.');
      await saveUpdatedTeacherReplies(item.replyStudentId,thread,update(thread.teacher_replies||[]));
    }else if(item.is_study_material){
      await saveUpdatedStudyComments(update(usesInstructionSnapshot(selected)?blobState.teacher_comments||[]:selected.comments||[]));
    }else if(item.is_teacher&&isTeacher){
      await saveUpdatedTeacherComments(update(blobState.teacher_comments||[]));
    }else{
      const own=blobState.student_threads.find(t=>t.student_id===userId);
      if(!own||item.author_id!==userId)throw Error('You cannot edit this comment.');
      await saveUpdatedStudentComments(own,update(own.comments||[]));
    }
  }
  function showFocusedCommentText(container,item){
    editingKey=null;
    const projected=projectedComment(item);
    renderCommentRichText(container,projected,{storage,onError:message=>say(message,true)});
    if(projected!==item){const pending=document.createElement('small');pending.textContent='Saved locally · awaiting sync';container.append(pending);}
    const locked=lockedInstruction(item)&&!item.is_prompt&&item.comment_kind!=='question';
    if(!canEditComment(item)&&!locked)return;
    const edit=document.createElement('button');edit.type='button';edit.className='quiet small studio-comment-edit';
    edit.textContent='Edit';edit.disabled=locked;edit.title=locked?instructionLockMessage:'';edit.onclick=()=>openCommentEdit(item);container.prepend(edit);
  }
  // One mounted text surface for every Studio instruction, response and reply.
  // Selection and save policy stay in the controller; rendering/editing use
  // the same rich-text module in teacher and student Studio.
  function renderStageText(item){
    const section=$('[data-focused-text]'), body=$('[data-focused-text-body]');
    const heading=$('[data-focused-text-heading]');
    if(hasStageVideo()||item?.asset_id){
      heading.hidden=true;
      heading.textContent='';
      section.hidden=true;
      body.replaceChildren();
      return false;
    }
    heading.hidden=!item?.is_prompt;
    heading.textContent=item?.is_prompt?(selected?.is_assignment?'Assignment prompt':'Lesson description'):'';
    section.classList.toggle('is-instruction',isStudioInstruction(item,{isAssignment:Boolean(selected?.is_assignment)}));
    section.hidden=!hasStudioText(item);
    if(section.hidden)body.replaceChildren();
    else showFocusedCommentText(body,item);
    return !section.hidden;
  }
  function openCommentEdit(item){
    if(!canEditComment(item))return;
    if(posting)return;
    const targetId=selected.id, key=editDraftKey(item);
    editingKey=key;
    const container=$('[data-focused-text-body]');
    $('[data-focused-text]').hidden=false;
    container.replaceChildren();
    const original=fingerprint(item),local=getEditDraft(item);
    const assignmentVersion=isTeacher?undefined:selected.definition_revision;
    if(local&&local.original!==original)say('This comment changed since the local edit. Review the current version before saving.',true);
    const actions=document.createElement('div');actions.className='studio-rich-comment-toolbar';
    const cancel=document.createElement('button'),save=document.createElement('button');
    cancel.type=save.type='button';cancel.className='quiet small';save.className='primary small';
    cancel.dataset.commentEditCancel='';save.dataset.commentEditSave='';
    cancel.textContent='Cancel';save.textContent='Save changes';
    const editor=createCommentEditor({storage,onError:message=>say(message,true),onPendingChange:isPending=>{
      save.disabled=isPending;save.setAttribute('aria-busy',String(isPending));
      if(isPending)say('Preparing attachments…');
      else if(status.textContent==='Preparing attachments…')say('');
    },onChange:value=>{
      try{localStorage.setItem(key,JSON.stringify({original,value,assignmentVersion}));}
      catch{say('Unable to preserve this edit locally.',true);}
    }});
    activeEditEditor=editor;
    editor.set(local?.original===original?local.value:item);
    cancel.onclick=()=>{editor.cancelPending();if(activeEditEditor===editor)activeEditEditor=null;try{localStorage.removeItem(key);}catch{/* ignore storage removal error */}showFocusedCommentText(container,item);renderComments();};
    save.onclick=async()=>{
      if(posting||selected?.id!==targetId||focusedComment?.id!==item.id||!canEditComment(item))return;
      let value;try{if(!editor.isValid())throw Error('Finish inserting files or correct the formatting first.');value=editor.read();if(!value.body&&!item.asset_id)throw Error('Enter some text.');}
      catch(error){say(error.message,true);return;}
      if(assignmentVersion&&local&&local.assignmentVersion!==assignmentVersion&&
          !confirm('Have you reviewed the current instructions with your teacher and confirmed this edit?'))return;
      const record={original,value,queued:true,assignmentVersion};
      try{localStorage.setItem(key,JSON.stringify(record));}
      catch(error){say('Could not save the edit locally: '+error.message,true);return;}
      if(activeEditEditor===editor)activeEditEditor=null;
      editingKey=null;
      showFocusedCommentText(container,item);renderComments();
      say('Edit saved locally.');
      await synchronizeEditedComment(item,record,key);

    };
    actions.append(cancel,save);container.append(editor.element,actions);editor.editor.focus();
  }
  async function synchronizeEditedComment(item,record,key){
    if(posting||destroyed||!selected||!canEditComment(item)||editingKey===key)return;
    const targetId=selected.id, classId=selected.class_id;
    if(!isTeacher&&selected.definition_revision&&record.assignmentVersion!==selected.definition_revision){
      say('Your edit is saved. Contact your teacher and reopen the edit to review the current instructions.',true);
      return;
    }
    if(record.original!==fingerprint(item)){
      if(fingerprint(record.value)===fingerprint(item)){try{localStorage.removeItem(key);}catch{}}
      else say('A saved local edit conflicts with a newer comment. Reopen the edit to review it.',true);
      return;
    }
    posting=true;updateTimeline();
    try{
      if(navigator.onLine===false)throw Error('Offline');
      await ensureCommentAttachmentsReady(storage,record.value.rich_text);
      if(selected?.id!==targetId||selected?.class_id!==classId||destroyed||storage.user?.id!==userId)
        throw Error('The active item changed.');
      await saveEditedComment(item,record.value);
      try{localStorage.removeItem(key);}catch{}
      if(destroyed||selected?.id!==targetId||selected?.class_id!==classId)return;
      await loadComments({local:true});
      const current=findCurrentComment(item);
      if(focusedComment?.id===item.id&&current&&!editingKey){focusedComment=current;showFocusedCommentText($('[data-focused-text-body]'),current);}
      renderComments();say('Changes saved.');
    }catch(error){
      if(!destroyed&&selected?.id===targetId){
        if(error.status===409)await loadComments({force:true});
        say('Edit saved locally. Waiting to synchronize: '+error.message,true);
      }
    }finally{posting=false;if(!destroyed)updateTimeline();}
  }
  async function retryQueuedEdits({attachmentsOnly=false}={}){
    if(posting||destroyed||navigator.onLine===false||!blobState)return;
    const target=selected?.id;
    for(const item of comments.flatMap(c=>[c,...(c.teacher_replies||[]).map(r=>({...r,is_teacher:true,replyStudentId:c.author_id}))])){
      if(destroyed||selected?.id!==target||posting)return;
      if(!canEditComment(item))continue;
      const record=getEditDraft(item);
      if(record?.queued&&(!attachmentsOnly||commentAttachments(record.value?.rich_text).length))
        await synchronizeEditedComment(item,record,editDraftKey(item));
    }
  }
  function addCommentEditAction(container,item){
    const locked=lockedInstruction(item)&&!item.is_prompt&&item.comment_kind!=='question';
    if(!canEditComment(item)&&!locked)return;
    const button=document.createElement('button');button.type='button';button.className='unit-text-button';
    button.dataset.commentEdit='';
    button.textContent='✎';button.disabled=locked;button.title=locked?instructionLockMessage:'Edit text';button.setAttribute('aria-label','Edit comment text');
    button.onclick=async event=>{event.stopPropagation();await focusCommentOnStage(item);openCommentEdit(item);};
    container.append(button);
  }

  async function deleteBlobComment(item) {
    if (!writable() || !selected || !blobState) return;
    if(lockedInstruction(item)&&!window.confirm('Students have already started this assignment. Delete this instruction for everyone?'))return;
    if (item.is_teacher && isTeacher) {
      if (item.is_study_material) {
        const current = usesInstructionSnapshot(selected) ? (blobState.teacher_comments || []) : (selected.comments || []);
        await saveUpdatedStudyComments(current.filter(c => c.id !== item.id));
      } else {
        await saveUpdatedTeacherComments((blobState.teacher_comments || []).filter(c => c.id !== item.id));
      }
    } else if (!item.is_teacher && !isTeacher && item.author_id === userId) {
      const ownThread = (blobState.student_threads || []).find(t => t.student_id === userId);
      await saveUpdatedStudentComments(ownThread, (ownThread?.comments || []).filter(c => c.id !== item.id));
    }
  }

  const canToggleBlobComment = item => Boolean(writable() && selected && blobState && !lockedInstruction(item));

  async function toggleBlobCommentStatus(item) {
    if (!canToggleBlobComment(item)) return;
    const nextStatus = item.status === 'draft' ? 'published' : 'draft';
    if(!isTeacher&&(participationBlocked()||(nextStatus==='published'&&!storedCommentAllowed(item))))return;
    if (item.is_teacher && isTeacher) {
      if (item.is_study_material) {
        const current = usesInstructionSnapshot(selected) ? (blobState.teacher_comments || []) : (selected.comments || []);
        const next = current.map(c => c.id === item.id ? {...c, status: nextStatus} : c);
        await saveUpdatedStudyComments(next);
      } else {
        const next = (blobState.teacher_comments || []).map(c => c.id === item.id ? {...c, status: nextStatus} : c);
        await saveUpdatedTeacherComments(next);
      }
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
    const evaluationMode=canViewEvaluation();
    $('.unit-timeline').classList.toggle('teacher-evaluation-timeline',evaluationMode);
    range.step=evaluationMode?'0.01':'0.1';
    if(evaluationMode)openTeacherEvaluation(false,null,false);
    else teacherEvaluation?.close(true);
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
        if (!item.is_prompt && !item.parent_comment_id && item.timestamp != null && studentTimedCommentVideo(item,comments,selected)!==undefined) {
          items.push({timestamp: item.timestamp, author_name: item.author_name, body: item.body || 'Video comment'});
        }
      }
    }
    appendStudioMarkers(markers, items, duration, seek);
  }

  function syncAssignmentNotice() {
    const noticeBar = $('[data-assignment-notice]');
    const videoWarning = $('[data-video-warning]');
    const videoWarningList = $('[data-video-warning-list]');
    const showingPrompt = Boolean(selected?.is_assignment && !focusedComment);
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

  function showCommentAuthor(item, grouped=false) {
    return showStudioCommentAuthor(item, {
      isAssignment: Boolean(selected?.is_assignment),
      commentsPrivate: Boolean(selected?.comments_private || blobState?.comments_private),
      isTeacher, grouped, viewerId: userId
    });
  }

  function syncStageAuthor(){
    const author=$('[data-stage-author]');
    author.textContent=studioStageAuthor(focusedComment,Boolean(selected));
    author.hidden=!author.textContent;
    author.title=author.textContent;
  }

  async function focusCommentOnStage(item, studentTimestamp = null) {
    if(teacherEvaluation&&!teacherEvaluation.close())return;
    if (composerOpen && draft()?.standalone) closeComposer();
    editingKey=null;
    focusedComment = item && !item.is_prompt ? item : null;
    pendingStudentSeek = studentTimestamp;
    syncStageAuthor();
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();

    const hasVideo = hasStageVideo();
    const videoNodes = ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($);

    $('[data-composer-timestamp]').hidden = !hasVideo;
    $('[data-capture]').hidden = !hasVideo;
    $('[data-captured]').hidden = !hasVideo;
    syncComposerLabels();

    for (const node of videoNodes) node.hidden = !hasVideo;
    player.hidden = !hasVideo;
    const hasText=renderStageText(focusedComment||buildPromptComment(selected,blobState));
    $('.unit-empty').hidden = Boolean(focusedComment)||hasVideo||hasText;
    if (focusedComment) {
      if (hasVideo) {
        const targetCommentId = focusedComment.id;
        void storage.bindPlayer(player, focusedComment.asset_id, {
          userInitiated: true,
          onError: error => say(error.message, true)
        }).then(() => {
          if (focusedComment?.id === targetCommentId) player.playbackRate = playbackSpeed;
        });
      }
    } else {
      if (selected?.asset_id) {
        const requestedId = selected.id;
        void storage.bindPlayer(player, selected.asset_id, {
          automatic: true, userInitiated: studentTimestamp !== null,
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
    if(canViewEvaluation())openTeacherEvaluation(false,null,Boolean(evaluationEntries(focusedComment).length));
  }

  function jumpToStudentComment(item) {
    const target = studentTimedCommentVideo(item, comments, selected);
    if (target === undefined) { say('The video for this timestamp is no longer available.', true); return; }
    const assetId = target?.asset_id || selected?.asset_id;
    if ((focusedComment?.id || null) === (target?.id || null) &&
        player.readyState >= 1 && player.dataset.mediaAssetId === String(assetId)) {
      seek(Number(item.timestamp));
    } else {
      void focusCommentOnStage(target, Number(item.timestamp));
    }
  }

  function groupedReviewMode(){
    return Boolean(isTeacher&&blobState&&selected?.class_blobs&&!isDraftIsolated&&!usesInstructionSnapshot(selected)&&
      (selected.is_assignment||selected.comments_private||blobState.comments_private));
  }
  async function toggleStudentReview(group){
    if(reviewsSaving.has(group.student_id))return;
    const target=selected, targetState=blobState;
    reviewsSaving.add(group.student_id);renderComments();
    try{
      const result=await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments/${encodeURIComponent(group.student_id)}/review`,{
        method:'POST',body:JSON.stringify({class_id:target.class_id,expected_student_revision:group.student_revision,done:group.reviewed_at==null})
      });
      if(destroyed||selected!==target||blobState!==targetState)return;
      const thread=blobState.student_threads.find(t=>t.student_id===group.student_id);
      if(thread)thread.reviewed_at=result.reviewed_at;
      say('');
    }catch(error){
      if(!destroyed&&selected===target){await loadComments();say(error.message,true);}
    }finally{
      reviewsSaving.delete(group.student_id);
      if(!destroyed&&selected===target)renderComments();
    }
  }
  function appendQuestionBadge(heading, item) {
    if (item.comment_kind !== 'question') return;
    const qBadge = document.createElement('span');
    qBadge.className = 'unit-teacher-badge';
    qBadge.textContent = 'Quiz checkpoint';
    heading.append(qBadge);
    if (!embedded) return;
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'unit-text-button';
    preview.textContent = 'Preview question';
    preview.onclick = event => {
      event.stopPropagation();
      previewQuiz([{prompt: item.question?.prompt || item.body, choices: item.question?.choices || [], at_seconds: item.timestamp || 0}]);
    };
    heading.append(preview);
  }
  function appendEmbeddedInstructionActions(actionsWrap, item, instruction) {
    if (embedded && instruction && writable() && !lockedInstruction(item)) onInstructionAction?.(item, actionsWrap);
  }
  function maybeInsertDiscussionHeading(list, heading, quickBar) {
    if (!embedded) list.insertBefore(heading, quickBar);
  }
  const canDeleteRenderedComment = item => Boolean(item.can_delete && writable());
  const canToggleRenderedComment = item => Boolean(item.can_toggle_status && isBlobLesson(selected) && !lockedInstruction(item));
  function renderComments() {
    stageDownload.sync();
    syncStageAuthor();
    const list = $('[data-comments]');
    const prevScrollTop = list.scrollTop;
    const quickBar = $('[data-quick-bar]');
    quickBar.remove();
    list.replaceChildren();
    list.append(quickBar);
    syncComposerLabels();
    const grouped=groupedReviewMode();
    const groups=grouped?groupStudentReviews(comments,blobState.student_threads):[];
    const counts=grouped?reviewCounts(groups):null;
    const {instructions, discussion} = partitionStudioDiscussion(comments, {isAssignment: Boolean(selected?.is_assignment)});
    const threadOrder = orderDiscussionThreads(discussion);
    const visible = grouped
      ? [...instructions, ...threadOrder.filter(c => c.is_teacher), ...groups.flatMap(g => g.items)]
      : [...instructions, ...threadOrder];
    const instructionIds = new Set(instructions.map(c => c.id));
    const groupBodies=new Map(), groupFooters=new Map();
    const instructionGroup = document.createElement('section');
    instructionGroup.className = 'unit-student-review unit-instruction-group';
    const assignment = Boolean(selected?.is_assignment);
    const collapseKey = instructionCollapseKey(selected);
    let instructionsOpen = embedded || !isTeacher;
    try { const saved=localStorage.getItem(collapseKey);if(saved!==null)instructionsOpen=saved==='false'; } catch {}
    const rememberOpen = open => {
      try { localStorage.setItem(collapseKey, String(!open)); } catch {}
    };
    const instructionBody = document.createElement('div');
    instructionBody.className = 'unit-instruction-body';
    const addInstruction = () => {
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'quiet small unit-add-instruction';
      add.dataset.addInstruction = '';
      add.textContent = '+ Add instruction';
      add.onclick = () => openComposer({standalone:true,instruction:true});
      return add;
    };
    const canAddInstruction = writable() && isTeacher && commentVideoId(selected);
    const fixedAddInstruction = $('[data-fixed-add-instruction]');
    fixedAddInstruction.hidden = true;
    const locked=instructionsLocked();
    fixedAddInstruction.disabled=locked;
    fixedAddInstruction.title=locked?instructionLockMessage:'';
    if (assignment) {
      // The controls live outside the scrolling list and survive list rerenders.
      instructionGroup.id = 'unit-assignment-instructions';
      instructionGroup.append(instructionBody);
      // Keep the fixed add action visible only while instructions are expanded.
      const toggle = $('[data-instructions-toggle]');
      $('[data-instructions-label]').textContent = (locked?'🔒 ':'')+'Teacher instructions · ' + instructions.length;
      toggle.title=locked?instructionLockMessage:'';
      const setOpen = open => {
        instructionsOpen = open;
        instructionGroup.hidden = !open;
        fixedAddInstruction.hidden = !(open && canAddInstruction);
        toggle.setAttribute('aria-expanded', String(open));
        $('[data-instructions-chevron]').textContent = open ? '▾' : '▸';
      };
      setOpen(instructionsOpen);
      toggle.onclick = () => {
        setOpen(!instructionsOpen);
        rememberOpen(instructionsOpen);
      };
      list.prepend(instructionGroup);
      const submissionsHeading = document.createElement('h3');
      submissionsHeading.className = 'unit-submissions-heading';
      submissionsHeading.textContent = isTeacher ? 'Student Submissions' : 'Your responses';
      maybeInsertDiscussionHeading(list, submissionsHeading, quickBar);
    } else {
      const details = document.createElement('details');
      details.open = instructionsOpen;
      details.ontoggle = () => {
        if (details.isConnected) rememberOpen(details.open);
      };
      const summary = document.createElement('summary');
      summary.className = 'unit-instruction-summary';
      summary.textContent = 'Teacher instructions · ' + instructions.length;
      details.append(summary, instructionBody);
      if (canAddInstruction) details.append(addInstruction());
      instructionGroup.append(details);
      list.prepend(instructionGroup);
      const commentsHeading = document.createElement('h3');
      commentsHeading.className = 'unit-submissions-heading';
      commentsHeading.textContent = 'Comments';
      maybeInsertDiscussionHeading(list, commentsHeading, quickBar);
    }
    quickBar.hidden = !commentVideoId(selected) || (isTeacher && (isDraftIsolated || usesInstructionSnapshot(selected)));
    if(grouped){
      const progress=document.createElement('p');progress.className='unit-review-progress';
      progress.textContent=`${counts.remaining} remaining · ${counts.reviewed} reviewed`;
      progress.setAttribute('role','status');list.append(progress);
      onReviewCounts?.(selected,counts);
    }
    if (!discussion.length && !quickBar.hidden) {
      const empty = document.createElement('p');
      empty.className = 'unit-comment-empty';
      empty.textContent = selected?.is_assignment ? 'No student responses yet.' : 'Start the discussion with a text or video comment.';
      list.append(empty);
    }
    for (const item of visible) {
      const article = cloneTemplate('studio-comment-card-template').firstElementChild;
      const isSelected = (item.is_prompt && !focusedComment) || (focusedComment && focusedComment.id === item.id);
      const instruction = instructionIds.has(item.id);
      article.className = `unit-comment${isSelected ? ' selected' : ''}${item.status === 'draft' ? ' is-draft' : ''}${item.is_prompt ? ' is-prompt' : ''}${instruction ? ' is-instruction' : ' is-discussion-comment'}`;
      const detachedTimestamp=item.timestamp!=null&&studentTimedCommentVideo(item,comments,selected)===undefined;
      if (item.timestamp != null && !detachedTimestamp && !focusedComment && selected?.asset_id) article.dataset.timestamp = item.timestamp;

      if (!grouped && item.parent_comment_id && discussion.some(c => c.id === item.parent_comment_id)) article.classList.add('unit-discussion-reply');
      const heading = article.querySelector('header');
      if (showCommentAuthor(item, grouped)) {
        const author = document.createElement('strong');
        author.textContent = item.author_name;
        heading.append(author);
      }
      if (!instruction && item.is_teacher) {
        const badge = document.createElement('span');
        badge.className = 'unit-teacher-badge';
        badge.textContent = 'Teacher';
        heading.append(badge);
      }
      appendQuestionBadge(heading, item);
      if (item.status === 'draft') {
        const draftBadge = document.createElement('span');
        draftBadge.className = 'unit-draft-badge';
        draftBadge.textContent = 'Draft';
        heading.append(draftBadge);
      }
      if (item.timestamp != null && (!item.is_teacher || hasStageVideo())) {
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'unit-comment-time';
        jump.textContent = time(item.timestamp)+(detachedTimestamp?' · detached':'');
        jump.disabled=detachedTimestamp;
        jump.setAttribute('aria-label', `Jump to ${time(item.timestamp)}`);
        jump.onclick = event => {event.stopPropagation(); jumpToStudentComment(item);};
        heading.append(jump);
      }

      const body = article.querySelector('p');
      renderCommentPreview(body,projectedComment(item));
      body.classList.add('studio-comment-preview');

      const footer = article.querySelector('footer');
      const actionsWrap = footer.querySelector('.unit-comment-actions');
      if (item.created_at) {
        const date = document.createElement('time');
        date.dateTime = new Date(item.created_at).toISOString();
        date.title = new Date(item.created_at).toLocaleString();
        date.textContent = formatShortDate(item.created_at);
        footer.prepend(date);
      } else {
        footer.prepend(document.createElement('span'));
      }

      if (isBlobLesson(selected) && !instruction && !item.is_prompt && item.status !== 'draft' &&
          !isDraftIsolated && !usesInstructionSnapshot(selected)) {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'unit-text-button';
        replyBtn.textContent = 'Reply';
        replyBtn.disabled = participationBlocked()||noComments(commentOptions());
        replyBtn.title = participationMessage(selected)||(noComments(commentOptions())?disabledCommentMessage:'');
        replyBtn.onclick = event => {
          event.stopPropagation();
          if(participationBlocked()||noComments(commentOptions()))return;
          replyTarget = isTeacher && !item.is_teacher
            ? {student_id: item.author_id, comment_id: item.id, author_name: item.author_name}
            : null;
          openComposer({focus:true, preserveReply:true, parentId:replyTarget ? null : item.id});
          const entryDraft = draft();
          entryDraft.timestamp = null;
          entryDraft.captured = true;
          entryDraft.resume = false;
          player.pause();
          persistComposerDraft(selected, entryDraft);
          updateReplyBanner();
          updateTimeline();
        };
        actionsWrap.append(replyBtn);
      }

      addCommentEditAction(actionsWrap,item);
      appendEmbeddedInstructionActions(actionsWrap, item, instruction);
      if (canToggleRenderedComment(item)) {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'unit-text-button';
        toggleBtn.textContent = item.status === 'draft' ? 'Publish' : 'To draft';
        if(!isTeacher&&item.status==='draft'&&!storedCommentAllowed(item)){toggleBtn.disabled=true;toggleBtn.title='This comment format has been disabled by the teacher.';}
        toggleBtn.onclick = async event => {
          event.stopPropagation();
          try {
            await toggleBlobCommentStatus(item);
            await loadComments({local:true});
          } catch (error) { say(error.message, true); }
        };
        actionsWrap.append(toggleBtn);
      }

      if (canDeleteRenderedComment(item)) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'unit-text-button';
        remove.dataset.commentDelete = '';
        remove.textContent = 'Delete';
        remove.onclick = async event => {
          event.stopPropagation();
          try {
            if (isBlobLesson(selected)) await deleteBlobComment(item);
            else await request(`${commentPath(selected)}/${encodeURIComponent(item.id)}`, {method: 'DELETE'});
            if (focusedComment?.id === item.id) await focusCommentOnStage(null);
            await loadComments({local:true});
          } catch (error) { say(error.message, true); }
        };
        actionsWrap.append(remove);
      }
      if (!heading.childElementCount) heading.remove();
      if (item.asset_id) {
        const videoTile = createVideoThumbnailTile({
          assetId: item.asset_id,
          storage,
          label: item.is_prompt
            ? (isSelected ? 'Viewing prompt video' : 'Play prompt video')
            : (isSelected ? 'Playing in stage' : 'Play video'),
          timestamp: item.timestamp,
          active: isSelected,
          onClick: event => {
            event.stopPropagation();
            void focusCommentOnStage(item.is_prompt ? null : item);
          }
        });
        article.insertBefore(videoTile, body);
      }
      if (item.asset_id || !String(item.body || '').trim()) body.remove();

      // Clicking any comment card brings its text or video into the middle panel.
      article.tabIndex = 0;
      article.setAttribute('role', 'button');
      article.onclick = () => {
        void focusCommentOnStage(item.is_prompt ? null : item);
      };
      article.onkeydown = event => {
        if (event.target !== article) return;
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
          replyEl.className = `unit-comment unit-teacher-reply is-discussion-comment${reply.status === 'draft' ? ' is-draft' : ''}`;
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
            const replyTile = createVideoThumbnailTile({
              assetId: reply.asset_id,
              storage,
              label: 'Play video reply',
              timestamp: reply.timestamp,
              onClick: event => {
                event.stopPropagation();
                openReplyOverlay({
                  assetId: reply.asset_id,
                  replyId: reply.id,
                  studentId: item.author_id,
                  title: `Video reply from ${blobState?.teacher_name || 'Teacher'}${reply.timestamp != null ? ` · ${time(reply.timestamp)}` : ''}`
                });
              }
            });
            replyEl.append(replyTile);
          }
          if (!reply.asset_id && String(reply.body || '').trim()) {
            const rBody = document.createElement('p');
            renderCommentPreview(rBody,projectedComment({...reply,is_teacher:true,replyStudentId:item.author_id}));
            rBody.classList.add('studio-comment-preview');
            replyEl.append(rBody);
          }
          const focusedReply={...reply,is_teacher:true,author_name:blobState?.teacher_name||'Teacher',replyStudentId:item.author_id};
          if(!reply.asset_id){
            replyEl.tabIndex=0;replyEl.setAttribute('role','button');
            replyEl.onclick=event=>{event.stopPropagation();void focusCommentOnStage(focusedReply);};
            replyEl.onkeydown=event=>{if(event.target===replyEl&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();void focusCommentOnStage(focusedReply);}};
          }
          const rFoot = document.createElement('footer');
          const rDate = document.createElement('time');
          rDate.dateTime = new Date(reply.created_at).toISOString();
          rDate.title = new Date(reply.created_at).toLocaleString();
          rDate.textContent = formatShortDate(reply.created_at);
          rFoot.append(rDate);
          if (isTeacher) {
            const rActions = document.createElement('span');
            rActions.className = 'unit-comment-actions';
            const toggleReply = document.createElement('button');
            toggleReply.type = 'button';
            toggleReply.className = 'unit-text-button';
            toggleReply.textContent = reply.status === 'draft' ? 'Publish' : 'To draft';
            toggleReply.onclick = async event => {
              event.stopPropagation();
              try { await toggleBlobTeacherReplyStatus(item.author_id, reply); await loadComments({local:true}); }
              catch (error) { say(error.message, true); }
            };
            const delReply = document.createElement('button');
            delReply.type = 'button';
            delReply.className = 'unit-text-button';
            delReply.textContent = 'Delete';
            delReply.onclick = async event => {
              event.stopPropagation();
              try { await deleteBlobTeacherReply(item.author_id, reply.id); await loadComments({local:true}); }
              catch (error) { say(error.message, true); }
            };
            addCommentEditAction(rActions,focusedReply);
            rActions.append(toggleReply, delReply);
            rFoot.append(rActions);
          }
          replyEl.append(rFoot);
          repliesBox.append(replyEl);
        }
        article.append(repliesBox);
      }

      if(instructionIds.has(item.id)) instructionBody.append(article);
      else if(grouped&&!item.is_teacher&&!item.is_prompt){
        let section=groupBodies.get(item.author_id);
        if(!section){
          const group=groups.find(g=>g.student_id===item.author_id);
          const reviewed=group.reviewed_at!=null;
          if(reviewed&&!list.querySelector('.unit-reviewed-divider')){
            const divider=document.createElement('h3');divider.className='unit-reviewed-divider';divider.textContent=`Reviewed · ${counts.reviewed}`;list.append(divider);
          }
          section=cloneTemplate('studio-review-group-template').firstElementChild;
          section.classList.toggle('is-reviewed',reviewed);
          const header=section.querySelector('header');
          header.querySelector('strong').textContent=group.student_name;
          header.querySelector('span').textContent=reviewed?'Reviewed':'Pending review';
          const footer=section.querySelector('.unit-review-done');
          footer.textContent=reviewsSaving.has(group.student_id)?'Saving…':reviewed?'Reopen review':'✓ Review done';
          footer.disabled=reviewsSaving.has(group.student_id)||!Number.isSafeInteger(group.student_revision);
          footer.onclick=()=>void toggleStudentReview(group);
          list.append(section);
          groupBodies.set(item.author_id,section);groupFooters.set(item.author_id,footer);
        }
        section.insertBefore(article,groupFooters.get(item.author_id));
      }else list.append(article);


    }

    list.scrollTop = prevScrollTop;
    renderStageMarkers();
    updateTimeline();
  }

  function resetStageToPrompt(notice = '') {
    teacherEvaluation?.close?.(true);
    focusedComment = null;
    pendingStudentSeek = null;
    editingKey = null;
    syncStageAuthor();
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();
    const hasVideo = Boolean(selected?.asset_id);
    for (const node of ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($)) {
      node.hidden = !hasVideo;
    }
    player.hidden = !hasVideo;
    $('[data-composer-timestamp]').hidden = !hasVideo;
    $('[data-capture]').hidden = !hasVideo;
    $('[data-captured]').hidden = !hasVideo;
    syncComposerLabels();
    const hasText = renderStageText(buildPromptComment(selected, blobState));
    $('.unit-empty').hidden = hasVideo || hasText;
    if (hasVideo && selected?.asset_id) {
      const requestedId = selected.id;
      void storage.bindPlayer(player, selected.asset_id, {
        automatic: true,
        onError: error => say(error.message, true)
      }).then(() => {
        if (selected?.id === requestedId && !focusedComment) player.playbackRate = playbackSpeed;
      });
    }
    syncAssignmentNotice();
    updateReplyBanner();
    if (notice) say(notice);
  }

  const canRetryQueuedEdits = () => !posting && !evaluationLocked() && writable();

  async function selectInitialEmbeddedComment() {
    if (!embedded || initialSelection) return;
    initialSelection = true;
    if (!focusedComment && !selected.asset_id && !selected.description?.length && comments.length) {
      await focusCommentOnStage(comments[0]);
    }
  }

  async function loadComments({local=false,force=false,silent=false,manifest=null}={}) {
    const id = commentVideoId(selected), selectedId = selected?.id, sequence = ++requestId;
    if (!id) return {changed:false};
    if (!silent) say('Loading comments…');
    try {
      if (isBlobLesson(selected)) {
        let result, changed = true;
        if (usesInstructionSnapshot(selected)) {
          result = {teacher_comments: selected.comments || [], teacher_revision: 0, student_threads: [], comments_private: Boolean(selected.is_assignment)};
        } else if (isDraftIsolated) {
          result = {teacher_comments: [], teacher_revision: 0, student_threads: [], comments_private: Boolean(selected.is_assignment || selected.comments_private)};
        } else {
          ({state: result, changed} = await syncDiscussion(selected,{local,force,manifest}));
        }
        if (destroyed || sequence !== requestId || selected?.id !== selectedId) return {changed:false};
        if (silent && !changed && blobState) return {changed:false};
        const prevLocked = evaluationLocked();
        blobState = result;
        comments = mergeBlobComments(result);
        let statusNotice = '';
        if (focusedComment) {
          const prevFocused = focusedComment;
          const nextFocused = findCurrentComment(prevFocused);
          if (!nextFocused) {
            statusNotice = 'The comment you were viewing is no longer available.';
            resetStageToPrompt(statusNotice);
          } else {
            focusedComment = nextFocused;
            syncStageAuthor();
            const prevAssetId = prevFocused.asset_id || null;
            const nextAssetId = nextFocused.asset_id || null;
            const hasVideo = hasStageVideo();
            if (prevAssetId !== nextAssetId || (nextAssetId && player.dataset.mediaAssetId !== String(nextAssetId))) {
              clearMediaPlayer(player);
              player.pause();
              player.removeAttribute('src');
              player.load();
              for (const node of ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($)) {
                node.hidden = !hasVideo;
              }
              player.hidden = !hasVideo;
              $('[data-composer-timestamp]').hidden = !hasVideo;
              $('[data-capture]').hidden = !hasVideo;
              $('[data-captured]').hidden = !hasVideo;
              syncComposerLabels();
              if (nextAssetId) {
                const targetCommentId = nextFocused.id;
                void storage.bindPlayer(player, nextAssetId, {
                  userInitiated: true,
                  onError: error => say(error.message, true)
                }).then(() => {
                  if (focusedComment?.id === targetCommentId) player.playbackRate = playbackSpeed;
                });
              }
            }
            if (!editingKey) {
              const hasText = renderStageText(nextFocused);
              $('.unit-empty').hidden = Boolean(focusedComment) || hasVideo || hasText;
            }
          }
        } else if (!editingKey) {
          const hasText = renderStageText(buildPromptComment(selected, blobState));
          $('.unit-empty').hidden = hasStageVideo() || hasText;
        }
        if (activeReplyOverlay?.replyId && overlay && !overlay.hidden) {
          const stillExists = comments.some(c =>
            (!activeReplyOverlay.studentId || c.author_id === activeReplyOverlay.studentId) &&
            Array.isArray(c.teacher_replies) &&
            c.teacher_replies.some(r => r.id === activeReplyOverlay.replyId && (r.asset_id || null) === (activeReplyOverlay.assetId || null))
          );
          if (!stillExists) {
            closeReplyOverlay();
            statusNotice ||= 'This video reply is no longer available.';
          }
        }
        if (!prevLocked && evaluationLocked()) {
          if (composerOpen && !hasUnsavedComposerDraft(draft())) closeComposer();
          statusNotice ||= evaluationLockMessage;
        }
        renderComments();
        updateTimeline();
        syncParticipationControls();
        if (statusNotice) say(statusNotice);
        else if (!silent) say('');
        if (canRetryQueuedEdits()) void retryQueuedEdits();
        await selectInitialEmbeddedComment();
        return {changed:true};
      }
      const result = await request(commentPath(selected));
      if (destroyed || sequence !== requestId || selected?.id !== selectedId) return {changed:false};
      const promptComment = buildPromptComment(selected, null);
      comments = promptComment ? [promptComment, ...result.comments] : result.comments;
      renderComments();
      if (!silent) say('');
      return {changed:true};
    } catch (error) {
      if (sequence === requestId) {
        if(error.cacheInvalidated||[401,403,404].includes(error.status)){blobState=null;comments=[];focusedComment=null;closeReplyOverlay();clearMediaPlayer(player);player.pause();player.removeAttribute('src');player.load();renderComments();say(error.message, true);}
        else if (!silent) say(error.message, true);
      }
      return {changed:false,error};
    }
  }

  const updateHeaderMeta = item => {
    const eyebrow = $('[data-eyebrow]');
    const isDraft = item?.publication_state === 'draft';
    eyebrow.textContent = `${item?.is_assignment ? 'ASSIGNMENT' : 'LESSON'}${isDraft ? ' · DRAFT' : ''}`;
    eyebrow.classList.toggle('is-draft', isDraft);
  };

  function restoreSavedDraftFor(next) {
    if (readOnly || !next || commentDrafts.has(draftKey(next))) return;
    const savedDraft = loadComposerDraft(localStorage, userId, commentVideoId(next));
    if (!savedDraft) return;
    commentDrafts.set(draftKey(next), {
      assignmentVersion: savedDraft.assignmentVersion,
      body: savedDraft.body || '',
      rich_text: savedDraft.rich_text,
      timestamp: savedDraft.timestamp ?? 0,
      standalone: Boolean(savedDraft.standalone),
      instruction: savedDraft.instruction,
      parentId: savedDraft.parentId || null,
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

  async function choose(next) {
    if (initialized && selected?.id === next?.id) return;
    if(teacherEvaluation&&!teacherEvaluation.close())return;
    initialized = true;
    ++requestId;
    closeReplyOverlay();
    closeComposer();
    focusedComment = null;
    pendingStudentSeek = null;
    editingKey=null;
    replyTarget = null;
    videoWarningDismissed = false;
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();
    selected = next;
    syncStageAuthor();
    scheduleParticipationRefresh();
    comments = [];
    blobState=null;
    updateHeaderMeta(next);
    const assignmentDiscussion = Boolean(next?.is_assignment);
    $('[data-discussion-heading]').hidden = embedded || assignmentDiscussion;
    if (embedded) $('[data-refresh]').hidden = true;
    $('[data-assignment-instructions-heading]').hidden = !assignmentDiscussion;
    $('.unit-comments-header').classList.toggle('assignment-instructions-header', assignmentDiscussion);
    $('[data-panel-side-toggle]').hidden = !root.closest('.workspace')?.classList.contains('teacher-right-navigation');
    const displayTitle = next?.title || (next?.is_assignment ? 'Choose an assignment' : 'Choose a lesson');
    $('[data-title]').textContent = displayTitle;
    $('[data-title]').title = displayTitle;

    const hasVideo = !!next?.asset_id, canComment = !!commentVideoId(next);
    $('[data-composer-timestamp]').hidden = !hasVideo;
    $('[data-capture]').hidden = !hasVideo;
    $('[data-captured]').hidden = !hasVideo;
    $('[data-composer-heading]').textContent = hasVideo ? 'Add a timestamped comment' : 'Add a comment';

    for(const node of ['.unit-player','.unit-timeline','.unit-controls','.unit-markers'].map($))node.hidden=!hasVideo;
    const hasText=renderStageText(buildPromptComment(next,null));
    $('.unit-comments').hidden = !canComment;
    root.classList.toggle('no-comments', !canComment);
    $('[data-quick-bar]').hidden = !canComment;
    $('[data-feedback]').hidden = !canComment;
    player.hidden = !hasVideo;
    $('.unit-empty').hidden = hasVideo||hasText;
    $('[data-form]').hidden = true;

    const pending = next && readPending(next);
    if (pending) {
      commentDrafts.set(draftKey(next), {...pending, captured: true, file: pending.jobId ? {name: 'Video comment'} : null});
    } else restoreSavedDraftFor(next);
    const entryDraft = draft();
    $('#unit-comment-body').value = entryDraft?.body || '';
    syncComposerEditor();

    const actions = $('[data-actions]');
    actions.replaceChildren();
    if (next) {
      if (isTeacher && isDraftIsolated && onExitDraftMode) {
        const exitDraftBtn = document.createElement('button');
        exitDraftBtn.type = 'button';
        exitDraftBtn.className = 'primary small';
        exitDraftBtn.dataset.exitDraftStudio = '1';
        exitDraftBtn.textContent = 'Return to published classes';
        exitDraftBtn.onclick = () => {
          persistComposerDraft();
          void onExitDraftMode();
        };
        actions.append(exitDraftBtn);
      }
      if (isTeacher && effectiveBackHref) {
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'quiet small';
        backBtn.dataset.backToClasses = '1';
        backBtn.textContent = backLabel;
        backBtn.onclick = () => {
          persistComposerDraft();
          if (typeof onNavigateBack === 'function') {
            onNavigateBack(effectiveBackHref);
          } else {
            const opened = typeof window.open === 'function' ? window.open(effectiveBackHref, '_blank', 'noopener') : null;
            if (!opened) location.assign(effectiveBackHref);
          }
        };
        actions.append(backBtn);
      }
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
  player.addEventListener('loadedmetadata', () => {
    if (player.duration === Infinity) {
      const targetSeek = pendingStudentSeek;
      pendingStudentSeek = null;
      player.addEventListener('durationchange', () => {
        if (targetSeek !== null && player.dataset.mediaAssetId === String(activeStageAssetId())) seek(targetSeek);
        else player.currentTime = 0;
        renderStageMarkers(); updateTimeline();
      }, {once: true});
      player.currentTime = 1e101;
      return;
    }
    if (pendingStudentSeek !== null && player.dataset.mediaAssetId === String(activeStageAssetId())) {
      const timestamp = pendingStudentSeek;
      pendingStudentSeek = null;
      seek(timestamp);
    }
    renderStageMarkers(); updateTimeline();
  });
  player.addEventListener('durationchange', () => { renderStageMarkers(); updateTimeline(); });
  player.addEventListener('play', () => {
    if(currentCheckpoints().questions.length)startCheckpoint();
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
  $('[data-feedback]').onclick = event => {
    if(!writable()||event.currentTarget.disabled)return;
    if(inQuizMode()){onAddQuickQuestion?.();return;}
    if(canEvaluateVideo()){openTeacherEvaluation(true);return;}
    if(isTeacher&&hasStageVideo()&&focusedComment&&!isInstructionVideo()){say('Timed teacher feedback is unavailable for this video.',true);return;}
    openComposer({focus: true, instruction: isTeacher && isInstructionVideo() && usesStudyComments(selected, blobState)});
  };
  attachPlaybackSpeedControls(player, bindStudioTransport($, player, range, seek, {
    initialRate: playbackSpeed,
    onChange: rate => { playbackSpeed = rate; },
    onFullscreenError: error => say(error.message, true)
  }));

  $('[data-fixed-add-instruction]').onclick = () => openComposer({standalone:true,instruction:true});
  function refreshDiscussion() {
    if(destroyed)return;
    void loadComments({force:true});
    const pending = selected && readPending(selected);
    if (pending) void postPending(selected, pending);
  }
  $('[data-refresh]').onclick = () => void refreshWithReleaseCheck(refreshDiscussion);

  $('[data-capture]').onclick = () => {
    const entryDraft = draft();
    if (!entryDraft) return;
    if (entryDraft.standalone) {
      entryDraft.timestamp = null;
      entryDraft.captured = true;
      entryDraft.resume = false;
      persistComposerDraft(selected, entryDraft);
      updateTimeline();
      return;
    }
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

  const isVideoFile = file => Boolean(file && (file.type?.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name || '')));

  const canQueueAutoPublishVideo = target => Boolean(
    isTeacher && target && isBlobLesson(target) &&
    ((embedded && onQueueInstructionVideo) || (!usesInstructionSnapshot(target) && storage.mediaSession?.commentQueueAvailable))
  );
  async function queueAutoPublishCommentFile(file, id, target, entryDraft) {
    if (!composerEditor.isValid()) throw Error('Finish inserting files or correct the formatting first.');
    if (questionControls.isChecked() && commentAttachments(entryDraft.rich_text).length) throw Error('Remove attachments before creating a quiz checkpoint.');
    const record = buildCommentRecord(target, entryDraft, 'published', true);
    const companionText = record.companionText || null;
    const videoRecord = {...record, companionText: null};
    const destination = {id: target.id, class_id: target.class_id, is_assignment: !!target.is_assignment,
      publication_state: target.publication_state, locked: !!target.locked, student_started: !!target.student_started};
    if (companionText) {
      await postPending(target, {
        ...videoRecord,
        commentId: companionText.id,
        requestId: crypto.randomUUID(),
        body: companionText.body,
        ...(Array.isArray(companionText.rich_text) ? {rich_text: companionText.rich_text} : {}),
        commentKind: 'text',
        jobId: null,
        assetId: null,
        localId: null,
        resume: false
      });
    }
    posting = true; updateTimeline();
    try {
      if (embedded) await onQueueInstructionVideo(file, videoRecord);
      else await storage.mediaSession.enqueueComment(file, {target: destination, record: videoRecord, isDraftIsolated});
      if (commentDrafts.get(id)?.commentId === videoRecord.commentId) {
        commentDrafts.delete(id); clearComposerDraft(localStorage, userId, videoRecord.targetId);
      }
      if (!destroyed && selected?.id === target.id) {
        $('#unit-comment-body').value = ''; composerEditor.set({}); replyTarget = null; closeComposer(); updateReplyBanner();
        questionControls.reset();
        say('Video comment saved locally. Synchronizing in background…');
        renderPendingVideoComments(storage.mediaSession.snapshot());
      }
    } finally { posting = false; if (!destroyed) updateTimeline(); }
  }

  async function saveCommentFile(file, id, {autoPublish = false} = {}) {
    if (!writable()) return;
    const entryDraft = commentDrafts.get(id);
    if (!entryDraft) throw new Error('The comment draft is no longer available.');
    const target = selected && draftKey(selected) === id ? selected : null;
    if(!isTeacher&&target&&(!composerOptions().video||participationBlocked()))throw Error('Video comments are unavailable.');
    if(target&&entryDraft.instruction&&instructionsLocked(target))throw Error(instructionLockMessage);
    if (autoPublish && canQueueAutoPublishVideo(target)) {
      await queueAutoPublishCommentFile(file, id, target, entryDraft);
      return;
    }
    const uploadDetails = !target || isBlobLesson(target)
      ? {kind: 'reference', filename: file.name || 'video-feedback.webm'}
      : {kind: 'unit_comment', feedback_video_id: entryDraft.targetId, filename: file.name || 'video-feedback.webm'};
    const saved = await storage.saveVideo(file, uploadDetails);
    entryDraft.file = file;
    entryDraft.localId = saved.id;
    entryDraft.jobId = saved.job_id;
    entryDraft.assetId = null;
    saveComposerDraft(localStorage, userId, entryDraft.targetId, entryDraft, selected && draftKey(selected) === id ? replyTarget : null);
    if (selected && draftKey(selected) === id) {
      updateTimeline();
      if (autoPublish && !posting) submitComposer('published');
    }
  }

  const claimStudentRecordingAttempt = async target => {
    const res = await fetch(`/api/classes-data/student/assignments/${encodeURIComponent(target.id)}/attempts`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        class_id: target.class_id,
        assignment_version: String(target.definition_revision || target.content_revision_id || target.version || 'v1')
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || 'Could not start recording attempt.');
    return data;
  };

  const startCommentRecording = async () => {
    if (!selected || posting || !composerOptions().video || participationBlocked()) return;
    const target = selected;
    const isStudentAssignment = !isTeacher && Boolean(target.is_assignment);
    let effective = {
      continuous_recording: Boolean(target.continuous_recording_only),
      time_limit_seconds: target.extra_time_seconds ?? null,
      max_attempts: target.max_attempts ?? null
    };
    if (isStudentAssignment && target.class_blobs && (effective.max_attempts !== null || effective.time_limit_seconds !== null)) {
      if (navigator.onLine === false) {
        say('Go online to start a limited recording attempt.', true);
        return;
      }
      try {
        const claimed = await claimStudentRecordingAttempt(target);
        if (claimed?.effective_assessment) {
          effective = {
            continuous_recording: Boolean(claimed.effective_assessment.continuous_recording),
            time_limit_seconds: claimed.effective_assessment.timed_recording ? claimed.effective_assessment.time_limit_seconds : null,
            max_attempts: claimed.effective_assessment.max_attempts ?? null
          };
        }
      } catch (error) {
        say(error.message, true);
        return;
      }
    }
    captureForVideo();
    const id = draftKey(target);
    const labels = composerModeLabels({isStudyMaterial: isInstructionAuthoringMode(), hasVideo: composerHasVideo()});
    commentRecordingActive = true;
    void recordStudentSubmission({title: labels.recordTitle,
      continuousRecordingOnly: isStudentAssignment && effective.continuous_recording,
      maxDurationSeconds: isStudentAssignment ? effective.time_limit_seconds : null,
      onClose:()=>{commentRecordingActive=false;},
      onSubmit: file => {
        file.recordingSource = 'recorded';
        return saveCommentFile(file, id, {autoPublish: true});
      }})
      .catch(error => {commentRecordingActive=false;say(error.message, true);});
  };
  $('[data-record-feedback]').onclick = () => { void startCommentRecording(); };
  $('[data-upload-feedback]').onclick = () => {
    if (!selected || posting || !composerOptions().video || participationBlocked()) return;
    if (!isTeacher && selected.is_assignment && selected.continuous_recording_only) {
      say('This assignment requires continuous camera recording. Video uploads are not allowed.', true);
      return;
    }
    captureForVideo();
    $('[data-comment-file]').click();
  };
  $('[data-comment-file]').onchange = event => {
    const file = event.target.files?.[0], id = selected && draftKey(selected);
    event.target.value = '';
    if (!id || !file || posting || !composerOptions().video || participationBlocked()) return;
    if (!isTeacher && selected?.is_assignment && selected.continuous_recording_only) {
      say('This assignment requires continuous camera recording. Video uploads are not allowed.', true);
      return;
    }
    if (!isVideoFile(file)) { say('Choose a video file.', true); return; }
    const labels = composerModeLabels({isStudyMaterial: isInstructionAuthoringMode(), hasVideo: composerHasVideo()});
    openVideoPopup({file, title: labels.previewTitle, onUse: () => saveCommentFile(file, id, {autoPublish: true}), isUploader: true});
  };
  $('[data-preview-feedback]').onclick = () => {
    const localId = draft()?.localId;
    const labels = composerModeLabels({isStudyMaterial: isInstructionAuthoringMode(), hasVideo: composerHasVideo()});
    if (localId) openVideoPopup({file:null,src:null,onUse:null,assetId: localId, storage, title: labels.previewTitle, isUploader: true});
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

  async function loadLatestBlobStateForPost(target) {
    if (usesInstructionSnapshot(target)) return {teacher_comments: selected?.comments || [], teacher_revision: 0, student_threads: []};
    if (isDraftIsolated) return {teacher_comments: [], teacher_revision: 0, student_threads: []};
    return readDiscussion(target, {local: true});
  }
  function assertReplyAllowed(record) {
    if (embedded && record.replyTarget) throw Error('Replies are unavailable here.');
  }

  async function postPending(target, record) {
    if (!target || !record || posting || participationBlocked(target)) return;
    if(!draftAllowed(record,commentOptions(target,Boolean(record.standalone&&!record.parentCommentId)))){say('A saved comment uses a format disabled by the teacher. It has been retained locally.',true);return;}
    if(!isTeacher&&target.definition_revision&&(record.paused||record.assignmentVersion!==target.definition_revision)){
      say('Your saved comment is paused. Contact your teacher and review the latest instructions before posting.',true);
      return;
    }
    const key = draftKey(target), session = storage.mediaSession;
    posting = true; updateTimeline();
    say(record.jobId ? 'Synchronizing video comment… You may continue to another item.' : (record.status === 'draft' ? 'Saving draft…' : 'Posting comment…'));
    let task = postingTasks.get(key);
    if (!task) {
      task = (async () => {
        let assetId = record.assetId || null;
        if (record.jobId && !assetId) {
          let synced;
          try {
            synced = await session.awaitSynced(record.jobId);
          } catch (uploadError) {
            throw Object.assign(uploadError instanceof Error ? uploadError : new Error(String(uploadError)), {uploadFailed: true});
          }
          assetId = synced.asset_id || synced.asset?.id || synced.receipt?.asset_id;
          if (!assetId) throw Object.assign(new Error('The saved video has no server asset.'), {uploadFailed: true});
        }
        if (storage.user?.id !== userId) throw new Error('The active account changed.');
        await ensureCommentAttachmentsReady(storage, record.rich_text || record.companionText?.rich_text);
        if (storage.user?.id !== userId) throw new Error('The active account changed.');
        if (isBlobLesson(target)) {
          const latest = await loadLatestBlobStateForPost(target);
          const createdAt = record.createdAt || Date.now();
          const bodyText = assetId ? '' : String(record.body || '').trim();
          const richTextPayload = !assetId && Array.isArray(record.rich_text) ? {rich_text: record.rich_text} : {};
          const companionText = assetId && record.companionText ? record.companionText : null;
          const appendUnique = (list, items) => {
            const seen = new Set(list.map(c => c.id));
            return [...list, ...items.filter(item => !seen.has(item.id))];
          };
          const statusValue = record.status === 'draft' ? 'draft' : 'published';
          assertReplyAllowed(record);
          if (isTeacher && record.replyTarget) {
            const thread = (latest.student_threads || []).find(t => t.student_id === record.replyTarget.student_id);
            const existingReplies = thread?.teacher_replies || [];
            const addedReplies = [
              ...(companionText ? [{
                id: companionText.id,
                target_comment_id: record.replyTarget.comment_id,
                timestamp: record.timestamp ?? null,
                body: companionText.body,
                ...(Array.isArray(companionText.rich_text) ? {rich_text: companionText.rich_text} : {}),
                asset_id: null,
                status: statusValue,
                created_at: createdAt
              }] : []),
              {
                id: record.commentId,
                target_comment_id: record.replyTarget.comment_id,
                timestamp: record.timestamp ?? null,
                body: bodyText,
                ...richTextPayload,
                asset_id: assetId,
                status: statusValue,
                created_at: createdAt
              }
            ];
            const nextReplies = appendUnique(existingReplies, addedReplies);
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
            if(record.instruction&&instructionsLocked(target,latest))throw new Error(instructionLockMessage);
            if (record.commentKind === 'question' && (!target.is_assignment || !usesStudyComments(target, latest))) {
              throw new Error('Quiz checkpoints can only be added to unlocked assignment instructions.');
            }
            const addedComments = [
              ...(companionText ? [{
                id: companionText.id,
                timestamp: record.timestamp,
                parent_comment_id: record.parentCommentId || null,
                comment_kind: 'text',
                body: companionText.body,
                ...(Array.isArray(companionText.rich_text) ? {rich_text: companionText.rich_text} : {}),
                asset_id: null,
                status: statusValue,
                created_at: createdAt
              }] : []),
              {
                id: record.commentId,
                timestamp: record.timestamp,
                parent_comment_id: record.parentCommentId || null,
                comment_kind: record.commentKind || (assetId ? 'video' : 'text'),
                ...(record.question ? {question: record.question} : {}),
                body: bodyText,
                ...richTextPayload,
                asset_id: assetId,
                status: statusValue,
                created_at: createdAt
              }
            ];
            if (usesInstructionSnapshot(target)) {
              const existingComments = latest.teacher_comments || [];
              const nextComments = appendUnique(existingComments, addedComments);
              await saveUpdatedTeacherComments(nextComments);
            } else if (record.instruction !== false && usesStudyComments(target, latest)) {
              const existingStudy = Array.isArray(selected?.comments) ? selected.comments : [];
              const nextStudy = appendUnique(existingStudy, addedComments);
              await saveUpdatedStudyComments(nextStudy);
            } else {
              const existingComments = latest.teacher_comments || [];
              const nextComments = appendUnique(existingComments, addedComments.map(entry => ({
                ...entry,
                ...(typeof record.instruction === 'boolean' ? {instruction: record.instruction} : {})
              })));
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
            const addedComments = [
              ...(companionText ? [{
                id: companionText.id,
                timestamp: record.timestamp,
                parent_comment_id: record.parentCommentId || null,
                body: companionText.body,
                ...(Array.isArray(companionText.rich_text) ? {rich_text: companionText.rich_text} : {}),
                asset_id: null,
                status: statusValue,
                created_at: createdAt
              }] : []),
              {
                id: record.commentId,
                timestamp: record.timestamp,
                parent_comment_id: record.parentCommentId || null,
                body: bodyText,
                ...richTextPayload,
                asset_id: assetId,
                status: statusValue,
                created_at: createdAt
              }
            ];
            const nextComments = appendUnique(existingComments, addedComments);
            await request(`/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments`, {
              method: 'POST',
              body: JSON.stringify({
                class_id: target.class_id,
                assignment_version: target.definition_revision,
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
        $('#unit-comment-body').value = '';composerEditor.set({});
        questionControls.reset();
        const showNewInstruction = record.instruction && record.standalone && composerOpen && $('.unit-watch').classList.contains('composer-standalone');
        replyTarget = null;
        updateReplyBanner();
        closeComposer();
        await loadComments({local:true});
        if (showNewInstruction && !destroyed && selected?.id === target.id) {
          try { localStorage.setItem(instructionCollapseKey(selected), 'false'); } catch {}
          const added = comments.find(item => item.id === record.commentId);
          if (added) await focusCommentOnStage(added);
        }
        if (record.resume && hasStageVideo()) await player.play().catch(() => {});
        say(record.status === 'draft' ? 'Draft saved.' : 'Comment published.');
      }
    } catch (error) {
      if(!isTeacher&&target.definition_revision&&[403,409].includes(error?.status)&&
          (error.status===403||error.code==='VERSION_MISMATCH')){
        persistPending(target,{...record,paused:true});
        say('Your comment is saved on this device. Contact your teacher before retrying.',true);
      }else if (error?.uploadFailed) {
        if (!destroyed) say('Video retained on this device. Retry synchronization from Activity, then reopen this item. '+error.message,true);
      } else {
        if (error?.status === 409 && !destroyed && selected?.id === target.id) {
          void loadComments({force: true});
        }
        if (!destroyed) say('Comment saved locally. Refresh to retry: ' + error.message, true);
      }
    } finally {
      posting = false;
      updateTimeline();
    }
  }

  function resolveCommentParentId(entryDraft, effectiveReplyTarget, isQuizQuestion) {
    if (entryDraft.parentId) return entryDraft.parentId;
    if ((!entryDraft.standalone || isQuizQuestion) && !effectiveReplyTarget && focusedComment && !focusedComment.is_prompt && focusedComment.asset_id) {
      return focusedComment.id;
    }
    return null;
  }
  function resolveCommentTimestamp(entryDraft, isQuizQuestion) {
    if (composerHasVideo()) return entryDraft.timestamp;
    return isQuizQuestion ? Math.floor(player.currentTime || 0) : null;
  }
  function buildCommentRecord(target,entryDraft,statusValue,hasNewVideo=false) {
    if (!entryDraft.captured) $('[data-capture]').click();
    const autoReplyTarget = !entryDraft.standalone && !entryDraft.parentId && !entryDraft.instruction && isTeacher && !replyTarget && focusedComment && !focusedComment.is_teacher && !focusedComment.is_prompt
      ? {student_id: focusedComment.author_id, comment_id: focusedComment.id, author_name: focusedComment.author_name}
      : null;
    const effectiveReplyTarget = isTeacher && !entryDraft.standalone ? (replyTarget || autoReplyTarget) : null;
    const isQuizQuestion = Boolean(!effectiveReplyTarget && canAuthorQuizCheckpoint() && questionControls.isChecked());
    const parentCommentId = resolveCommentParentId(entryDraft, effectiveReplyTarget, isQuizQuestion);
    const questionPayload = isQuizQuestion
      ? questionControls.readPayload({
          prompt: entryDraft.body,
          hasAttachments: commentAttachments(entryDraft.rich_text).length > 0,
          isReply: Boolean(effectiveReplyTarget),
          canAuthor: canAuthorQuizCheckpoint()
        })
      : null;

    const isVideoRecord = Boolean(!isQuizQuestion && (hasNewVideo || entryDraft.file || entryDraft.assetId || entryDraft.jobId || entryDraft.localId));
    const companionText = isVideoRecord && draftHasText(entryDraft)
      ? {
          id: crypto.randomUUID(),
          body: String(entryDraft.body || '').trim(),
          ...(isBlobLesson(target) && Array.isArray(entryDraft.rich_text) ? {rich_text: entryDraft.rich_text} : {})
        }
      : null;
    return {
      targetId: commentVideoId(target),
      assignmentVersion:target.definition_revision,
      commentId: entryDraft.commentId,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      body: isVideoRecord ? '' : entryDraft.body,
      ...(!isQuizQuestion&&!isVideoRecord&&isBlobLesson(target)&&Array.isArray(entryDraft.rich_text)?{rich_text:entryDraft.rich_text}:{}),
      ...(companionText ? {companionText} : {}),
      status: statusValue,
      replyTarget: effectiveReplyTarget,
      parentCommentId,
      commentKind: isQuizQuestion ? 'question' : (isVideoRecord ? 'video' : 'text'),
      question: questionPayload,
      standalone: Boolean(entryDraft.standalone),
      instruction: isQuizQuestion || Boolean(entryDraft.instruction),
      timestamp: resolveCommentTimestamp(entryDraft, isQuizQuestion),
      jobId: isVideoRecord ? (entryDraft.jobId || null) : null,
      assetId: isVideoRecord ? (entryDraft.assetId || null) : null,
      localId: isVideoRecord ? (entryDraft.localId || null) : null,
      resume: entryDraft.resume
    };
  }
  const canSubmitComposer = () => Boolean(writable() && (!embedded || composerOpen) && selected && commentVideoId(selected) && !posting && !participationBlocked(selected));

  function submitComposer(statusValue = 'published') {
    if (!canSubmitComposer()) return;
    const target=selected,entryDraft=draft();
    const existing=readPending(target);
    if(!isTeacher&&target.definition_revision&&(existing?.paused||existing&&existing.assignmentVersion!==target.definition_revision||
        entryDraft?.assignmentVersion&&entryDraft.assignmentVersion!==target.definition_revision)){
      if(!confirm('Contact your teacher first. Have you reviewed the current instructions and confirmed you want to post your saved work here?'))return;
      if(existing){
        const retry={...existing,assignmentVersion:target.definition_revision,paused:false,requestId:crypto.randomUUID()};
        persistPending(target,retry);void postPending(target,retry);return;
      }
    }
    if(existing){void postPending(target,existing);return;}
    if(!composerDraftReady(entryDraft))return;
    if(questionControls.isChecked()&&commentAttachments(entryDraft.rich_text).length){say('Remove attachments before creating a quiz checkpoint.',true);return;}
    const record=buildCommentRecord(target,entryDraft,statusValue);
    try { persistPending(target, record); }
    catch (error) { say('Could not save the comment locally: ' + error.message, true); return; }
    void postPending(target, record);
  }
  function composerDraftReady(entryDraft){
    if(entryDraft?.instruction&&instructionsLocked()){say(instructionLockMessage,true);return false;}
    if(composerEditor.hasPending()){say('Files are still being prepared. Finish preparation before saving.',true);return false;}
    return composerEditor.isValid()&&Boolean(entryDraft?.body.trim()||entryDraft?.file)&&draftAllowed(entryDraft,composerOptions());
  }

  const retryPending = () => { if(selected)void loadComments({force:true}); const pending = selected && readPending(selected); if (pending) void postPending(selected, pending); else void retryQueuedEdits(); };
  const retryAttachments=()=>{
    if(posting||destroyed||!selected||navigator.onLine===false)return;
    const pending=readPending(selected);
    if(pending&&commentAttachments(pending.rich_text).length)void postPending(selected,pending);
    else void retryQueuedEdits({attachmentsOnly:true});
  };
  window.addEventListener('still-media-cache-changed',retryAttachments);
  const composerNeedsAttention=()=>{
    const current=draft(),saved=selected&&readPending(selected);
    return composerEditor.hasPending()||(hasUnsavedComposerDraft(current)&&!(saved&&saved.commentId===current?.commentId));
  };
  const postingNeedsAttention=()=>posting&&postingTasks.size===0;
  const onBeforeUnload = event => {
    persistComposerDraft();
    if (
      composerNeedsAttention() ||
      postingNeedsAttention() ||
      checkpointSubmitting ||
      reviewsSaving.size > 0 ||
      commentRecordingActive ||
      teacherEvaluation?.isRecording?.() ||
      teacherEvaluation?.hasPendingWork?.() ||
      editingKey
    ) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('online', retryPending);
  window.addEventListener('beforeunload', onBeforeUnload);
  $('[data-form]').onsubmit = event => { event.preventDefault(); submitComposer('published'); };
  $('[data-save-draft]').onclick = () => submitComposer('draft');

  const pendingPanel=document.createElement('div');
  pendingPanel.className='unit-pending-video-comments';
  $('[data-comments]').after(pendingPanel);
  const seenCompleted=new Set();
  let pendingSignature='';
  function renderPendingVideoComments(snapshot){
    if(destroyed||!isTeacher||!selected)return;
    const relevant=snapshot.jobs.filter(j=>{
      const t=j.commentPublication?.target;
      return t?.id===selected.id&&t.class_id===selected.class_id&&j.status!=='discarded';
    });
    const pending=relevant.filter(j=>j.commentPublication.state!=='synced');
    const workerError=snapshot.error||(!storage.mediaSession.commentQueueAvailable&&pending.length?'Reload to restart background synchronization':null);
    const signature=JSON.stringify([workerError,pending.map(j=>[j.id,j.status,j.error,j.commentPublication.state,j.commentPublication.error])]);
    if(signature!==pendingSignature){
      pendingSignature=signature;pendingPanel.replaceChildren();
      for(const job of pending){
        const publication=job.commentPublication,record=publication.record;
        const tile=document.createElement('article');tile.className='unit-comment';
        const label=document.createElement('strong');label.textContent=record.replyTarget?'Pending video reply':'Pending video comment';
        const body=document.createElement('p');body.textContent=record.body||'Video comment';
        const statusLabel=document.createElement('small');
        const failed=!!workerError||publication.state==='failed'||job.status==='failed';
        statusLabel.textContent=failed?'Synchronization needs attention: '+(workerError||publication.error||job.error||'Retry'):
          job.status==='synced'?'Publishing comment…':'Synchronizing video…';
        const play=document.createElement('button');play.type='button';play.className='quiet small';play.textContent='Play local video';
        play.onclick=()=>openVideoPopup({file:null,src:null,onUse:null,assetId:'local:'+job.mediaId,storage,title:'Pending video comment'});
        tile.append(label,body,statusLabel,play);
        if(failed){const retry=document.createElement('button');retry.type='button';retry.className='quiet small';retry.textContent='Retry';retry.onclick=()=>void storage.mediaSession.retryComment(job.id).catch(e=>say(e.message,true));tile.append(retry);}
        pendingPanel.append(tile);
      }
    }
    for(const job of relevant){
      if(job.commentPublication.state!=='synced'||seenCompleted.has(job.id))continue;
      seenCompleted.add(job.id);
      if(!job.commentResult)continue;
      if(job.commentResult.item){selected={...selected,comments:job.commentResult.item.comments};}
      void loadComments({local:true});
    }
  }
  function shouldRefocusReplacedComment(nextFocused) {
    if (focusedComment.asset_id === nextFocused.asset_id) return false;
    void focusCommentOnStage(nextFocused);
    return true;
  }
  function updateFocusedCommentOnEntry(nextFocused) {
    if (!nextFocused) {
      resetStageToPrompt('The comment you were viewing is no longer available.');
      return false;
    }
    if (shouldRefocusReplacedComment(nextFocused)) return true;
    focusedComment = nextFocused;
    syncStageAuthor();
    if (!editingKey) {
      const hasText = renderStageText(nextFocused);
      $('.unit-empty').hidden = Boolean(focusedComment) || hasStageVideo() || hasText;
    }
    return false;
  }
  const {unsubscribeMedia, unsubscribeComments} = subscribeDiscussionUpdates({
    embedded, isTeacher, storage, commentController, renderPendingVideoComments,
    onCommentChange: key => {
      if (!destroyed && selected && isBlobLesson(selected) && !usesInstructionSnapshot(selected) && !isDraftIsolated && commentController.matches(blobCommentsPath(selected), key)) void loadComments({local: true});
    }
  });
  void choose(entry);
  return {
    previewQuiz,
    refresh:refreshDiscussion,
    refreshShortcutLabels(){syncFeedbackButton();syncParticipationControls();},
    hasPendingWork(){
      return Boolean(
        postingNeedsAttention() ||
        checkpointSubmitting ||
        reviewsSaving.size > 0 ||
        commentRecordingActive ||
        teacherEvaluation?.isRecording?.() ||
        teacherEvaluation?.hasPendingWork?.() ||
        editingKey ||
        (composerOpen && composerNeedsAttention())
      );
    },
    updateEntry(next) {
      if (destroyed || !next || next.id !== selected?.id || next.class_id !== selected?.class_id) return false;
      if (Boolean(next.is_assignment) !== Boolean(selected.is_assignment)) return false;
      if (Boolean(isBlobLesson(next)) !== Boolean(isBlobLesson(selected))) return false;
      const prevAssetId = selected.asset_id || null;
      const nextAssetId = next.asset_id || next.video_asset_id || null;
      const nextDescription = next.description !== undefined ? next.description : (next.description_rich ?? selected.description ?? []);
      const privacyChanged = Boolean(next.comments_private) !== Boolean(selected.comments_private);
      const scheduleKey = item => JSON.stringify([item.starts_at,item.ends_at,item.closes_at,item.effective_starts_at,item.release_at,item.schedule_timezone]);
      const scheduleChanged = scheduleKey(next) !== scheduleKey(selected);
      selected = {...selected, ...next, asset_id: nextAssetId, description: nextDescription};
      updateHeaderMeta(selected);
      const displayTitle = selected?.title || (selected?.is_assignment ? 'Choose an assignment' : 'Choose a lesson');
      $('[data-title]').textContent = displayTitle;
      $('[data-title]').title = displayTitle;
      if (!focusedComment) {
        $('[data-composer-heading]').textContent = nextAssetId ? 'Add a timestamped comment' : 'Add a comment';
      }
      if (scheduleChanged) {
        scheduleParticipationRefresh();
        syncAssignmentNotice();
      }
      syncStageAuthor();
      syncParticipationControls();
      if (blobState) {
        if (usesInstructionSnapshot(selected)) {
          blobState = {...blobState, teacher_comments: selected.comments || []};
        }
        comments = mergeBlobComments(blobState);
      } else if (!isBlobLesson(selected)) {
        const promptComment = buildPromptComment(selected, null);
        const nonPrompt = comments.filter(c => !c.is_prompt);
        comments = promptComment ? [promptComment, ...nonPrompt] : nonPrompt;
      }
      if (focusedComment) {
        if (updateFocusedCommentOnEntry(findCurrentComment(focusedComment))) return true;
      } else {
        const hasVideo = hasStageVideo();
        for (const node of ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($)) {
          node.hidden = !hasVideo;
        }
        player.hidden = !hasVideo;
        $('[data-composer-timestamp]').hidden = !hasVideo;
        $('[data-capture]').hidden = !hasVideo;
        $('[data-captured]').hidden = !hasVideo;
        syncComposerLabels();
        const hasText = editingKey ? !$('[data-focused-text]').hidden : renderStageText(buildPromptComment(selected, blobState));
        $('.unit-empty').hidden = hasVideo || hasText;
        if (prevAssetId !== nextAssetId || (nextAssetId && player.dataset.mediaAssetId !== String(nextAssetId))) {
          clearMediaPlayer(player);
          player.pause();
          player.removeAttribute('src');
          player.load();
          if (nextAssetId) {
            storage.records.set(nextAssetId, {
              id: nextAssetId, created_at: selected.created_at || Date.now(),
              archive_expires_at: selected.archive_expires_at || null
            });
            const requestedId = selected.id;
            void storage.bindPlayer(player, nextAssetId, {
              automatic: !embedded,
              userInitiated: embedded,
              onError: error => say(error.message, true)
            }).then(() => {
              if (selected?.id === requestedId && !focusedComment) player.playbackRate = playbackSpeed;
            });
          }
        }
      }
      renderComments();
      updateTimeline();
      if (privacyChanged && isBlobLesson(selected) && !usesInstructionSnapshot(selected) && !isDraftIsolated) {
        void loadComments({silent: true});
      }
      return true;
    },
    updateEntryComments(next) {
      return this.updateEntry(next);
    },
    syncSilent(manifest = null) {
      if (destroyed || !selected || !commentVideoId(selected) || !isBlobLesson(selected) || usesInstructionSnapshot(selected) || isDraftIsolated) {
        return Promise.resolve({changed: false});
      }
      return loadComments({silent: true, manifest});
    },
    isRecording() {
      return Boolean(commentRecordingActive || teacherEvaluation?.isRecording?.());
    },
    getTarget() {
      if (destroyed || !selected || !isBlobLesson(selected) || usesInstructionSnapshot(selected) || isDraftIsolated) return null;
      return {
        classId: selected.class_id,
        itemId: selected.id,
        isPrivate: Boolean(selected.is_assignment || selected.comments_private)
      };
    },
    player,
    evaluationPanel: teacherEvaluation,
    hasInstructionVideo: () => hasStageVideo() && isInstructionVideo(),
    seekTo(seconds) {
      if (destroyed) return;
      seek(seconds);
    },
    syncQuizMode() {
      if (destroyed) return;
      if (inQuizMode()) closeComposer();
      syncComposerLabels();
      updateTimeline();
    },
    destroy() {
      persistComposerDraft();
      composerEditor.cancelPending();
      activeEditEditor?.cancelPending();
      activeEditEditor=null;
      destroyed = true;
      clearTimeout(participationTimer);
      unsubscribeMedia?.();
      unsubscribeComments?.();
      if(!storage.getCommentController&&!posting)commentController?.close();
      teacherEvaluation?.destroy();
      stageDownload.destroy();
      unbindStudioAspect?.();
      closeReplyOverlay();
      clearMediaPlayer(player);
      window.removeEventListener('online', retryPending);
      window.removeEventListener('still-media-cache-changed',retryAttachments);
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

function normalizeDiscussionOptions(options) {
  const defaults = {
    mode: 'evaluation',
    canWrite: () => Boolean(true),
    onInstructionAction: null,
    onSaveLibraryContent: null,
    onSaveLibraryComments: null,
    onQueueInstructionVideo: null,
    fromClasses: false,
    backHref: null,
    backLabel: 'Back to Classes',
    isDraftIsolated: false,
    onExitDraftMode: null,
    onNavigateBack: null,
    onReviewCounts: null,
    chooseFeedbackLibrary: null,
    saveFeedbackLibrary: null,
    getFeedbackShortcuts: () => DEFAULT_KEYS,
    isQuizMode: () => false,
    onAddQuickQuestion: null
  };
  const merged = {...defaults, ...options};
  for (const [key, value] of Object.entries(defaults)) {
    if (merged[key] === undefined) merged[key] = value;
  }
  merged.storage = options.storage ?? (defaultStorage ??= new CloudflareStorage());
  return merged;
}
