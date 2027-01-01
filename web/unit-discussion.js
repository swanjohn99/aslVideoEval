// Studio discussion, authoring, submission, and evaluation coordinator.
// Rebuilt around canonical Comment and Annotation records, centralized studio-policy
// decisions, and approved #studio-discussion-template DOM hooks.
import {studioConnectivity,workspaceFetch} from './studio-connectivity.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {composerModeLabels} from './studio-composer-labels.js';
export {composerModeLabels};
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {createCommentController} from './classes-data/comment-controller.js';
import {clampQuizSeek, nextUnansweredQuestion} from './quiz-core.js';
import {createStudentList} from './studio-evaluation.js';
import {mountTeacherEvaluation} from './teacher-studio-evaluation.js';
import {DEFAULT_KEYS, uid} from './core.js';
import {appendStudioMarkers, time, bindStudioTransport, updateStudioTimeline, updateStudioPlayback} from './studio-transport.js';
import {bindStudioVideoAspect, syncStudioPositionButtons} from './studio-layout.js';
import {clearMediaPlayer} from './media-session.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission, openVideoPopup} from './student-recorder.js';
import {mountLocalVideoDownload} from './video-actions.js';
import {createCommentEditor, renderCommentRichText, renderCommentSidePreview, ensureCommentAttachmentsReady} from './studio-comment-rich-text.js';
import {mountHowToEditDialog} from './studio-how-to-edit.js';
import {
  isStudioInstruction,
  showStudioCommentAuthor,
  studioStageAuthor,
  studioParticipationStart,
  studioParticipationEnd,
  studioParticipationMessage,
  studioResponseButtonLabel,
  studioParticipationNextChange,
  studioCommentOptions,
  studioCommentFormatAllowed,
  isStudentSubmission,
  partitionStudioDiscussion,
  orderDiscussionThreads,
  groupPublicLessonDiscussion
} from './studio-discussion-order.js';
import {summarizeAssignmentNotice} from '../shared/classes-data/instructional-content.js';
import {
  RECORD_SCHEMA_VERSION,
  commentDisplayText,
  convertMsToSeconds,
  convertSecondsToMs,
  createRichTextParagraph,
  hasCanonicalQuizQuestions,
  hasMeaningfulContent,
  hasRichTextContent,
  isCanonicalQuizAssignment,
  nextRecordUpdatedAt,
  resolveVideoPlacement
} from '../shared/classes-data/studio-records.js';
import {computeQuizCorrectness, computeQuizLifecycleState} from '../shared/classes-data/quiz-submission.js';
import {evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';
import {buildAddInstructionPatch} from './studio-authoring-mutations.js';
import {saveComposerDraft, loadComposerDraft, clearComposerDraft, hasUnsavedComposerDraft} from './studio-draft-state.js';
import {
  createTeacherFeedbackStore,
  feedbackScopeKey,
  resolveTeacherFeedbackDeliveryState
} from './teacher-feedback-controller.js';
export {resolveTeacherFeedbackDeliveryState};
import {
  buildStudioRecordOwner,
  acceptStudioVideoMedia,
  forgetPendingVideoAcceptance,
  resolveCommentDeliveryState
} from './classes-data/local-first-sync.js';

export {buildStudioRecordOwner};

export function resolveStudentSubmissionDeliveryState(record, {pendingPatches = [], review = [], online = globalThis.navigator?.onLine !== false} = {}) {
  return resolveCommentDeliveryState(record, {
    pendingItems: pendingPatches,
    reviewItems: review,
    online,
    confirmedState: 'submitted',
    confirmedLabel: 'Submitted successfully',
    failedDetail: 'Could not synchronize this submission.',
    reviewDetail: 'Open Saved work to compare or contact your teacher.'
  });
}

export function resolveLessonCommentDeliveryState(record, {pendingItems = [], reviewItems = [], online = globalThis.navigator?.onLine !== false} = {}) {
  return resolveCommentDeliveryState(record, {
    pendingItems,
    reviewItems,
    online,
    confirmedState: 'posted',
    confirmedLabel: 'Posted',
    failedDetail: 'Could not synchronize this comment.',
    reviewDetail: 'Open Saved work to compare or discard.'
  });
}

function videoAcceptanceOpKey({userId, selected, mode, purpose, editingRecord, intent, capturedMs}) {
  return JSON.stringify([
    String(userId),
    String(selected?.class_id || ''),
    String(selected?.id || ''),
    String(selected?.definition_revision || 'v1'),
    mode,
    purpose,
    editingRecord?.id ? String(editingRecord.id) : '',
    String(intent?.studentId || ''),
    String(intent?.parentId || ''),
    String(intent?.videoInstanceId || ''),
    intent?.videoInstanceId ? (capturedMs ?? 0) : null
  ]);
}

function buildStudentVideoComment({editingRecord, commentId, owner, userId, purpose, videoInstanceId, assetRef, now}) {
  if (editingRecord) {
    return {
      ...editingRecord,
      owner,
      authorId: userId,
      authorRole: 'student',
      content: {richText: [], videos: [{instanceId: videoInstanceId, assetId: assetRef}]},
      updatedAt: nextRecordUpdatedAt(editingRecord, now)
    };
  }
  return {
    id: commentId,
    owner,
    authorId: userId,
    authorRole: 'student',
    purpose,
    content: {richText: [], videos: [{instanceId: videoInstanceId, assetId: assetRef}]},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function buildLessonVideoComment({editingRecord, commentId, owner, userId, isTeacher, videoInstanceId, assetRef, intent, capturedMs, now}) {
  if (editingRecord) {
    return {
      ...editingRecord,
      owner,
      authorId: userId,
      authorRole: isTeacher ? 'teacher' : 'student',
      content: {richText: [], videos: [{instanceId: videoInstanceId, assetId: assetRef}]},
      status: 'published',
      updatedAt: nextRecordUpdatedAt(editingRecord, now)
    };
  }
  return {
    id: commentId,
    owner,
    authorId: userId,
    authorRole: isTeacher ? 'teacher' : 'student',
    purpose: 'discussion',
    content: {richText: [], videos: [{instanceId: videoInstanceId, assetId: assetRef}]},
    status: 'published',
    parentId: intent?.parentId || null,
    videoInstanceId: intent?.videoInstanceId || null,
    timestampMs: intent?.videoInstanceId && capturedMs != null ? capturedMs : null,
    createdAt: now,
    updatedAt: now
  };
}

/** @param {any} args */
async function persistAcceptedStudentSubmission({
  storage,
  selected,
  acceptedOp,
  mode,
  assignmentVersion,
  onBeforeStoreWrite
}) {
  const {mediaId, localRef, jobId, clientRequestId, comment, mediaAttachment, recordingSource, attemptId} = acceptedOp;
  if (typeof onBeforeStoreWrite === 'function') {
    await onBeforeStoreWrite({mediaId, jobId, clientRequestId, comment, localRef, mediaAttachment});
  }
  const store = storage?.studentResponseStore || null;
  if (!store) throw new Error('Local student response storage is unavailable.');
  const storeMethod = mode === 'update' ? store.updateSubmissionComment : store.appendSubmissionComment;
  const receipt = await storeMethod.call(store, {
    assignment_id: selected.id,
    class_id: selected.class_id,
    assignment_version: assignmentVersion,
    comment,
    recordingSource,
    attemptId,
    mediaJobId: jobId,
    mediaAttachment,
    expected_student_revision: acceptedOp.expectedRevision,
    client_request_id: clientRequestId
  });
  return {store, receipt};
}

/** @param {any} [options] */
export async function acceptStudentVideoSubmission(options = {}) {
  const {
    file,
    storage,
    userId,
    selected,
    intent = null,
    capturedMs = null,
    expectedStudentRevision = 0,
    now = Date.now(),
    ids = null,
    onBeforeStoreWrite = null
  } = options;
  if (!file) throw new Error('Select or record a video before submitting.');
  if (!selected?.id || !userId) throw new Error('Assignment context is unavailable.');
  const editingRecord = intent?.editingRecord || null;
  const mode = editingRecord ? 'update' : 'append';
  const purpose = editingRecord ? editingRecord.purpose : 'videoSubmission';
  const assignmentVersion = selected.definition_revision || 'v1';
  const owner = buildStudioRecordOwner(selected, userId);
  const target = {accountId: String(userId), kind: 'student-submission', id: String(selected.id)};
  const destination = {
    kind: 'submission',
    filename: file.name || 'submission.webm',
    assignment_id: String(selected.id),
    class_id: String(selected.class_id || '')
  };
  const opKey = videoAcceptanceOpKey({userId, selected, mode, purpose, editingRecord, intent, capturedMs});
  const acceptedOp = await acceptStudioVideoMedia({
    file,
    storage,
    userId,
    target,
    destination,
    opKey,
    intentType: 'student-submission',
    editingRecord,
    expectedRevision: expectedStudentRevision,
    ids,
    saveLocalContext: {assignment_id: selected.id, class_id: selected.class_id},
    buildComment: ({commentId, videoInstanceId, assetRef}) => buildStudentVideoComment({
      editingRecord,
      commentId,
      owner,
      userId,
      purpose,
      videoInstanceId,
      assetRef,
      now
    }),
    buildStudioIntent: ({clientRequestId, comment, recordingSource, expectedRevision}) => ({
      type: 'student-submission',
      assignment_id: String(selected.id),
      class_id: String(selected.class_id || ''),
      assignment_version: assignmentVersion,
      client_request_id: clientRequestId,
      mode,
      comment,
      recordingSource,
      attemptId: file?.evaluationAttemptId ?? null,
      expected_student_revision: expectedRevision
    })
  });

  const {comment, localRef, mediaId, jobId, clientRequestId, mediaAttachment} = acceptedOp;
  const {store, receipt} = await persistAcceptedStudentSubmission({
    storage, selected, acceptedOp, mode, assignmentVersion, onBeforeStoreWrite
  });
  forgetPendingVideoAcceptance(file, opKey);
  if (typeof store.markStarted === 'function') {
    void store.markStarted({
      assignment_id: selected.id,
      class_id: selected.class_id,
      assignment_version: assignmentVersion
    }).catch(() => {});
  }
  return {comment, localRef, mediaId, jobId, clientRequestId, mediaAttachment, receipt};
}

/** @param {any} args */
function validateLessonVideoCommentContext({file, selected, userId, isTeacher, intent}) {
  if (!file) throw new Error('Select or record a video before posting.');
  if (!selected?.id || !userId) throw new Error('Lesson context is unavailable.');
  const opts = studioCommentOptions(selected, {isTeacher});
  if (!studioCommentFormatAllowed(opts, {video: true, text: false})) {
    throw new Error('Video comments are disabled for this class.');
  }
  if (isTeacher && (!intent?.parentId || !intent?.studentId)) {
    throw Object.assign(
      new Error('Teachers can reply to student comments in Evaluation. Author lesson instructions in Classes or the Library.'),
      {code: 'FORBIDDEN', status: 403}
    );
  }
}

/** @param {any} [options] */
export async function acceptLessonVideoComment(options = {}) {
  const {
    file,
    storage,
    commentController,
    userId,
    isTeacher = false,
    selected,
    intent = null,
    capturedMs = null,
    expectedRevision = 0,
    now = Date.now(),
    ids = null,
    onBeforeStoreWrite = null
  } = options;
  validateLessonVideoCommentContext({file, selected, userId, isTeacher, intent});
  const editingRecord = intent?.editingRecord || null;
  const mode = editingRecord ? 'update' : 'append';
  const scope = isTeacher ? 'replies' : 'student';
  const ownerStudentId = isTeacher ? String(intent.studentId) : String(userId);
  const owner = buildStudioRecordOwner(selected, ownerStudentId);
  const target = {accountId: String(userId), kind: 'lesson-comment', id: String(selected.id)};
  const destination = {
    kind: 'comment',
    filename: file.name || 'comment.webm',
    lesson_id: String(selected.id),
    class_id: String(selected.class_id || '')
  };
  const opKey = videoAcceptanceOpKey({
    userId,
    selected,
    mode,
    purpose: 'discussion',
    editingRecord,
    intent,
    capturedMs
  });
  const acceptedOp = await acceptStudioVideoMedia({
    file,
    storage,
    userId,
    target,
    destination,
    opKey,
    intentType: 'lesson-comment',
    editingRecord,
    expectedRevision,
    ids,
    saveLocalContext: {lesson_id: selected.id, class_id: selected.class_id},
    buildComment: ({commentId, videoInstanceId, assetRef}) => buildLessonVideoComment({
      editingRecord,
      commentId,
      owner,
      userId,
      isTeacher,
      videoInstanceId,
      assetRef,
      intent,
      capturedMs,
      now
    }),
    buildStudioIntent: ({clientRequestId, comment, recordingSource, expectedRevision: expRev}) => ({
      type: 'lesson-comment',
      lesson_id: String(selected.id),
      class_id: String(selected.class_id || ''),
      scope,
      student_id: ownerStudentId,
      isTeacher: Boolean(isTeacher),
      client_request_id: clientRequestId,
      mode,
      comment,
      recordingSource,
      expected_revision: expRev
    })
  });

  const {mediaId, localRef, jobId, clientRequestId, comment, mediaAttachment} = acceptedOp;

  if (typeof onBeforeStoreWrite === 'function') {
    await onBeforeStoreWrite({mediaId, jobId, clientRequestId, comment, localRef, mediaAttachment});
  }

  if (!commentController) {
    throw new Error('Local comment storage is unavailable.');
  }
  const receipt = mode === 'update'
    ? await commentController.updateComment({
        lessonId: selected.id,
        classId: selected.class_id,
        scope,
        studentId: ownerStudentId,
        comment,
        expectedRevision: acceptedOp.expectedRevision,
        clientRequestId,
        mediaJobId: jobId,
        mediaAttachment
      })
    : await commentController.appendComment({
        lessonId: selected.id,
        classId: selected.class_id,
        scope,
        studentId: ownerStudentId,
        comment,
        expectedRevision: acceptedOp.expectedRevision,
        clientRequestId,
        mediaJobId: jobId,
        mediaAttachment
      });
  forgetPendingVideoAcceptance(file, opKey);
  return {comment, localRef, mediaId, jobId, clientRequestId, mediaAttachment, scope, studentId: ownerStudentId, receipt};
}

function requireFeedbackStore(feedbackStore, storage, method) {
  const store = feedbackStore || storage?.getTeacherFeedbackStore?.();
  if (!store?.[method]) throw new Error('Local teacher feedback storage is unavailable.');
  return store;
}

function feedbackMediaTarget(userId, selected, studentId, filename) {
  const scopeKey = feedbackScopeKey(selected.id, studentId);
  return {
    target: {accountId: String(userId), kind: 'teacher-feedback', id: scopeKey},
    destination: {
      kind: 'correction',
      filename: filename || 'feedback.webm',
      assignment_id: String(selected.id),
      class_id: String(selected.class_id || '')
    },
    saveLocalContext: {assignment_id: selected.id, class_id: selected.class_id, student_id: studentId}
  };
}

function buildTimedFeedbackVideoAnnotation({annotation, owner, userId, videoInstanceId, assetRef, filename, now}) {
  return {
    ...structuredClone(annotation),
    owner,
    authorId: userId,
    authorRole: 'teacher',
    purpose: 'timedFeedback',
    status: annotation.status === 'published' ? 'published' : 'draft',
    content: {
      richText: Array.isArray(annotation.content?.richText) ? structuredClone(annotation.content.richText) : [],
      videos: [{instanceId: videoInstanceId, assetId: assetRef, title: filename || 'Teacher response'}]
    },
    updatedAt: nextRecordUpdatedAt(annotation, now)
  };
}

/** @param {any} [args] */
export async function acceptTeacherTimedFeedbackVideo({
  file,
  storage,
  feedbackStore,
  userId,
  selected,
  studentId,
  annotation,
  expectedTeacherRevision = 0,
  now = Date.now(),
  ids = null,
  onBeforeStoreWrite = null
} = {}) {
  if (!file) throw new Error('Select or record a video before attaching timed feedback.');
  if (!selected?.id || !userId || !studentId || !annotation?.id) {
    throw new Error('Timed feedback context is unavailable.');
  }
  const owner = annotation.owner || buildStudioRecordOwner(selected, studentId);
  const {target, destination, saveLocalContext} = feedbackMediaTarget(userId, selected, studentId, file.name);
  const opKey = videoAcceptanceOpKey({
    userId,
    selected,
    mode: 'update',
    purpose: 'timedFeedback',
    editingRecord: annotation,
    intent: {studentId, videoInstanceId: annotation.videoInstanceId},
    capturedMs: annotation.timestampMs ?? 0
  });
  const acceptedOp = await acceptStudioVideoMedia({
    file,
    storage,
    userId,
    target,
    destination,
    opKey,
    intentType: 'teacher-feedback',
    editingRecord: annotation,
    expectedRevision: expectedTeacherRevision,
    ids,
    saveLocalContext,
    buildComment: ({videoInstanceId, assetRef}) => buildTimedFeedbackVideoAnnotation({
      annotation,
      owner,
      userId,
      videoInstanceId,
      assetRef,
      filename: file.name,
      now
    }),
    buildStudioIntent: ({clientRequestId, comment: builtAnnotation, recordingSource, expectedRevision}) => ({
      type: 'teacher-feedback',
      assignment_id: String(selected.id),
      class_id: String(selected.class_id || ''),
      student_id: String(studentId),
      client_request_id: clientRequestId,
      mode: 'update',
      annotation: builtAnnotation,
      publish: false,
      recordingSource,
      expected_teacher_revision: expectedRevision
    })
  });

  const {mediaId, localRef, jobId, clientRequestId, comment: updatedAnnotation, mediaAttachment} = acceptedOp;
  if (typeof onBeforeStoreWrite === 'function') {
    await onBeforeStoreWrite({mediaId, jobId, clientRequestId, annotation: updatedAnnotation, localRef, mediaAttachment});
  }
  const store = requireFeedbackStore(feedbackStore, storage, 'upsertTimedFeedback');
  const receipt = await store.upsertTimedFeedback({
    classId: selected.class_id,
    assignmentId: selected.id,
    studentId,
    annotation: updatedAnnotation,
    publish: false,
    expectedRevision: acceptedOp.expectedRevision,
    clientRequestId,
    mediaJobId: jobId,
    mediaAttachment
  });
  forgetPendingVideoAcceptance(file, opKey);
  return {annotation: updatedAnnotation, localRef, mediaId, jobId, clientRequestId, mediaAttachment, receipt};
}

/** @type {CloudflareStorage | undefined} */
let defaultStorage;
let playbackSpeed = 1;

const formatShortDate = value => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  } catch {
    return new Date(value).toLocaleString();
  }
};

async function apiJson(path, options = {}) {
  const response = await workspaceFetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {'Content-Type': 'application/json', ...(options.headers || {})}
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errObj = body?.error && typeof body.error === 'object' ? body.error : {message: body?.error || 'Request failed.'};
    throw Object.assign(new Error(errObj.message || 'The request could not be completed.'), {
      status: response.status,
      code: errObj.code || body?.code
    });
  }
  return body;
}

export function resolveDiscussionCommentController({storage = null, userId = null, isTeacher = false, request = apiJson, embedded = false} = {}) {
  if (embedded || !userId) return {controller: null, owned: false};
  const role = Boolean(isTeacher);
  const requester = typeof request === 'function' ? request : apiJson;
  if (typeof storage?.getCommentController === 'function' &&
      storage.user?.id != null &&
      String(storage.user.id) === String(userId)) {
    return {
      controller: storage.getCommentController(role, requester),
      owned: false
    };
  }
  return {
    controller: createCommentController({
      accountId: userId,
      isTeacher: role,
      request: requester,
      mediaStorage: storage,
      mediaSession: storage?.mediaSession || null
    }),
    owned: true
  };
}

export function resolveTeacherFeedbackStore({storage = null, userId = null, isTeacher = false, request = apiJson, embedded = false} = {}) {
  if (embedded || !isTeacher || !userId) return {store: null, owned: false};
  const requester = typeof request === 'function' ? request : apiJson;
  if (typeof storage?.getTeacherFeedbackStore === 'function' &&
      storage.user?.id != null &&
      String(storage.user.id) === String(userId)) {
    return {
      store: storage.getTeacherFeedbackStore(requester),
      owned: false
    };
  }
  const store = createTeacherFeedbackStore({
    accountId: userId,
    request: requester,
    mediaStorage: storage,
    mediaSession: storage?.mediaSession || null
  });
  void store.recover().catch(() => {});
  return {store, owned: true};
}

function resolveDefaultDraftStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function composerDraftTargetId(selected, intent, {isTeacher = false} = {}) {
  if (!selected?.id || !intent || intent.editingRecord || intent.purpose === 'videoSubmission') return null;
  const purpose = intent.purpose === 'submission' ? 'writtenSubmission' : (intent.purpose || 'default');
  return JSON.stringify([
    'v2',
    String(selected.class_id || ''),
    String(selected.id),
    isTeacher ? 'teacher' : 'student',
    String(purpose),
    String(intent.studentId || ''),
    String(intent.parentId || ''),
    String(intent.videoInstanceId || '')
  ]);
}

function buildDraftReplyTarget(intent, draft) {
  if ((!intent?.parentId && !intent?.studentId) || !hasUnsavedComposerDraft(draft)) return null;
  return {
    student_id: intent.studentId || null,
    comment_id: intent.parentId || null,
    author_name: intent.targetLabel || ''
  };
}

function buildComposerDraftObject({read, bodyValue, capturedMs, selected, intent, pendingFile}) {
  const richText = Array.isArray(read?.rich_text) ? read.rich_text : [];
  const body = String(read?.body || bodyValue || '');
  const hasTimestamp = Boolean(intent?.videoInstanceId && Number.isFinite(capturedMs));
  return {
    body,
    rich_text: richText,
    ...(selected?.is_assignment ? {assignmentVersion: selected.definition_revision || 'v1'} : {}),
    timestamp: hasTimestamp ? convertMsToSeconds(capturedMs) : 0,
    captured: hasTimestamp,
    parentId: intent?.parentId || null,
    ...(pendingFile ? {file: pendingFile} : {})
  };
}

/** @param {any} [options] */
export function buildComposerDraftPayload(options = {}) {
  const draft = buildComposerDraftObject(options);
  return {draft, replyTarget: buildDraftReplyTarget(options.intent, draft)};
}

export function restoreComposerDraftPayload(saved, {selected = null, intent = null} = {}) {
  if (!saved || typeof saved !== 'object') {
    return {rich_text: [], capturedMs: null, versionMismatch: false, replyTarget: null};
  }
  const richText = Array.isArray(saved.rich_text)
    ? saved.rich_text
    : Array.isArray(saved.richText)
      ? saved.richText
      : createRichTextParagraph(saved.body || '');
  const restoredMs = intent?.videoInstanceId && saved.captured && Number.isFinite(saved.timestamp)
    ? convertSecondsToMs(saved.timestamp)
    : null;
  const versionMismatch = Boolean(
    selected?.is_assignment &&
    saved.assignmentVersion &&
    selected.definition_revision &&
    saved.assignmentVersion !== selected.definition_revision
  );
  return {
    rich_text: richText,
    capturedMs: restoredMs,
    versionMismatch,
    replyTarget: saved.replyTarget || null
  };
}

const GENERIC_VIDEO_TITLES = new Set([
  'video',
  'video comment',
  'video submission',
  'instruction video',
  'video reply',
  'teacher response'
]);

function isMeaningfulVideoTitle(title) {
  const trimmed = String(title || '').trim();
  if (!trimmed) return false;
  return !GENERIC_VIDEO_TITLES.has(trimmed.toLowerCase());
}

function formatVideoDuration(durationMs) {
  const ms = Number(durationMs);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return time(convertMsToSeconds(ms));
}

function createVideoThumbnailThumb({assetId, storage, timestampSec}) {
  const thumb = document.createElement('span');
  thumb.className = 'unit-video-tile-thumb';
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  const localUrl = storage?.thumbnailUrl?.(assetId) || '';
  const applySrc = url => {
    if (!url) { img.hidden = true; return; }
    img.hidden = false;
    img.src = url;
  };
  applySrc(localUrl);
  if (!localUrl && storage?.ensureThumbnail) {
    void storage.ensureThumbnail(assetId).then(url => {
      if (url && img.isConnected) applySrc(url);
    }).catch(() => {});
  }
  const playBadge = document.createElement('span');
  playBadge.className = 'unit-video-tile-play';
  playBadge.setAttribute('aria-hidden', 'true');
  playBadge.textContent = '▶';
  thumb.append(img, playBadge);
  if (timestampSec != null) {
    const tsBadge = document.createElement('span');
    tsBadge.className = 'unit-video-tile-ts';
    tsBadge.textContent = time(timestampSec);
    thumb.append(tsBadge);
  }
  return thumb;
}

function createVideoThumbnailTile({
  assetId,
  storage,
  primaryLabel,
  secondaryTitle = '',
  durationMs = null,
  dateText = '',
  timestampSec = null,
  statusNode = null,
  active = false,
  onClick
}) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = `unit-video-tile${active ? ' is-active' : ''}`;
  const ariaParts = [primaryLabel, secondaryTitle].filter(Boolean);
  tile.setAttribute('aria-label', ariaParts.join(' — ') || 'Video');
  tile.onclick = onClick;

  const thumb = createVideoThumbnailThumb({assetId, storage, timestampSec});

  const info = document.createElement('span');
  info.className = 'unit-video-tile-info';
  const caption = document.createElement('span');
  caption.className = 'unit-video-tile-caption';
  caption.textContent = primaryLabel || 'Video';
  info.append(caption);
  if (secondaryTitle) {
    const subtitle = document.createElement('span');
    subtitle.className = 'unit-video-tile-subtitle';
    subtitle.textContent = secondaryTitle;
    info.append(subtitle);
  }
  const durationText = formatVideoDuration(durationMs);
  if (durationText || dateText || statusNode) {
    const meta = document.createElement('span');
    meta.className = 'unit-video-tile-meta';
    if (durationText) {
      const durEl = document.createElement('span');
      durEl.className = 'unit-video-tile-duration';
      durEl.textContent = durationText;
      meta.append(durEl);
    }
    if (dateText) {
      const dateEl = document.createElement('span');
      dateEl.className = 'unit-comment-time';
      dateEl.textContent = dateText;
      meta.append(dateEl);
    }
    if (statusNode) meta.append(statusNode);
    info.append(meta);
  }
  tile.append(thumb, info);
  return tile;
}

/** @param {any} [options] @returns {any} */
function normalizeDiscussionOptions(options = {}) {
  /** @type {any} */
  const defaults = {
    entry: null,
    isTeacher: false,
    userId: null,
    storage: undefined,
    draftStorage: undefined,
    stageHeaderTarget: null,
    onStageTargetChange: null,
    mode: 'evaluation',
    canWrite: () => true,
    onInstructionAction: null,
    onSaveInstructionRecords: null,
    onQueueInstructionVideo: null,
    onAcceptInstructionVideo: null,
    onAcceptTimedInstructionVideo: null,
    fromClasses: false,
    backHref: null,
    backLabel: 'Back to Classes',
    isDraftIsolated: false,
    onExitDraftMode: null,
    onNavigateBack: null,
    onReviewCounts: null,
    readEditContext: undefined,
    readParticipation: undefined,
    getFeedbackShortcuts: () => DEFAULT_KEYS,
    isQuizMode: () => false
  };
  const merged = {...defaults, ...options};
  for (const [key, value] of Object.entries(defaults)) {
    if (merged[key] === undefined) merged[key] = value;
  }
  merged.storage = options.storage ?? (defaultStorage ??= new CloudflareStorage());
  merged.draftStorage = options.draftStorage ?? resolveDefaultDraftStorage();
  merged.readEditContext = options.readEditContext ?? merged.storage?.readTeacherEditContext?.bind(merged.storage) ?? null;
  merged.readParticipation = options.readParticipation ?? merged.storage?.readAssignmentParticipation?.bind(merged.storage) ?? null;
  return merged;
}

export function mountUnitDiscussion(root, rawOptions = {}) {
  const options = normalizeDiscussionOptions(rawOptions);
  const {
    entry: initialEntry,
    mode,
    canWrite,
    onInstructionAction,
    isTeacher,
    userId,
    storage,
    draftStorage,
    onSaveInstructionRecords,
    onQueueInstructionVideo,
    onAcceptInstructionVideo,
    onAcceptTimedInstructionVideo,
    onReviewCounts,
    readEditContext,
    readParticipation,
    getFeedbackShortcuts,
    stageHeaderTarget = null,
    onStageTargetChange = null
  } = options;

  const embedded = mode === 'edit' || mode === 'read-only';
  const readOnly = mode === 'read-only';

  const tpl = document.getElementById('studio-discussion-template');
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error('Missing #studio-discussion-template.');
  root.replaceChildren(tpl.content.cloneNode(true));

  const $ = selector => root.querySelector(selector);
  const watchEl = $('.unit-watch');
  const player = $('[data-authoring-player]');
  const playerShell = $('.unit-player');
  const range = $('.unit-timeline input[type="range"]');
  const playButton = $('[data-play]');
  const downloadButton = $('[data-download-video]');
  const panelSideToggle = $('[data-panel-side-toggle]');
  const statusEl = $('.unit-status');
  const form = $('[data-form]');
  const bodyInput = $('#unit-comment-body');
  const commentsContainer = $('[data-comments]');
  const feedbackButton = $('[data-feedback]');
  const openComposerButton = $('[data-open-composer]');
  const fixedAddInstructionButton = $('[data-fixed-add-instruction]');
  const howToEditButton = $('[data-how-to-edit]');
  const howToEditDialog = $('[data-how-to-edit-dialog]');
  const instructionsToggle = $('[data-instructions-toggle]');
  const instructionsChevron = $('[data-instructions-chevron]');
  const instructionsHeadingWrap = $('[data-assignment-instructions-heading]');
  const commentsHeadTop = $('.unit-comments-head-top');
  const discussionHeading = $('[data-discussion-heading]');
  const quickBar = $('[data-quick-bar]');
  const replyBanner = $('[data-reply-banner]');
  const replyLabel = $('[data-reply-label]');
  const cancelReplyButton = $('[data-cancel-reply]');
  const closeComposerButton = $('[data-close-composer]');
  const captureButton = $('[data-capture]');
  const capturedLabel = $('[data-captured]');
  const recordButton = $('[data-record-feedback]');
  const uploadButton = $('[data-upload-feedback]');
  const fileInput = $('[data-comment-file]');
  const videoSelectedEl = $('[data-video-selected]');
  const previewButton = $('[data-preview-feedback]');
  const removeVideoButton = $('[data-remove-feedback]');
  const saveDraftButton = $('[data-save-draft]');
  const markersEl = $('[data-markers]');
  const focusedTextSection = $('[data-focused-text]');
  const focusedTextHeading = $('[data-focused-text-heading]');
  const focusedTextBody = $('[data-focused-text-body]');
  const emptyEl = $('.unit-empty');
  const replyOverlay = $('[data-reply-overlay]');
  const overlayVideo = $('[data-overlay-video]');
  const overlayTitle = $('[data-overlay-title]');

  const answeredQuizAnswers = new Map();
  const quizCorrectnessByQuestionId = new Map();
  let submittingQuiz = false;
  let selectedQuizStudentId = null;

  function isCanonicalQuizSelected() {
    if (!selected?.is_assignment) return false;
    return Boolean(
      isCanonicalQuizAssignment(selected) ||
      hasCanonicalQuizQuestions(selected, {publishedOnly: !embedded && !isTeacher}) ||
      instructionAnnotations.some(a => a && a.purpose === 'quizQuestion' && (embedded || isTeacher || a.status === 'published'))
    );
  }

  function isStudentCanonicalQuiz() {
    if (embedded || isTeacher || !selected?.is_assignment) return false;
    return isCanonicalQuizSelected();
  }

  function findFirstPublishedQuizPlacement() {
    const currentHasQuiz = Boolean(
      focusedRecord?.purpose === 'instruction' &&
      focusedVideoInstanceId &&
      instructionAnnotations.some(a => a && a.purpose === 'quizQuestion' && a.status === 'published' && a.videoInstanceId === focusedVideoInstanceId)
    );
    if (currentHasQuiz) return null;
    const firstQuizAnn = instructionAnnotations.find(a => a && a.purpose === 'quizQuestion' && a.status === 'published');
    if (!firstQuizAnn) return null;
    const targetInst = instructionComments.find(c =>
      c?.purpose === 'instruction' &&
      (c.content?.videos || []).some(v => v.instanceId === firstQuizAnn.videoInstanceId)
    );
    const placement = targetInst?.content?.videos?.find(v => v.instanceId === firstQuizAnn.videoInstanceId) || null;
    return targetInst && placement ? {targetInst, placement} : null;
  }

  function selectQuizStudentForReview(studentId) {
    if (!isTeacher || embedded || !selected?.is_assignment) return;
    const nextStudentId = studentId && assignmentResponsesByStudent.has(studentId) ? studentId : null;
    if (nextStudentId === selectedQuizStudentId) return;
    const quizTarget = nextStudentId ? findFirstPublishedQuizPlacement() : null;
    if (quizTarget) {
      if (teacherEvaluation && !teacherEvaluation.close()) return;
      selectedQuizStudentId = nextStudentId;
      loadStageVideo(quizTarget.targetInst, quizTarget.placement, {preserveQuizStudent: true});
      renderComments();
      return;
    }
    if (!syncEvaluationContext({reviewStudentId: nextStudentId})) return;
    selectedQuizStudentId = nextStudentId;
    updateStageHeaderAndText(Boolean(focusedVideoInstanceId));
    renderComments();
  }

  function currentQuizLifecycle() {
    if (!isStudentCanonicalQuiz()) return null;
    const rec = userId ? assignmentResponsesByStudent.get(userId) : null;
    return computeQuizLifecycleState({
      itemOrAnnotations: instructionAnnotations,
      server: rec?.server || null,
      pendingPatches: rec?.pendingPatches || [],
      review: rec?.review || []
    });
  }

  function collectPersistedQuizAnswers() {
    const out = new Map();
    if (!selected?.is_assignment || isTeacher || !userId) return out;
    const rec = assignmentResponsesByStudent.get(userId);
    for (const ans of rec?.server?.submitted_data?.quizAnswers || []) {
      if (ans?.questionId) out.set(ans.questionId, ans);
    }
    for (const pendingItem of rec?.pendingPatches || []) {
      const qa = pendingItem?.patch?.quizAnswer;
      if (qa?.questionId) out.set(qa.questionId, qa);
    }
    return out;
  }

  function syncAnsweredQuizAnswers() {
    answeredQuizAnswers.clear();
    quizCorrectnessByQuestionId.clear();
    for (const [qId, ans] of collectPersistedQuizAnswers()) {
      answeredQuizAnswers.set(qId, ans);
    }
    if (!selected?.is_assignment || isTeacher || !userId) return;
    const rec = assignmentResponsesByStudent.get(userId);
    if (rec?.server?.submitted_at != null && rec?.server?.quiz_correctness && typeof rec.server.quiz_correctness === 'object') {
      for (const [qId, result] of Object.entries(rec.server.quiz_correctness)) {
        if (result && typeof result.isCorrect === 'boolean') {
          quizCorrectnessByQuestionId.set(qId, {isCorrect: result.isCorrect});
        }
      }
    }
  }

  function answeredQuizIdSet() {
    return new Set(answeredQuizAnswers.keys());
  }

  let selected = initialEntry ? structuredClone(initialEntry) : null;
  let destroyed = false;
  let posting = false;
  let recordingActive = false;
  const studentList = createStudentList({
    isTeacher,embedded,
    review:reviewStudent,
    report:error=>say(error.message,true),
    select(row) {
      if (!row.first || composerOpen || posting || recordingActive || teacherEvaluation?.hasPendingWork?.()) return;
      if (focusedRecord?.authorId===row.studentId) return;
      loadStageVideo(row.first,row.first.content?.videos?.[0]||null);
    }
  });
  const evaluation = Boolean(studentList);
  let instructionsExpanded = !evaluation;
  let focusedRecord = null;
  let focusedVideoInstanceId = null;
  let composerOpen = false;
  let composerIntent = null; // { purpose, parentId, studentId, videoInstanceId, timestampMs }
  let pendingFile = null;
  let pendingPreviewUrl = null;
  let capturedMs = null;
  let participationTimer = null;

  // Canonical state buckets (separate storage ownership preserved):
  let instructionComments = [];
  let instructionAnnotations = [];
  let lessonTeacherComments = [];
  let lessonStudentThreads = []; // [{ student_id, student_name, student_revision, teacher_revision, reviewed_at, comments, replies }]
  let lessonTeacherRevision = 0;
  let lessonCommentsPrivate = false;
  let lessonPendingItems = [];
  let lessonReviewItems = [];
  let assignmentResponsesByStudent = new Map(); // studentId -> { server, submittedComments, teacherFeedbackDoc, publishedFeedbackDoc, feedbackServerDoc, feedbackPendingOps, feedbackReview }

  const {store: teacherFeedbackStore, owned: ownsTeacherFeedbackStore} = resolveTeacherFeedbackStore({
    storage,
    userId,
    isTeacher: Boolean(isTeacher),
    request: apiJson,
    embedded
  });

  function applyFeedbackStoreStateToEntry(entry, state) {
    if (!entry || !state) return;
    entry.teacherFeedbackDoc = state.projected;
    entry.feedbackServerDoc = state.serverDoc;
    entry.feedbackPendingOps = state.pending_ops || [];
    entry.feedbackReview = state.review || [];
    if (state.server) {
      entry.server = {
        ...(entry.server || {}),
        teacher_revision: state.teacherRevision,
        published_at: state.publishedAt,
        locked: state.locked,
        ...(state.server.last_teacher_request_id ? {last_teacher_request_id: state.server.last_teacher_request_id} : {})
      };
      if (state.server.published_feedback_data) {
        entry.publishedFeedbackDoc = state.server.published_feedback_data;
      }
    }
  }

  async function syncFeedbackStore(studentId, entry) {
    if (!isTeacher || !selected?.is_assignment || !userId || !entry || !teacherFeedbackStore) return null;
    const state = await teacherFeedbackStore.syncServerState({
      classId: selected.class_id,
      assignmentId: selected.id,
      studentId,
      submission: entry.server,
      canonicalFeedback: entry.teacherFeedbackDoc || {schemaVersion: RECORD_SCHEMA_VERSION, comments: [], annotations: []},
      publishedFeedbackDoc: entry.publishedFeedbackDoc || null,
      teacherRevision: entry.server?.teacher_revision ?? 0,
      lastTeacherRequestId: entry.server?.last_teacher_request_id ?? null,
      publishedAt: entry.server?.published_at ?? null,
      locked: Boolean(entry.server?.locked)
    });
    applyFeedbackStoreStateToEntry(entry, state);
    return state;
  }

  let queuedNotice = null;
  const setStatus = (message, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = message || '';
    statusEl.classList.toggle('error', Boolean(isError));
  };
  const say = (message, isError = false) => {
    queuedNotice = null;
    setStatus(message, isError);
  };

  // The composer receipt only confirms local persistence. Track the actual
  // request(s), not unrelated review entries belonging to the same assignment.
  function applyQueuedNoticeStatus(active, review, matches) {
    if ((review || []).some(matches)) {
      setStatus('Preserved for review. Open Saved work to compare.', true);
      return;
    }
    if (!active.length) {
      // The per-record delivery badge or review notice conveys the outcome.
      say('');
      return;
    }
    if (active.some(item => item.sync_state === 'failed')) {
      setStatus('Synchronization failed. Your work is saved on this device.', true);
    } else if (globalThis.navigator?.onLine === false) {
      setStatus('Saved on this device. Will synchronize when reconnected.');
    } else {
      setStatus(active.some(item => item.sync_state === 'synchronizing')
        ? 'Saved on this device. Synchronizing…'
        : 'Saved on this device. Waiting to synchronize.');
    }
  }

  function refreshQueuedNotice() {
    if (!queuedNotice) return;
    if (queuedNotice.itemId !== selected?.id || queuedNotice.classId !== selected?.class_id) {
      say('');
      return;
    }
    const entry = assignmentResponsesByStudent.get(queuedNotice.studentId || userId);
    const pending = selected?.is_assignment
      ? (isTeacher ? entry?.feedbackPendingOps : entry?.pendingPatches)
      : lessonPendingItems;
    const review = selected?.is_assignment
      ? (isTeacher ? entry?.feedbackReview : entry?.review)
      : lessonReviewItems;
    const matches = item => queuedNotice.requestIds.includes(item.client_request_id);
    applyQueuedNoticeStatus((pending || []).filter(matches), review, matches);
  }

  function sayQueued(receipts, studentId = null) {
    const requestIds = receipts.map(receipt => receipt?.client_request_id).filter(Boolean);
    if (!requestIds.length) {
      say('Saved on this device.');
      return;
    }
    queuedNotice = {itemId: selected?.id, classId: selected?.class_id, studentId, requestIds};
    refreshQueuedNotice();
  }

  const {controller: commentController, owned: ownsCommentController} = resolveDiscussionCommentController({
    storage,
    userId,
    isTeacher: Boolean(isTeacher),
    request: apiJson,
    embedded
  });

  function initComposerEditor() {
    const editor = createCommentEditor({
      storage,
      onChange: () => {
        syncComposerSeparation();
        persistDraft();
      },
      onError: msg => say(msg, true)
    });
    if (bodyInput && editor?.element) {
      bodyInput.hidden = true;
      bodyInput.after(editor.element);
    }
    return editor;
  }

  const composerEditor = initComposerEditor();

  function isAssignmentSubmissionIntent(intent) {
    return intent?.purpose === 'submission' ||
      intent?.purpose === 'writtenSubmission' ||
      intent?.purpose === 'videoSubmission';
  }

  function syncComposerSeparation() {
    if (!composerIntent) return;
    if (isAssignmentSubmissionIntent(composerIntent)) {
      const studentEntry = !isTeacher ? assignmentResponsesByStudent.get(userId) : null;
      const policy = currentPolicy({studentLocked: Boolean(studentEntry?.server?.locked)});
      const recordAllowed = composerIntent.editingRecord?.purpose === 'writtenSubmission'
        ? false
        : policy.can('addVideoSubmission');
      const uploadAllowed = composerIntent.editingRecord?.purpose === 'writtenSubmission'
        ? false
        : policy.can('uploadVideoSubmission');
      if (recordButton) {
        recordButton.disabled = !recordAllowed;
        recordButton.title = recordAllowed ? '' : policy.reason('addVideoSubmission');
      }
      if (uploadButton) {
        uploadButton.disabled = !uploadAllowed;
        uploadButton.title = uploadAllowed ? '' : policy.reason('uploadVideoSubmission');
      }
      return;
    }
    if (recordButton) {
      recordButton.disabled = false;
      recordButton.title = '';
    }
    if (uploadButton) {
      uploadButton.disabled = false;
      uploadButton.title = '';
    }
  }

  function initStageTransport() {
    const download = downloadButton
      ? mountLocalVideoDownload(downloadButton, {
        players: [player],
        getTarget: () => {
          if (!focusedVideoInstanceId || !focusedRecord) return null;
          const placement = focusedRecord.content?.videos?.find(v => v.instanceId === focusedVideoInstanceId);
          return placement ? {player, assetId: placement.assetId, filename: placement.title || 'video.webm'} : null;
        },
        notify: say
      })
      : null;
    const unbindAspect = playerShell ? bindStudioVideoAspect(player, playerShell) : null;
    const abort = new AbortController();
    const speedOpts = range
      ? bindStudioTransport($, player, range, seek, {
        initialRate: playbackSpeed,
        onChange: rate => { playbackSpeed = rate; },
        onFullscreenError: error => say(error.message, true),
        signal: abort.signal
      })
      : {container: $('[data-speed]'), initialRate: playbackSpeed, onChange: rate => { playbackSpeed = rate; }};
    attachPlaybackSpeedControls(player, speedOpts);
    playButton?.addEventListener('click', () => {
      if (player.paused) void player.play().catch(() => {});
      else player.pause();
    }, {signal: abort.signal});
    if (panelSideToggle) {
      panelSideToggle.hidden = !root.closest('.teacher-right-navigation');
    }
    syncStudioPositionButtons(root, root.closest('[data-studio-panel-side]')?.dataset.studioPanelSide || 'right');
    return {stageDownload: download, unbindStudioAspect: unbindAspect, transportAbort: abort};
  }

  const {stageDownload, unbindStudioAspect, transportAbort} = initStageTransport();

  const teacherEvaluation = mountTeacherEvaluation(root, {
    player,
    storage,
    notify: say,
    getShortcuts: getFeedbackShortcuts,
    allowAuthoring: Boolean(isTeacher && !readOnly)
  });

  const howToEdit = mountHowToEditDialog({
    button: howToEditButton,
    dialog: howToEditDialog,
    getContext: () => ({
      accountId: userId || null,
      classId: selected?.class_id || null,
      itemId: selected?.id || null,
      kind: selected?.is_assignment ? 'assignment' : 'lesson',
      item: selected || null
    }),
    readEditContext,
    readParticipation
  });

  function currentOwner(studentId = null) {
    return buildStudioRecordOwner(selected, studentId);
  }

  function currentPolicyMode() {
    if (readOnly) return 'readonly';
    if (embedded) return 'authoring';
    return isTeacher ? 'evaluation' : 'participation';
  }

  function currentAssessmentPolicy() {
    const isAssignment = Boolean(selected?.is_assignment);
    const studentEntry = !isTeacher && isAssignment ? assignmentResponsesByStudent.get(userId) : null;
    const attemptCount = studentEntry
      ? (studentEntry.submittedComments || []).filter(c => c.purpose === 'videoSubmission').length
      : 0;
    return {
      responseMode: selected?.assessment?.response_mode || selected?.response_mode || 'choice',
      maxAttempts: selected?.assessment?.max_attempts ?? selected?.max_attempts ?? null,
      attemptCount,
      continuousRecording: Boolean(selected?.assessment?.continuous_recording || selected?.continuous_recording_only)
    };
  }

  function currentItemPolicy() {
    return {
      isPublished: selected?.publication_state === 'published' || !embedded,
      hasActivityLock: Boolean(selected?.locked || selected?.student_started),
      commentPreferences: {
        allowVideo: selected?.allow_video_comments !== false,
        allowText: selected?.allow_text_comments !== false
      }
    };
  }

  function isCurrentQuizAssignment(isAssignment) {
    return Boolean(isAssignment && (
      isCanonicalQuizAssignment(selected) ||
      hasCanonicalQuizQuestions(selected, {publishedOnly: !embedded && !isTeacher}) ||
      instructionAnnotations.some(a => a && a.purpose === 'quizQuestion' && (embedded || isTeacher || a.status === 'published'))
    ));
  }

  function isStudentQuizSubmitted(quizAssignment) {
    if (embedded || isTeacher || !quizAssignment) return false;
    const quizLifecycle = currentQuizLifecycle();
    return Boolean(quizLifecycle && (quizLifecycle.state === 'submitted' || quizLifecycle.state === 'submitting_local'));
  }

  function currentPolicy({record = focusedRecord, videoInstanceId = focusedVideoInstanceId, studentLocked = false, hasPublishableFeedback = false} = {}) {
    const isAssignment = Boolean(selected?.is_assignment);
    const startBlocked = studioParticipationStart(selected, {isTeacher}) !== null;
    const endBlocked = studioParticipationEnd(selected, {isTeacher}) !== null;
    const writable = Boolean(canWrite?.());
    const quizAssignment = isCurrentQuizAssignment(isAssignment);
    return evaluateStudioPolicy({
      role: isTeacher ? 'teacher' : 'student',
      mode: currentPolicyMode(),
      itemType: isAssignment ? 'assignment' : 'lesson',
      hasAccess: true,
      isOwnerEditable: embedded && !readOnly && writable,
      participationOpen: !startBlocked && !endBlocked,
      discussionOpen: !startBlocked,
      participationReason: studioParticipationMessage(selected, {isTeacher}),
      assignmentLockedForStudent: Boolean(studentLocked),
      ...currentItemPolicy(),
      ...currentAssessmentPolicy(),
      selectedRecord: record,
      selectedVideoInstanceId: videoInstanceId,
      hasPublishableFeedback,
      viewerId: userId,
      readOnly: readOnly || (embedded && !writable),
      isQuizAssignment: quizAssignment,
      isQuizMode: Boolean(options.isQuizMode?.()),
      quizSubmitted: isStudentQuizSubmitted(quizAssignment)
    });
  }

  function allVisibleComments() {
    if (embedded) return instructionComments;
    const list = [...instructionComments, ...lessonTeacherComments];
    if (selected?.is_assignment) {
      for (const entry of assignmentResponsesByStudent.values()) {
        list.push(...(entry.submittedComments || []));
      }
    }
    for (const thread of lessonStudentThreads) {
      list.push(...(thread.comments || []), ...(thread.replies || []));
    }
    return list;
  }

  function activeAnnotationsForVideo(videoInstanceId) {
    if (!videoInstanceId) return [];
    const inst = instructionAnnotations.filter(a => {
      if (a.videoInstanceId !== videoInstanceId) return false;
      if (embedded && selected?.is_assignment) {
        return a.purpose === (options.isQuizMode?.() ? 'quizQuestion' : 'timedInstruction');
      }
      return true;
    });
    if (inst.length || embedded || !selected?.is_assignment) return inst;
    for (const entry of assignmentResponsesByStudent.values()) {
      const fb = isTeacher ? entry.teacherFeedbackDoc : entry.publishedFeedbackDoc;
      const matched = (fb?.annotations || []).filter(a => a.videoInstanceId === videoInstanceId);
      if (matched.length) return matched;
    }
    return [];
  }

  function activeStudentQuizQuestions() {
    if (embedded || isTeacher || !selected?.is_assignment) return [];
    if (focusedRecord?.purpose !== 'instruction' || !focusedVideoInstanceId) return [];
    return instructionAnnotations
      .filter(a => a && a.purpose === 'quizQuestion' && a.status === 'published' && a.videoInstanceId === focusedVideoInstanceId)
      .map(a => ({...a, at_seconds: convertMsToSeconds(a.timestampMs)}))
      .sort((a, b) => a.at_seconds - b.at_seconds || String(a.id).localeCompare(String(b.id)));
  }

  async function submitStudentQuizAnswer(question, quizAnswer) {
    if (!selected || !question) return;
    if (!storage?.studentResponseStore?.submitQuizAnswer) {
      throw new Error('Student response store is unavailable.');
    }
    const version = String(selected.definition_revision || selected.content_revision_id || selected.version || 'v1');
    await storage.studentResponseStore.submitQuizAnswer({
      assignment_id: selected.id,
      class_id: selected.class_id,
      assignment_version: version,
      quizAnswer
    });
    if (destroyed) return;
    answeredQuizAnswers.set(question.id, quizAnswer);
    const freshLocal = await loadStudentAssignmentResponses({localOnly: true});
    if (destroyed) return;
    assignmentResponsesByStudent = freshLocal;
    syncAnsweredQuizAnswers();
    renderComments();
    syncEvaluationContext();
  }

  async function refreshQuizStateAfterSubmit(receipt) {
    const freshLocal = await loadStudentAssignmentResponses({localOnly: true});
    if (destroyed) return;
    assignmentResponsesByStudent = freshLocal;
    syncAnsweredQuizAnswers();
    if (receipt?.client_request_id) sayQueued([receipt], userId);
    renderComments();
    syncEvaluationContext();
  }

  function canSubmitQuizNow() {
    if (submittingQuiz || !selected || embedded || isTeacher) return false;
    const lifecycle = currentQuizLifecycle();
    if (!lifecycle || lifecycle.state !== 'ready_to_submit') return false;
    const studentEntry = assignmentResponsesByStudent.get(userId);
    const policy = currentPolicy({studentLocked: Boolean(studentEntry?.server?.locked)});
    if (!policy.can('submitQuiz')) {
      say(policy.reason('submitQuiz') || 'This quiz cannot be submitted right now.', true);
      return false;
    }
    if (!storage?.studentResponseStore?.submitQuiz) {
      say('Student response store is unavailable.', true);
      return false;
    }
    return true;
  }

  async function submitStudentQuiz() {
    if (!canSubmitQuizNow()) return;
    const version = String(selected.definition_revision || selected.content_revision_id || selected.version || 'v1');
    submittingQuiz = true;
    renderComments();
    try {
      const receipt = await storage.studentResponseStore.submitQuiz({
        assignment_id: selected.id,
        class_id: selected.class_id,
        assignment_version: version
      });
      if (!destroyed) await refreshQuizStateAfterSubmit(receipt);
    } catch (error) {
      if (!destroyed) say(error?.message || 'Could not submit quiz.', true);
    } finally {
      submittingQuiz = false;
      if (!destroyed) {
        renderComments();
        syncEvaluationContext();
      }
    }
  }

  function enforceStudentQuizGate({fromPlay = false} = {}) {
    const questions = activeStudentQuizQuestions();
    if (!questions.length) return;
    const pending = nextUnansweredQuestion(questions, answeredQuizIdSet());
    if (!pending) return;
    const current = Number(player.currentTime) || 0;
    if (current > pending.at_seconds + 0.08) {
      player.currentTime = pending.at_seconds;
      updateTimeline();
    }
    if ((Number(player.currentTime) || 0) >= pending.at_seconds - 0.06) {
      if (!player.paused || fromPlay) player.pause();
      teacherEvaluation?.showEntry?.(pending.id);
    }
  }

  function seek(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return false;
    const questions = activeStudentQuizQuestions();
    let target = Math.min(Number.isFinite(player.duration) ? player.duration : seconds, seconds);
    if (questions.length) {
      const pending = nextUnansweredQuestion(questions, answeredQuizIdSet());
      target = clampQuizSeek(target, pending, Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Math.max(target, pending?.at_seconds || 0));
    }
    player.currentTime = target;
    updateTimeline();
    enforceStudentQuizGate();
    return true;
  }

  function updateTimeline() {
    if (range) updateStudioTimeline($, player, range, player.duration || 0);
    if (captureButton && !captureButton.hidden) {
      captureButton.textContent = `Capture ${time(player.currentTime || 0)}`;
    }
  }

  function updatePlayback() {
    updateStudioPlayback($, player);
  }

  player.addEventListener('timeupdate', () => {
    updateTimeline();
    enforceStudentQuizGate();
  }, {signal: transportAbort.signal});
  player.addEventListener('seeking', () => {
    enforceStudentQuizGate();
    updateTimeline();
  }, {signal: transportAbort.signal});
  player.addEventListener('loadedmetadata', () => {
    updateTimeline();
    renderOrdinaryMarkers();
    enforceStudentQuizGate();
  }, {signal: transportAbort.signal});
  player.addEventListener('play', () => {
    enforceStudentQuizGate({fromPlay: true});
    updatePlayback();
  }, {signal: transportAbort.signal});
  player.addEventListener('pause', updatePlayback, {signal: transportAbort.signal});

  function stageAuthorLabel() {
    const reviewingStudent = isTeacher && selectedQuizStudentId && focusedRecord?.purpose === 'instruction'
      ? assignmentResponsesByStudent.get(selectedQuizStudentId)
      : null;
    const studentId = focusedRecord?.authorRole === 'student' ? focusedRecord.authorId : null;
    const studentName = evaluation && studentId && (assignmentResponsesByStudent.get(studentId)?.server?.student_name ||
      lessonStudentThreads.find(thread=>thread.student_id===studentId)?.student_name);
    return reviewingStudent
      ? (reviewingStudent.server?.student_name || 'Student')
      : studentName || studioStageAuthor(focusedRecord, Boolean(focusedRecord));
  }

  function updateStageHeaderAndText(hasVideo) {
    const stageAuthor = $('[data-stage-author]');
    if (stageAuthor) {
      const authorLabel = stageAuthorLabel();
      stageAuthor.textContent = authorLabel;
      stageAuthor.hidden = !authorLabel;
    }
    if (stageHeaderTarget) {
      stageHeaderTarget.textContent = selected?.title || '';
    }
    const hasText = hasVideo ? false : renderStageText(focusedRecord);
    if (hasVideo && focusedTextSection) {
      focusedTextSection.hidden = true;
      focusedTextBody?.replaceChildren();
    }
    if (emptyEl) emptyEl.hidden = hasVideo || hasText;
  }

  function syncSelectedCardState() {
    if (!commentsContainer) return;
    const reviewingQuizStudent = Boolean(isTeacher && selectedQuizStudentId);
    for (const card of commentsContainer.querySelectorAll('[data-comment-id]')) {
      card.classList.toggle('selected', Boolean(!reviewingQuizStudent && focusedRecord && card.dataset.commentId === focusedRecord.id));
    }
  }

  function loadStageVideo(record, placement, {preserveQuizStudent = false} = {}) {
    const clearingQuizStudent = Boolean(!preserveQuizStudent && selectedQuizStudentId);
    if (clearingQuizStudent) {
      if (teacherEvaluation && !teacherEvaluation.close()) return;
      selectedQuizStudentId = null;
    }
    if (composerOpen) closeComposer();
    focusedRecord = record || null;
    focusedVideoInstanceId = placement?.instanceId || null;
    const assetId = placement?.assetId || '';
    const hasVideo = Boolean(assetId);
    for (const node of ['.unit-player', '.unit-timeline', '.unit-controls', '.unit-markers'].map($)) {
      if (node) node.hidden = !hasVideo;
    }
    player.hidden = !hasVideo;
    clearMediaPlayer(player);
    player.pause();
    player.removeAttribute('src');
    player.load();
    stageDownload?.sync();
    if (hasVideo) {
      void storage.bindPlayer(player, assetId, {
        automatic: !embedded,
        userInitiated: embedded,
        onError: error => say(error.message, true)
      }).then(() => {
        if (!destroyed && focusedVideoInstanceId === placement.instanceId) {
          player.playbackRate = playbackSpeed;
          stageDownload?.sync();
        }
      });
    }
    updateStageHeaderAndText(hasVideo);
    syncEvaluationContext();
    renderOrdinaryMarkers();
    enforceStudentQuizGate();
    syncActionButtons();
    if (clearingQuizStudent) renderComments();
    else syncSelectedCardState();
    onStageTargetChange?.();
  }

  function renderStageText(record) {
    if (!focusedTextSection || !focusedTextBody) return false;
    const hasText = Boolean(record && hasMeaningfulContent({richText: record.content?.richText || [], videos: []}));
    focusedTextSection.hidden = !hasText;
    focusedTextSection.classList.toggle('is-instruction', Boolean(hasText && record?.purpose === 'instruction'));
    if (focusedTextHeading) focusedTextHeading.hidden = true;
    focusedTextBody.replaceChildren();
    if (hasText) {
      renderCommentRichText(focusedTextBody, {rich_text: record.content.richText}, {storage, onError: msg => say(msg, true)});
    }
    return hasText;
  }

  function renderOrdinaryMarkers() {
    if (!markersEl) return;
    markersEl.replaceChildren();
    if (!focusedVideoInstanceId) return;
    const timed = allVisibleComments()
      .filter(c => c.videoInstanceId === focusedVideoInstanceId && c.timestampMs != null)
      .map(c => ({
        id: c.id,
        timestamp: convertMsToSeconds(c.timestampMs),
        body: commentDisplayText(c) || 'Timed comment'
      }));
    appendStudioMarkers(markersEl, timed, player.duration || 1, seek);
  }

  function openTeacherQuizReviewEvaluation({targetStudentId, currentEntries, policy}) {
    const studentResp = assignmentResponsesByStudent.get(targetStudentId);
    const answersList = studentResp?.server?.submitted_data?.quizAnswers || [];
    const answersMap = new Map(answersList.filter(a => a?.questionId).map(a => [a.questionId, a]));
    const correctnessMap = computeQuizCorrectness(instructionAnnotations, answersList);
    const publishedQuizEntries = currentEntries.filter(a => a && a.purpose === 'quizQuestion' && a.status === 'published');
    return teacherEvaluation.open({
      key: JSON.stringify([selected.id, focusedVideoInstanceId, targetStudentId]),
      title: selected.title || 'Studio',
      owner: currentOwner(targetStudentId),
      authorId: userId || 'teacher',
      purpose: 'timedFeedback',
      isQuizReview: true,
      videoInstanceId: focusedVideoInstanceId,
      entries: publishedQuizEntries,
      canView: () => !destroyed,
      canEdit: () => policy.can('editTimedFeedback'),
      getQuizAnswer: questionId => answersMap.get(questionId) || null,
      getQuizCorrectness: questionId => correctnessMap[questionId] ?? null,
      getQuestionFeedback: questionId =>
        (assignmentResponsesByStudent.get(targetStudentId)?.teacherFeedbackDoc?.annotations || [])
          .find(a => a && a.purpose === 'timedFeedback' && a.questionId === questionId) || null,
      seek: sec => seek(sec),
      acceptVideo: async ({file: videoFile, annotation}) => {
        const res = await acceptStudentTimedFeedbackVideo(targetStudentId, videoFile, annotation);
        return {...res, entries: publishedQuizEntries};
      },
      save: async (annotation, remove) => {
        const res = await saveStudentTimedFeedbackAnnotation(targetStudentId, annotation, remove);
        return {entries: publishedQuizEntries, queued: res.queued};
      }
    }, {show: false});
  }

  function buildStudentQuizEvaluationCallbacks(isStudentQuizContext) {
    if (!isStudentQuizContext) {
      return {
        getQuizAnswer: null,
        getQuizCorrectness: null,
        getPublishedQuestionFeedback: null,
        submitQuizAnswer: null,
        resolveSelectableEntry: null
      };
    }
    return {
      getQuizAnswer: questionId => answeredQuizAnswers.get(questionId) || null,
      getQuizCorrectness: questionId => quizCorrectnessByQuestionId.get(questionId) ?? null,
      getPublishedQuestionFeedback: questionId =>
        (assignmentResponsesByStudent.get(userId)?.publishedFeedbackDoc?.annotations || [])
          .find(a => a && a.purpose === 'timedFeedback' && a.questionId === questionId) || null,
      submitQuizAnswer: submitStudentQuizAnswer,
      resolveSelectableEntry: targetEntry => {
        const questions = activeStudentQuizQuestions();
        const pendingQ = nextUnansweredQuestion(questions, answeredQuizIdSet());
        if (pendingQ && convertMsToSeconds(targetEntry?.timestampMs) > pendingQ.at_seconds + 0.08) {
          return pendingQ;
        }
        return targetEntry;
      }
    };
  }

  async function saveInstructionEvaluationAnnotation(annotation, remove) {
    const isQuizSave = Boolean(embedded && options.isQuizMode?.());
    const next = instructionAnnotations.filter(a =>
      a.id !== annotation.id && (!isQuizSave || a.purpose !== 'timedInstruction')
    );
    if (!remove) next.push(annotation);
    if (onSaveInstructionRecords) {
      await onSaveInstructionRecords({comments: instructionComments, annotations: next, isQuizSave});
    }
    instructionAnnotations = next;
    return next.filter(a => a.videoInstanceId === focusedVideoInstanceId);
  }

  function resolveEvaluationAcceptVideo({isInstruction, studentId}) {
    if (!isInstruction) {
      return ({file: videoFile, annotation}) => acceptStudentTimedFeedbackVideo(studentId, videoFile, annotation);
    }
    if (typeof onAcceptTimedInstructionVideo === 'function') {
      return ({file: videoFile, annotation}) => onAcceptTimedInstructionVideo({file: videoFile, annotation});
    }
    return null;
  }

  function resolveEvaluationContextMeta(reviewStudentId, currentEntries, policy) {
    const isInstruction = focusedRecord.purpose === 'instruction';
    const studentId = focusedRecord.purpose === 'videoSubmission' ? focusedRecord.authorId : null;
    const instructionPurpose = (embedded && options.isQuizMode?.()) || currentEntries.some(a => a.purpose === 'quizQuestion')
      ? 'quizQuestion'
      : 'timedInstruction';
    const canEditAnnotations = isInstruction
      ? policy.can(instructionPurpose === 'quizQuestion' ? 'addQuizQuestion' : 'addTimedInstruction')
      : policy.can('addTimedFeedback');
    const targetStudentId = reviewStudentId || null;
    const isQuizQuestion = isInstruction && instructionPurpose === 'quizQuestion';
    const isTeacherQuizReview = Boolean(
      !embedded && isTeacher && selected?.is_assignment && isQuizQuestion &&
      targetStudentId && assignmentResponsesByStudent.has(targetStudentId)
    );
    const isStudentQuizContext = !embedded && !isTeacher && isQuizQuestion;
    return {isInstruction, studentId, instructionPurpose, canEditAnnotations, targetStudentId, isTeacherQuizReview, isStudentQuizContext};
  }

  function syncEvaluationContext({reviewStudentId = selectedQuizStudentId} = {}) {
    if (!teacherEvaluation) return true;
    if (!focusedVideoInstanceId || !focusedRecord) {
      teacherEvaluation.close(true);
      return true;
    }
    const purposeKind = focusedRecord.purpose;
    if (purposeKind !== 'instruction' && purposeKind !== 'videoSubmission') {
      teacherEvaluation.close(true);
      return true;
    }
    const policy = currentPolicy({record: focusedRecord, videoInstanceId: focusedVideoInstanceId});
    const currentEntries = activeAnnotationsForVideo(focusedVideoInstanceId);
    const {
      isInstruction, studentId, instructionPurpose, canEditAnnotations,
      targetStudentId, isTeacherQuizReview, isStudentQuizContext
    } = resolveEvaluationContextMeta(reviewStudentId, currentEntries, policy);
    if (isTeacherQuizReview) {
      return openTeacherQuizReviewEvaluation({targetStudentId, currentEntries, policy});
    }

    const owner = currentOwner(studentId);
    const key = JSON.stringify([selected.id, focusedVideoInstanceId]);
    const acceptVideo = resolveEvaluationAcceptVideo({isInstruction, studentId});
    return teacherEvaluation.open({
      key,
      title: selected.title || 'Studio',
      owner,
      authorId: userId || 'teacher',
      purpose: isInstruction ? instructionPurpose : 'timedFeedback',
      videoInstanceId: focusedVideoInstanceId,
      entries: currentEntries,
      canView: () => !destroyed && focusedVideoInstanceId === owner.videoInstanceId || !destroyed,
      canEdit: () => canEditAnnotations,
      ...buildStudentQuizEvaluationCallbacks(isStudentQuizContext),
      isQuizSubmitted: () => {
        const st = currentQuizLifecycle()?.state;
        return st === 'submitted' || st === 'submitting_local';
      },
      canAnswerQuiz: () => currentPolicy({
        record: focusedRecord,
        videoInstanceId: focusedVideoInstanceId,
        studentLocked: Boolean(assignmentResponsesByStudent.get(userId)?.server?.locked)
      }).can('answerQuizQuestion'),
      seek: sec => seek(sec),
      ...(acceptVideo ? {acceptVideo} : {}),
      save: (annotation, remove) => (
        isInstruction
          ? saveInstructionEvaluationAnnotation(annotation, remove)
          : saveStudentTimedFeedbackAnnotation(studentId, annotation, remove)
      )
    }, {show: false});
  }

  async function acceptStudentTimedFeedbackVideo(studentId, file, annotation) {
    if (annotation?.owner?.studentId && String(annotation.owner.studentId) !== String(studentId)) {
      throw new Error('Feedback target student mismatch.');
    }
    const resp = assignmentResponsesByStudent.get(studentId);
    if (!resp) throw new Error('Student response not loaded.');
    if (!teacherFeedbackStore) throw new Error('Teacher feedback session unavailable.');
    const result = await acceptTeacherTimedFeedbackVideo({
      file,
      storage,
      feedbackStore: teacherFeedbackStore,
      userId,
      selected,
      studentId,
      annotation,
      expectedTeacherRevision: resp.server?.teacher_revision ?? 0
    });
    applyFeedbackStoreStateToEntry(resp, result.receipt?.state);
    renderComments();
    const entries = (resp.teacherFeedbackDoc?.annotations || []).filter(a => a.videoInstanceId === annotation.videoInstanceId);
    return {annotation: result.annotation, entries, localRef: result.localRef, queued: Boolean(result.receipt?.queued)};
  }

  async function saveStudentTimedFeedbackAnnotation(studentId, annotation, remove) {
    if (annotation?.owner?.studentId && String(annotation.owner.studentId) !== String(studentId)) {
      throw new Error('Feedback target student mismatch.');
    }
    const resp = assignmentResponsesByStudent.get(studentId);
    if (!resp) throw new Error('Student response not loaded.');
    if (!teacherFeedbackStore) throw new Error('Teacher feedback session unavailable.');
    const receipt = remove
      ? await teacherFeedbackStore.deleteTimedFeedback({
          classId: selected.class_id,
          assignmentId: selected.id,
          studentId,
          annotationId: annotation.id,
          expectedRevision: resp.server?.teacher_revision ?? 0
        })
      : await teacherFeedbackStore.upsertTimedFeedback({
          classId: selected.class_id,
          assignmentId: selected.id,
          studentId,
          annotation,
          publish: annotation.status === 'published',
          expectedRevision: resp.server?.teacher_revision ?? 0
        });
    applyFeedbackStoreStateToEntry(resp, receipt?.state);
    renderComments();
    const entries = (resp.teacherFeedbackDoc?.annotations || []).filter(a => a.videoInstanceId === annotation.videoInstanceId);
    return {entries, queued: Boolean(receipt?.queued)};
  }

  const assignmentHeaderReplyButton = document.createElement('button');
  assignmentHeaderReplyButton.type = 'button';
  assignmentHeaderReplyButton.className = 'unit-text-button unit-header-reply-button';
  assignmentHeaderReplyButton.dataset.headerReply = '1';
  assignmentHeaderReplyButton.textContent = 'Reply';
  assignmentHeaderReplyButton.hidden = true;
  assignmentHeaderReplyButton.addEventListener('click', () => {
    if (!currentPolicy().can('addDiscussionComment')) return;
    openComposer({purpose: 'discussion', parentId: null});
  });

  function placeOpenComposerButton(container, className) {
    if (container && openComposerButton.parentElement !== container) {
      container.append(openComposerButton);
    }
    openComposerButton.className = className;
  }

  function syncAssignmentHeaderReply(policy, isAssignment) {
    if (!commentsHeadTop) return;
    if (embedded || !isAssignment) {
      assignmentHeaderReplyButton.hidden = true;
      return;
    }
    if (assignmentHeaderReplyButton.parentElement !== commentsHeadTop) {
      commentsHeadTop.append(assignmentHeaderReplyButton);
    }
    const dec = policy.actions.addDiscussionComment;
    assignmentHeaderReplyButton.hidden = !dec.visible;
    assignmentHeaderReplyButton.disabled = !dec.enabled;
    assignmentHeaderReplyButton.title = dec.reason;
  }

  function syncOpenComposerButton(policy, isAssignment) {
    if (!openComposerButton) return;
    if (embedded) {
      placeOpenComposerButton(quickBar, 'primary small');
      openComposerButton.hidden = true;
      return;
    }
    if (isAssignment) {
      placeOpenComposerButton(quickBar, 'primary small');
      if (isTeacher) {
        openComposerButton.hidden = true;
        return;
      }
      const submissionVisible = Boolean(
        policy.actions.addWrittenSubmission?.visible || policy.actions.addVideoSubmission?.visible
      );
      openComposerButton.hidden = !submissionVisible;
      const canSubmit = policy.can('addWrittenSubmission') || policy.can('addVideoSubmission');
      const isLocked = policy.actions.addWrittenSubmission?.code === 'SUBMISSION_LOCKED';
      openComposerButton.textContent = isLocked
        ? 'Submission locked'
        : studioResponseButtonLabel(selected, {isTeacher});
      openComposerButton.disabled = !canSubmit;
      openComposerButton.title = canSubmit ? '' : (policy.reason('addWrittenSubmission') || policy.reason('addVideoSubmission'));
      return;
    }
    placeOpenComposerButton(commentsHeadTop, 'unit-text-button unit-header-reply-button');
    const dec = policy.actions.addDiscussionComment;
    openComposerButton.hidden = !dec.visible;
    openComposerButton.textContent = 'Reply';
    openComposerButton.disabled = !dec.enabled;
    openComposerButton.title = dec.reason;
  }

  function syncFeedbackButton(policy, isAssignment) {
    if (!feedbackButton) return;
    let dec;
    let label;
    if (embedded) {
      const quizActive = Boolean(options.isQuizMode?.());
      dec = quizActive ? policy.actions.addQuizQuestion : policy.actions.addTimedInstruction;
      label = quizActive ? 'Add Quiz' : 'Add timed instruction';
    } else if (isAssignment && isTeacher) {
      dec = policy.actions.addTimedFeedback;
      label = 'Add Timed Feedback';
    } else {
      dec = policy.actions.addTimedDiscussionComment;
      label = 'Reply with Timestamp';
    }
    feedbackButton.hidden = !dec.visible;
    feedbackButton.disabled = !dec.enabled;
    feedbackButton.textContent = label;
    feedbackButton.title = dec.reason;
  }

  function syncActionButtons() {
    if (!selected) return;
    const isAssignment = Boolean(selected.is_assignment);
    const studentEntry = !isTeacher && isAssignment ? assignmentResponsesByStudent.get(userId) : null;
    const policy = currentPolicy({
      studentLocked: Boolean(studentEntry?.server?.locked)
    });

    if (fixedAddInstructionButton) {
      const dec = policy.actions.addInstruction;
      fixedAddInstructionButton.hidden = !dec.visible;
      fixedAddInstructionButton.disabled = !dec.enabled;
      fixedAddInstructionButton.title = dec.reason;
    }

    syncOpenComposerButton(policy, isAssignment);
    syncAssignmentHeaderReply(policy, isAssignment);
    if (quickBar) {
      quickBar.hidden = Boolean(embedded || !isAssignment || openComposerButton?.hidden);
    }

    howToEdit.sync({
      visible: policy.can('showHowToEdit'),
      itemKey: JSON.stringify([String(userId || ''), String(selected.class_id || ''), String(selected.id || ''), isAssignment ? 'assignment' : 'lesson'])
    });

    syncFeedbackButton(policy, isAssignment);
  }

  function draftTargetId(intent = composerIntent) {
    if (!selected || !userId) return null;
    return composerDraftTargetId(selected, intent, {isTeacher});
  }

  function currentComposerDraftPayload() {
    return buildComposerDraftPayload({
      read: composerEditor.read(),
      bodyValue: bodyInput?.value || '',
      capturedMs,
      selected,
      intent: composerIntent,
      pendingFile
    });
  }

  function persistDraft() {
    const targetId = draftTargetId();
    if (!draftStorage || !userId || !targetId) return;
    const {draft, replyTarget} = currentComposerDraftPayload();
    saveComposerDraft(draftStorage, userId, targetId, draft, replyTarget);
  }

  function clearActiveDraft(intent = composerIntent) {
    const targetId = draftTargetId(intent);
    if (!draftStorage || !userId || !targetId) return;
    clearComposerDraft(draftStorage, userId, targetId);
  }

  function clearPendingVideo() {
    pendingFile = null;
    if (pendingPreviewUrl) {
      URL.revokeObjectURL(pendingPreviewUrl);
      pendingPreviewUrl = null;
    }
    if (videoSelectedEl) videoSelectedEl.textContent = '';
    if (previewButton) previewButton.hidden = true;
    if (removeVideoButton) removeVideoButton.hidden = true;
    syncComposerSeparation();
  }

  function configureComposerHeader(intent) {
    const isReply = Boolean(intent.parentId);
    if (replyBanner) replyBanner.hidden = !isReply;
    if (cancelReplyButton) {
      cancelReplyButton.hidden = Boolean(isTeacher && !embedded && intent.purpose === 'discussion');
    }
    if (replyLabel) {
      replyLabel.textContent = isReply
        ? `Replying to ${intent.targetLabel || 'comment'}`
        : '';
    }
    const tsWrap = $('[data-composer-timestamp]');
    if (tsWrap) tsWrap.hidden = !intent.videoInstanceId;
    capturedMs = intent.timestampMs ?? null;
    if (capturedLabel) {
      capturedLabel.textContent = capturedMs != null ? `At ${time(convertMsToSeconds(capturedMs))}` : '';
    }
    const labels = composerModeLabels({
      isStudyMaterial: intent.purpose === 'instruction',
      hasVideo: Boolean(pendingFile)
    });
    const heading = $('[data-composer-heading]');
    if (heading) {
      if (intent.purpose === 'discussion') {
        heading.textContent = intent.videoInstanceId ? 'Reply with Timestamp' : 'Reply';
      } else {
        heading.textContent = labels.open || 'Add a comment';
      }
    }
  }

  function restoreComposerDraftContent(intent) {
    const targetId = draftTargetId(intent);
    const saved = intent.editingRecord || !targetId ? null : loadComposerDraft(draftStorage, userId, targetId);
    if (intent.editingRecord?.content?.richText?.length) {
      composerEditor.set({rich_text: intent.editingRecord.content.richText});
    } else if (saved) {
      const restored = restoreComposerDraftPayload(saved, {selected, intent});
      composerEditor.set({rich_text: restored.rich_text});
      if (restored.capturedMs != null) {
        capturedMs = restored.capturedMs;
        if (capturedLabel) capturedLabel.textContent = `At ${time(convertMsToSeconds(capturedMs))}`;
      }
      if (restored.versionMismatch) {
        say('Draft restored from an earlier assignment version. Review before submitting.');
      }
    } else {
      composerEditor.set({rich_text: []});
    }
  }

  function configureComposerVideoButtons(intent) {
    const isSubmission = isAssignmentSubmissionIntent(intent);
    if (saveDraftButton) saveDraftButton.hidden = isSubmission;
    const opts = studioCommentOptions(selected, {isTeacher, isSubmission});
    const studentEntry = !isTeacher && isSubmission ? assignmentResponsesByStudent.get(userId) : null;
    const policy = isSubmission ? currentPolicy({studentLocked: Boolean(studentEntry?.server?.locked)}) : null;
    const showVideo = isSubmission
      ? Boolean(policy?.actions?.addVideoSubmission?.visible)
      : Boolean(opts.video);
    if (recordButton) recordButton.hidden = !showVideo;
    if (uploadButton) uploadButton.hidden = !showVideo;
  }

  function openComposer(intent) {
    if (!embedded && isTeacher && intent?.purpose === 'discussion' &&
        (!intent.parentId || !intent.studentId)) {
      say('Teachers can reply to student comments and submissions in Evaluation. Author instructions in Classes or the Library.', true);
      return;
    }
    composerIntent = intent;
    composerOpen = true;
    const standalone = true;
    watchEl?.classList.add('composer-open');
    watchEl?.classList.toggle('composer-standalone', standalone);
    if (standalone) player.pause();
    form.hidden = false;
    openComposerButton?.setAttribute('aria-expanded', 'true');
    configureComposerHeader(intent);
    configureComposerVideoButtons(intent);
    restoreComposerDraftContent(intent);
    clearPendingVideo();
    composerEditor.editor?.focus();
  }

  function closeComposer() {
    composerOpen = false;
    composerIntent = null;
    watchEl?.classList.remove('composer-open', 'composer-standalone');
    form.hidden = true;
    openComposerButton?.setAttribute('aria-expanded', 'false');
    clearPendingVideo();
    composerEditor.set({rich_text: []});
  }

  async function appendInstructionVideoRecord(workingComments, {commentId, hasText, status, now, owner, authorId, isReadOnly}) {
    const saved = await storage.saveVideo(pendingFile, {kind: 'reference', filename: pendingFile.name || 'instruction.webm'});
    const timestamp = now + (hasText ? 1 : 0);
    const built = buildAddInstructionPatch(
      {...selected, comments: workingComments},
      {id: commentId, assetId: saved.id, videoInstanceId: uid(), status, createdAt: timestamp},
      {owner, authorId, now: timestamp, readOnly: isReadOnly}
    );
    if (!built.patch?.comments) return {workingComments, latestVideoRecord: null, videoPlacement: null};
    return {
      workingComments: built.patch.comments,
      latestVideoRecord: built.comment,
      videoPlacement: built.comment?.content?.videos?.[0] || null
    };
  }

  async function submitQueuedInstructionVideo({workingComments, latestTextRecord, hasText, commentId, status, now}) {
    if (hasText && onSaveInstructionRecords) {
      await onSaveInstructionRecords({comments: workingComments, annotations: instructionAnnotations});
      instructionComments = workingComments;
    }
    const queued = await onQueueInstructionVideo(pendingFile, {commentId, richText: [], body: '', status, createdAt: now + 1});
    applyAcceptedInstructionComments(queued);
    if (hasText) clearActiveDraft();
    closeComposer();
    renderComments();
    if (queued?.comment && queued?.videoPlacement) loadStageVideo(queued.comment, queued.videoPlacement);
    else if (latestTextRecord) loadStageVideo(latestTextRecord, null);
    say(globalThis.navigator?.onLine === false
      ? 'Instruction video saved on this device. Will synchronize when reconnected.'
      : 'Instruction video saved on this device. Synchronizing…');
  }

  async function submitInstructionComposer({rawRichText, hasText, hasVideo, status, now, commentId}) {
    const owner = currentOwner();
    const authorId = userId || 'teacher';
    const isReadOnly = readOnly || (embedded && !canWrite?.());
    let workingComments = [...instructionComments];
    let latestTextRecord = null;
    let latestVideoRecord = null;
    let videoPlacement = null;

    if (hasText) {
      const built = buildAddInstructionPatch(
        {...selected, comments: workingComments},
        {id: hasVideo ? uid() : commentId, richText: rawRichText, status, createdAt: now},
        {owner, authorId, now, readOnly: isReadOnly}
      );
      if (built.patch?.comments) {
        workingComments = built.patch.comments;
        latestTextRecord = built.comment || null;
      }
    }
    if (pendingFile && onQueueInstructionVideo) {
      await submitQueuedInstructionVideo({workingComments, latestTextRecord, hasText, commentId, status, now});
      return;
    }
    if (pendingFile) {
      const result = await appendInstructionVideoRecord(workingComments, {commentId, hasText, status, now, owner, authorId, isReadOnly});
      workingComments = result.workingComments;
      latestVideoRecord = result.latestVideoRecord;
      videoPlacement = result.videoPlacement;
    }
    if (onSaveInstructionRecords) {
      await onSaveInstructionRecords({comments: workingComments, annotations: instructionAnnotations});
    }
    instructionComments = workingComments;
    if (hasText) clearActiveDraft();
    closeComposer();
    renderComments();
    if (latestVideoRecord && videoPlacement) loadStageVideo(latestVideoRecord, videoPlacement);
    else if (latestTextRecord) loadStageVideo(latestTextRecord, null);
    say('Instruction saved.');
  }

  async function savePendingComposerVideo() {
    if (!pendingFile) return {uploadedAssetId: null, uploadedMediaJobId: null};
    const saved = await storage.saveVideo(pendingFile, {kind: 'submission', filename: pendingFile.name || 'clip.webm'});
    return {uploadedAssetId: saved.id, uploadedMediaJobId: saved.job_id || null};
  }

  function isStudentAssignmentVideoIntent(intent = composerIntent) {
    return Boolean(
      !embedded &&
      !isTeacher &&
      selected?.is_assignment &&
      intent &&
      isAssignmentSubmissionIntent(intent)
    );
  }

  function isLessonDiscussionVideoIntent(intent = composerIntent) {
    return Boolean(
      !embedded &&
      selected &&
      intent?.purpose === 'discussion'
    );
  }

  function isInstructionVideoIntent(intent = composerIntent) {
    return Boolean(
      embedded &&
      isTeacher &&
      selected &&
      intent?.purpose === 'instruction' &&
      (typeof onAcceptInstructionVideo === 'function' || typeof onQueueInstructionVideo === 'function')
    );
  }

  function lessonScopeContext(intent) {
    if (isTeacher) {
      if (!intent?.studentId || !intent?.parentId) {
        throw Object.assign(
          new Error('Teachers can reply to student comments in Evaluation. Author lesson instructions in Classes or the Library.'),
          {code: 'FORBIDDEN', status: 403}
        );
      }
      const thread = lessonStudentThreads.find(t => t.student_id === intent.studentId);
      return {
        scope: 'replies',
        studentId: String(intent.studentId),
        expectedRevision: thread?.teacher_revision ?? 0
      };
    }
    const ownThread = lessonStudentThreads.find(t => t.student_id === userId);
    return {
      scope: 'student',
      studentId: String(userId),
      expectedRevision: ownThread?.student_revision ?? 0
    };
  }

  function applyLessonProjection(localData) {
    if (!localData) return false;
    const state = localData.state;
    if (state) {
      lessonTeacherComments = state.teacher_comments || [];
      lessonStudentThreads = state.student_threads || [];
      lessonTeacherRevision = state.teacher_revision ?? 0;
      lessonCommentsPrivate = Boolean(state.comments_private);
    } else {
      lessonTeacherComments = [];
      lessonStudentThreads = [];
      lessonTeacherRevision = 0;
      lessonCommentsPrivate = Boolean(selected?.comments_private);
    }
    lessonPendingItems = Array.isArray(localData.pendingItems) ? localData.pendingItems : [];
    lessonReviewItems = Array.isArray(localData.reviewItems) ? localData.reviewItems : [];
    return Boolean(state);
  }

  async function refreshLocalLessonProjection() {
    if (!commentController || !selected) return false;
    const target=selected;
    if (typeof commentController.getLocalState === 'function') {
      const localData = await commentController.getLocalState(selected.id, selected.class_id, {
        commentsPrivate: Boolean(selected.is_assignment || selected.comments_private)
      });
      return !destroyed&&target===selected&&applyLessonProjection(localData);
    }
    return false;
  }

  function applyAcceptedInstructionComments(result) {
    if (Array.isArray(result?.item?.comments)) {
      instructionComments = result.item.comments.filter(c => c && c.purpose === 'instruction');
    } else if (result?.comment && !instructionComments.some(c => c?.id === result.comment.id)) {
      instructionComments = [...instructionComments, result.comment];
    }
    if (Array.isArray(result?.item?.annotations)) {
      instructionAnnotations = result.item.annotations.filter(a => a && (a.purpose === 'timedInstruction' || a.purpose === 'quizQuestion'));
    }
  }

  async function acceptAndDisplayInstructionVideo(file) {
    if (!selected || !composerIntent) throw new Error('Instruction context is unavailable.');
    const handler = typeof onAcceptInstructionVideo === 'function'
      ? onAcceptInstructionVideo
      : onQueueInstructionVideo;
    if (typeof handler !== 'function') throw new Error('Instruction video saving is unavailable.');
    const result = await handler(file, {
      commentId: uid(),
      videoInstanceId: uid(),
      richText: [],
      body: '',
      status: 'published',
      createdAt: Date.now()
    });
    applyAcceptedInstructionComments(result);
    // Preserve any unfinished written draft in the composer across video acceptance.
    const hasDraft = composerOpen && hasUnsavedComposerDraft(currentComposerDraftPayload().draft);
    if (!hasDraft) {
      closeComposer();
    } else {
      clearPendingVideo();
    }
    renderComments();
    const acceptedComment = result?.comment || null;
    const videoPlacement = result?.videoPlacement || acceptedComment?.content?.videos?.[0] || null;
    if (acceptedComment && videoPlacement) {
      loadStageVideo(acceptedComment, videoPlacement);
    }
    say(globalThis.navigator?.onLine === false
      ? 'Instruction video saved on this device. Will synchronize when reconnected.'
      : 'Instruction video saved on this device. Synchronizing…');
    return result;
  }

  async function acceptAndDisplayLessonVideo(file) {
    if (!selected || !composerIntent) throw new Error('Lesson context is unavailable.');
    const intent = composerIntent;
    const {expectedRevision} = lessonScopeContext(intent);
    const result = await acceptLessonVideoComment({
      file,
      storage,
      commentController,
      userId,
      isTeacher: Boolean(isTeacher),
      selected,
      intent,
      capturedMs,
      expectedRevision
    });
    await refreshLocalLessonProjection();
    if (intent.editingRecord?.content?.videos?.length) {
      closeComposer();
    } else {
      clearPendingVideo();
    }
    renderComments();
    const videoPlacement = result.comment?.content?.videos?.[0] || null;
    if (videoPlacement) {
      loadStageVideo(result.comment, videoPlacement);
    }
    if (result.receipt?.queued) sayQueued([result.receipt]);
    else say('Video reply saved on this device.');
    return result;
  }

  function resolveStudentSubmissionMetadata(server, entry) {
    return {
      teacherFeedbackDoc: entry?.teacherFeedbackDoc || null,
      publishedFeedbackDoc: server?.published_feedback_data || entry?.publishedFeedbackDoc || null
    };
  }

  function resolveSyncedStudentAssignmentFields({entry, record, fallbackServer, fallbackComments}) {
    const server = record?.server || fallbackServer || entry?.server || null;
    const pendingPatches = record?.pending_patches || entry?.pendingPatches || [];
    const review = record?.review || entry?.review || [];
    const submittedComments = record
      ? applyPendingStudentPatches(server?.submitted_data?.comments || [], pendingPatches)
      : fallbackComments;
    return {
      server,
      submittedComments,
      pendingPatches,
      review,
      ...resolveStudentSubmissionMetadata(server, entry)
    };
  }

  function syncLocalStudentAssignmentMap(params) {
    assignmentResponsesByStudent.set(userId, resolveSyncedStudentAssignmentFields(params));
  }

  function finishAcceptedStudentVideoDisplay(result, intent) {
    if (intent.editingRecord?.purpose === 'videoSubmission') closeComposer();
    else clearPendingVideo();
    renderComments();
    const videoPlacement = result.comment?.content?.videos?.[0] || null;
    if (videoPlacement) loadStageVideo(result.comment, videoPlacement);
    if (result.receipt?.queued) sayQueued([result.receipt]);
    else say('Video saved on this device.');
  }

  async function acceptAndDisplayStudentVideo(file) {
    if (!selected || !composerIntent) throw new Error('Assignment context is unavailable.');
    const intent = composerIntent;
    const entry = assignmentResponsesByStudent.get(userId);
    const expectedRevision = entry?.server?.student_revision ?? 0;
    const result = await acceptStudentVideoSubmission({
      file,
      storage,
      userId,
      selected,
      intent,
      capturedMs,
      expectedStudentRevision: expectedRevision
    });
    const record = await storage?.studentResponseStore?.getResponse?.(selected.id, {refresh: false});
    const fallbackComments = intent.editingRecord
      ? (entry?.submittedComments || []).map(c => (c.id === result.comment.id ? result.comment : c))
      : [...(entry?.submittedComments || []), result.comment];
    syncLocalStudentAssignmentMap({entry, record, fallbackComments});
    finishAcceptedStudentVideoDisplay(result, intent);
    return result;
  }

  function buildEditedStudentSubmissionItem({orig, rawRichText, hasText, uploadedAssetId, uploadedMediaJobId, now}) {
    const isVideoEdit = orig.purpose === 'videoSubmission';
    if (isVideoEdit && !uploadedAssetId) throw new Error('Record or upload a replacement video before saving.');
    if (!isVideoEdit && !hasText) throw new Error('Enter written content before saving.');
    return {
      mode: 'update',
      comment: {
        ...orig,
        owner: currentOwner(userId),
        authorId: userId,
        authorRole: 'student',
        content: isVideoEdit
          ? {richText: [], videos: [{instanceId: uid(), assetId: uploadedAssetId}]}
          : {richText: rawRichText, videos: []},
        updatedAt: nextRecordUpdatedAt(orig, now)
      },
      recordingSource: pendingFile?.recordingSource || 'uploaded',
      mediaJobId: isVideoEdit ? uploadedMediaJobId : null
    };
  }

  function buildStudentSubmissionItems({intent, rawRichText, hasText, uploadedAssetId, uploadedMediaJobId, now, commentId}) {
    if (intent.editingRecord) {
      return [buildEditedStudentSubmissionItem({orig: intent.editingRecord, rawRichText, hasText, uploadedAssetId, uploadedMediaJobId, now})];
    }
    const recordingSource = pendingFile?.recordingSource || 'uploaded';
    const items = [];
    if (hasText) {
      items.push({
        mode: 'append',
        comment: {
          id: uploadedAssetId ? uid() : commentId,
          owner: currentOwner(userId),
          authorId: userId,
          authorRole: 'student',
          purpose: 'writtenSubmission',
          content: {richText: rawRichText, videos: []},
          status: 'published',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: now,
          updatedAt: now
        },
        recordingSource: 'uploaded',
        mediaJobId: null
      });
    }
    if (uploadedAssetId) {
      const ts = now + (hasText ? 1 : 0);
      items.push({
        mode: 'append',
        comment: {
          id: commentId,
          owner: currentOwner(userId),
          authorId: userId,
          authorRole: 'student',
          purpose: 'videoSubmission',
          content: {richText: [], videos: [{instanceId: uid(), assetId: uploadedAssetId}]},
          status: 'published',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: ts,
          updatedAt: ts
        },
        recordingSource,
        mediaJobId: uploadedMediaJobId
      });
    }
    return items;
  }

  async function sendStudentSubmissionItem(item, assignmentVersion, expectedRevision) {
    const isUpdate = item.mode === 'update';
    const storeMethod = isUpdate
      ? storage?.studentResponseStore?.updateSubmissionComment
      : storage?.studentResponseStore?.appendSubmissionComment;
    if (storeMethod) {
      return storeMethod.call(storage.studentResponseStore, {
        assignment_id: selected.id,
        class_id: selected.class_id,
        assignment_version: assignmentVersion,
        comment: item.comment,
        recordingSource: item.recordingSource,
        mediaJobId: item.mediaJobId,
        expected_student_revision: expectedRevision,
        client_request_id: uid()
      });
    }
    return apiJson(`/api/classes-data/student/responses/${encodeURIComponent(selected.id)}`, {
      method: 'POST',
      body: JSON.stringify({
        class_id: selected.class_id,
        assignment_version: assignmentVersion,
        expected_student_revision: expectedRevision,
        client_request_id: uid(),
        patch: isUpdate
          ? {updateComment: item.comment, recordingSource: item.recordingSource}
          : {appendComment: item.comment, recordingSource: item.recordingSource}
      })
    });
  }

  async function applyStudentComposerReceipts(entry, recordsToSubmit, assignmentVersion) {
    let currentServer = entry?.server || null;
    let currentComments = [...(entry?.submittedComments || [])];
    const queuedReceipts = [];
    for (const item of recordsToSubmit) {
      const receipt = await sendStudentSubmissionItem(item, assignmentVersion, currentServer?.student_revision ?? 0);
      if (receipt?.queued) {
        queuedReceipts.push(receipt);
        currentComments = item.mode === 'update'
          ? currentComments.map(c => (c.id === item.comment.id ? item.comment : c))
          : [...currentComments, item.comment];
      } else if (receipt) {
        currentServer = receipt;
        currentComments = receipt.submitted_data?.comments || currentComments;
      }
    }
    return {currentServer, currentComments, queuedReceipts};
  }

  async function submitStudentAssignmentComposer(params) {
    const entry = assignmentResponsesByStudent.get(userId);
    const assignmentVersion = selected.definition_revision || 'v1';
    const recordsToSubmit = buildStudentSubmissionItems(params);
    const {currentServer, currentComments, queuedReceipts} = await applyStudentComposerReceipts(entry, recordsToSubmit, assignmentVersion);
    const latestRecord = await storage?.studentResponseStore?.getResponse?.(selected.id, {refresh: false});
    syncLocalStudentAssignmentMap({entry, record: latestRecord, fallbackServer: currentServer, fallbackComments: currentComments});
    if (params.hasText) clearActiveDraft(params.intent);
    closeComposer();
    renderComments();
    if (queuedReceipts.length) sayQueued(queuedReceipts);
    else say(params.intent.editingRecord ? 'Response updated.' : 'Response submitted.');
  }

  async function postLegacyLessonDiscussionComment(intent, comment) {
    const lessonPath = `/api/classes-data/lessons/${encodeURIComponent(selected.id)}`;
    if (isTeacher && intent.studentId) {
      const thread = lessonStudentThreads.find(t => t.student_id === intent.studentId);
      const nextReplies = intent.editingRecord
        ? (thread?.replies || []).map(r => (r.id === comment.id ? comment : r))
        : [...(thread?.replies || []), comment];
      await commentController.request(`${lessonPath}/student-comments/${encodeURIComponent(intent.studentId)}/replies`, {
        method: 'POST',
        body: JSON.stringify({
          class_id: selected.class_id,
          expected_teacher_revision: thread?.teacher_revision ?? 0,
          client_request_id: uid(),
          replies: nextReplies
        })
      });
      return {queued: false};
    }
    if (isTeacher) {
      throw Object.assign(
        new Error('Teachers can reply to student comments in Evaluation. Author lesson instructions in Classes or the Library.'),
        {code: 'FORBIDDEN', status: 403}
      );
    }
    const ownThread = lessonStudentThreads.find(t => t.student_id === userId);
    const nextComments = intent.editingRecord
      ? (ownThread?.comments || []).map(c => (c.id === comment.id ? comment : c))
      : [...(ownThread?.comments || []), comment];
    await commentController.request(`${lessonPath}/student-comments`, {
      method: 'POST',
      body: JSON.stringify({
        class_id: selected.class_id,
        expected_student_revision: ownThread?.student_revision ?? 0,
        client_request_id: uid(),
        comments: nextComments
      })
    });
    return {queued: false};
  }

  async function postLessonDiscussionComment(intent, comment) {
    const {scope, studentId, expectedRevision} = lessonScopeContext(intent);
    if (commentController?.appendComment && commentController?.updateComment) {
      const args = {
        lessonId: selected.id,
        classId: selected.class_id,
        scope,
        studentId,
        comment,
        expectedRevision
      };
      return intent.editingRecord
        ? commentController.updateComment(args)
        : commentController.appendComment(args);
    }
    return postLegacyLessonDiscussionComment(intent, comment);
  }

  function resolveLessonDeleteTarget(studentId) {
    const scope = isTeacher && studentId ? 'replies' : (isTeacher ? 'teacher' : 'student');
    const targetStudentId = scope === 'teacher' ? null : String(studentId || userId);
    const thread = targetStudentId ? lessonStudentThreads.find(t => t.student_id === targetStudentId) : null;
    const expectedRevision = scope === 'teacher'
      ? lessonTeacherRevision
      : scope === 'replies'
        ? (thread?.teacher_revision ?? 0)
        : (thread?.student_revision ?? 0);
    return {scope, targetStudentId, expectedRevision};
  }

  async function deleteLessonDiscussionComment(record, studentId = null) {
    if (!selected || !commentController) return;
    const {scope, targetStudentId, expectedRevision} = resolveLessonDeleteTarget(studentId);
    say('Removing comment…');
    try {
      if (commentController.deleteComment) {
        const receipt = await commentController.deleteComment({
          lessonId: selected.id,
          classId: selected.class_id,
          scope,
          studentId: targetStudentId,
          commentId: record.id,
          expectedRevision
        });
        await refreshLocalLessonProjection();
        renderComments();
        if (receipt?.queued) sayQueued([receipt]);
        else say('Comment removed.');
      }
    } catch (error) {
      say(error?.message || 'Could not remove comment.', true);
    }
  }

  function buildLessonDiscussionCommentRecord({intent, richText, videos, status, now, commentId}) {
    const orig = intent.editingRecord || null;
    const ownerStudentId = isTeacher ? intent.studentId : userId;
    if (orig) {
      return {
        ...orig,
        owner: currentOwner(ownerStudentId),
        authorId: userId,
        authorRole: isTeacher ? 'teacher' : 'student',
        content: {richText, videos},
        status,
        updatedAt: nextRecordUpdatedAt(orig, now)
      };
    }
    return {
      id: commentId,
      owner: currentOwner(ownerStudentId),
      authorId: userId,
      authorRole: isTeacher ? 'teacher' : 'student',
      purpose: 'discussion',
      content: {richText, videos},
      status,
      parentId: intent.parentId || null,
      videoInstanceId: intent.videoInstanceId || null,
      timestampMs: intent.videoInstanceId && capturedMs != null ? capturedMs : null,
      createdAt: now,
      updatedAt: now
    };
  }

  async function submitLessonDiscussionComposer({intent, richText, hasText, uploadedAssetId, status, now, commentId}) {
    if (isTeacher && (!intent?.parentId || !intent?.studentId)) {
      throw Object.assign(
        new Error('Teachers can reply to student comments in Evaluation. Author lesson instructions in Classes or the Library.'),
        {code: 'FORBIDDEN', status: 403}
      );
    }
    const orig = intent.editingRecord || null;
    const videos = uploadedAssetId
      ? [{instanceId: uid(), assetId: uploadedAssetId}]
      : (orig?.content?.videos?.length && !hasText ? orig.content.videos : []);
    const opts = studioCommentOptions(selected, {isTeacher});
    if (!studioCommentFormatAllowed(opts, {video: videos.length > 0, text: hasText})) {
      throw new Error('This comment format is disabled for this class.');
    }
    const comment = buildLessonDiscussionCommentRecord({intent, richText, videos, status, now, commentId});
    const receipt = await postLessonDiscussionComment(intent, comment);
    if (hasText) clearActiveDraft(intent);
    closeComposer();
    if (receipt?.queued) {
      await refreshLocalLessonProjection();
      renderComments();
      sayQueued([receipt]);
    } else {
      await loadComments({force: true});
      say(orig ? 'Comment updated.' : 'Comment posted.');
    }
  }

  function isLocalFirstComposerIntent(intent) {
    if (embedded) return false;
    const isAssignmentSub = isAssignmentSubmissionIntent(intent);
    if (!isTeacher && selected?.is_assignment && isAssignmentSub) return true;
    return intent?.purpose === 'discussion';
  }

  async function submitComposer(status = 'published') {
    if (posting || !composerIntent || !selected) return;
    if (composerEditor.hasPending?.()) {
      say('Wait for attached files to finish preparing before submitting.', true);
      return;
    }
    posting = true;
    say('Saving…');
    try {
      const intent = composerIntent;
      const {rich_text: rawRichText} = composerEditor.read();
      const isAssignmentSubmission = isAssignmentSubmissionIntent(intent);
      const localFirst = isLocalFirstComposerIntent(intent);
      if (!localFirst) {
        await ensureCommentAttachmentsReady(storage, rawRichText);
      }
      const hasText = hasRichTextContent(rawRichText);
      const hasVideo = Boolean(pendingFile);
      if (!hasText && !hasVideo) throw new Error('Enter text, attach a file, or add a video.');
      const now = Date.now();
      const commentId = uid();

      if (intent.purpose === 'instruction') {
        await submitInstructionComposer({rawRichText, hasText, hasVideo, status, now, commentId});
        return;
      }
      if (!isAssignmentSubmission && hasText && hasVideo) {
        throw new Error('Video and text comments must be submitted separately. Remove the video or clear the text.');
      }
      const richText = hasVideo ? [] : rawRichText;
      const {uploadedAssetId, uploadedMediaJobId} = await savePendingComposerVideo();

      if (isAssignmentSubmission) {
        await submitStudentAssignmentComposer({intent, rawRichText, hasText, uploadedAssetId, uploadedMediaJobId, now, commentId});
      } else {
        await submitLessonDiscussionComposer({intent, richText, hasText, uploadedAssetId, status, now, commentId});
      }
    } catch (error) {
      say(error?.message || 'Could not save.', true);
    } finally {
      posting = false;
    }
  }

  function recordBadgeText(record) {
    if (record.purpose === 'writtenSubmission') return 'Written submission';
    if (record.purpose === 'videoSubmission') return 'Video submission';
    return '';
  }

  function makeDeliveryStatusBadge(delivery, testId) {
    const statusBadge = document.createElement('span');
    statusBadge.className = 'unit-comment-badge unit-delivery-status';
    statusBadge.dataset.deliveryStatus = delivery.state;
    statusBadge.dataset.testid = testId;
    statusBadge.textContent = delivery.label;
    if (delivery.detail) statusBadge.title = delivery.detail;
    return statusBadge;
  }

  function appendStudentDeliveryBadge(meta, record) {
    const studentEntry = assignmentResponsesByStudent.get(userId);
    const delivery = resolveStudentSubmissionDeliveryState(record, {
      pendingPatches: studentEntry?.pendingPatches || [],
      review: studentEntry?.review || []
    });
    meta.append(makeDeliveryStatusBadge(delivery, 'submission-delivery-status'));
  }

  function appendLessonDeliveryBadge(meta, record) {
    const delivery = resolveLessonCommentDeliveryState(record, {
      pendingItems: lessonPendingItems,
      reviewItems: lessonReviewItems
    });
    if (delivery.state !== 'posted') {
      meta.append(makeDeliveryStatusBadge(delivery, 'comment-delivery-status'));
    }
  }

  function appendRecordDeliveryBadge(meta, record) {
    if (embedded) return;
    const isAssignment = Boolean(selected?.is_assignment);
    if (!isTeacher && isAssignment && record.authorId === userId && isStudentSubmission(record)) {
      appendStudentDeliveryBadge(meta, record);
    } else if (record.purpose === 'discussion' && record.authorId === userId) {
      appendLessonDeliveryBadge(meta, record);
    }
  }

  function appendRecordMetaAuthorAndBadge(meta, record, grouped, {integratedAuthorName, includeAuthor}) {
    const showAuthor = includeAuthor && !integratedAuthorName && showStudioCommentAuthor(record, {
      isAssignment: Boolean(selected?.is_assignment),
      commentsPrivate: lessonCommentsPrivate,
      isTeacher,
      grouped,
      viewerId: userId
    });
    if (integratedAuthorName || showAuthor) {
      const author = document.createElement('strong');
      author.className = 'unit-comment-author';
      author.textContent = integratedAuthorName || (record.authorRole === 'teacher' ? 'Teacher' : (record.authorName || 'Student'));
      meta.append(author);
    }
    const badgeText = includeAuthor ? recordBadgeText(record) : '';
    if (badgeText) {
      const badge = document.createElement('span');
      badge.className = 'unit-comment-badge';
      badge.textContent = badgeText;
      meta.append(badge);
    }
  }

  function renderRecordMeta(record, grouped, {
    integratedAuthorName = '',
    includeAuthor = true,
    includeDate = true,
    includeTimestamp = true
  } = {}) {
    const meta = document.createElement('div');
    meta.className = 'unit-comment-meta';
    appendRecordMetaAuthorAndBadge(meta, record, grouped, {integratedAuthorName, includeAuthor});
    appendRecordDeliveryBadge(meta, record);
    if (includeTimestamp && record.timestampMs != null) {
      const tsBtn = document.createElement('button');
      tsBtn.type = 'button';
      tsBtn.className = 'unit-timestamp-chip';
      tsBtn.textContent = time(convertMsToSeconds(record.timestampMs));
      tsBtn.onclick = () => {
        const resolved = resolveVideoPlacement(allVisibleComments(), record.videoInstanceId);
        if (resolved) {
          if (focusedVideoInstanceId !== resolved.placement.instanceId) {
            loadStageVideo(resolved.comment, resolved.placement);
          }
          seek(convertMsToSeconds(record.timestampMs));
        }
      };
      meta.append(tsBtn);
    }
    if (includeDate && record.createdAt) {
      const dateEl = document.createElement('span');
      dateEl.className = 'unit-comment-time';
      dateEl.textContent = formatShortDate(record.createdAt);
      meta.append(dateEl);
    }
    return meta;
  }

  function appendStudentSubmissionActions(actions, record) {
    if (embedded || isTeacher || !selected?.is_assignment || record.authorId !== userId) return;
    const studentEntry = assignmentResponsesByStudent.get(userId);
    if (isStudentSubmission(record)) {
      const delivery = resolveStudentSubmissionDeliveryState(record, {
        pendingPatches: studentEntry?.pendingPatches || [],
        review: studentEntry?.review || []
      });
      if (delivery.state === 'failed') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'unit-text-button';
        retryBtn.dataset.retrySubmission = record.id;
        retryBtn.dataset.testid = 'retry-submission-sync';
        retryBtn.textContent = 'Retry sync';
        retryBtn.onclick = async () => {
          retryBtn.disabled = true;
          try {
            if (delivery.jobId && typeof storage?.mediaSession?.retry === 'function') {
              await storage.mediaSession.retry(delivery.jobId).catch(() => {});
            }
            await storage?.studentResponseStore?.flushPending?.(selected.id);
            say('Retrying synchronization…');
          } catch (error) {
            say(error?.message || 'Could not retry synchronization.', true);
          } finally {
            retryBtn.disabled = false;
          }
        };
        actions.append(retryBtn);
      }
    }
    if (!isStudentSubmission(record)) return;
    const policy = currentPolicy({studentLocked: Boolean(studentEntry?.server?.locked)});
    const canEdit = record.purpose === 'writtenSubmission'
      ? policy.can('editWrittenSubmission')
      : policy.can('editVideoSubmission');
    if (!canEdit) return;
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'unit-text-button';
    editBtn.dataset.editSubmission = record.id;
    editBtn.textContent = 'Edit';
    editBtn.onclick = () => openComposer({
      purpose: record.purpose,
      editingRecord: record,
      parentId: null,
      targetLabel: record.purpose === 'writtenSubmission' ? 'Written submission' : 'Video submission'
    });
    actions.append(editBtn);
  }

  function appendLessonDiscussionActions(actions, record, studentId) {
    if (embedded || record.purpose !== 'discussion') return;
    const isOwn = record.authorId === userId && record.authorRole === (isTeacher ? 'teacher' : 'student');
    if (isOwn) {
      const delivery = resolveLessonCommentDeliveryState(record, {
        pendingItems: lessonPendingItems,
        reviewItems: lessonReviewItems
      });
      if (delivery.state === 'failed') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'unit-text-button';
        retryBtn.dataset.retryComment = record.id;
        retryBtn.dataset.testid = 'retry-comment-sync';
        retryBtn.textContent = 'Retry sync';
        retryBtn.onclick = async () => {
          retryBtn.disabled = true;
          try {
            if (delivery.jobId && typeof storage?.mediaSession?.retry === 'function') {
              await storage.mediaSession.retry(delivery.jobId).catch(() => {});
            }
            await commentController?.flushPending?.({lessonId: selected.id, classId: selected.class_id});
            say('Retrying synchronization…');
          } catch (error) {
            say(error?.message || 'Could not retry synchronization.', true);
          } finally {
            retryBtn.disabled = false;
          }
        };
        actions.append(retryBtn);
      }
      const policy = currentPolicy();
      const isVideoRecord = Boolean(record.content?.videos?.length);
      const canEdit = isTeacher
        ? (record.parentId ? policy.can('replyDiscussionComment') : policy.can('addDiscussionComment'))
        : (isVideoRecord ? policy.can('addVideoDiscussionComment') : policy.can('addTextDiscussionComment'));
      if (canEdit) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'unit-text-button';
        editBtn.dataset.editComment = record.id;
        editBtn.textContent = 'Edit';
        editBtn.onclick = () => openComposer({
          purpose: 'discussion',
          editingRecord: record,
          parentId: record.parentId || null,
          studentId: isTeacher && record.parentId ? (studentId || record.owner?.studentId || null) : null,
          videoInstanceId: record.videoInstanceId || null,
          timestampMs: record.timestampMs ?? null,
          targetLabel: record.authorName || 'comment'
        });
        actions.append(editBtn);
      }
      if (isTeacher || policy.can('addDiscussionComment')) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'unit-text-button';
        delBtn.dataset.deleteComment = record.id;
        delBtn.textContent = 'Delete';
        delBtn.onclick = () => {
          if (confirm('Delete this comment?')) {
            const replyStudentId = isTeacher && record.parentId ? (studentId || record.owner?.studentId || null) : null;
            void deleteLessonDiscussionComment(record, replyStudentId);
          }
        };
        actions.append(delBtn);
      }
    }
    const canReplyHere = !record.parentId &&
      currentPolicy().can('replyDiscussionComment') &&
      (!isTeacher || (record.authorRole === 'student' && Boolean(record.authorId)));
    if (canReplyHere) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'unit-text-button';
      replyBtn.textContent = 'Reply';
      replyBtn.onclick = () => openComposer({
        purpose: 'discussion',
        parentId: record.id,
        studentId: isTeacher && record.authorRole === 'student' ? record.authorId : null,
        targetLabel: record.authorName || 'comment'
      });
      actions.append(replyBtn);
    }
  }

  function groupSecondaryActions(actions) {
    const secondary = actions.querySelectorAll('[data-edit-comment], [data-edit-submission], [data-delete-comment]');
    const template = document.getElementById('studio-secondary-actions');
    if (!secondary.length || !(template instanceof HTMLTemplateElement) || !('popover' in HTMLElement.prototype)) return;
    const controls = document.importNode(template.content, true);
    const trigger = controls.querySelector('button');
    const menu = controls.querySelector('[popover]');
    if (!trigger || !(menu instanceof HTMLElement)) return;
    trigger.popoverTargetElement = menu;
    menu.append(...secondary);
    menu.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target instanceof Element && event.target.closest('button') && menu.matches(':popover-open')) menu.hidePopover();
    });
    actions.append(controls);
  }

  function renderRecordActions(record, {studentId, allowReplyAction}) {
    const actions = document.createElement('div');
    actions.className = 'unit-comment-actions';
    if (embedded && record.purpose === 'instruction' && onInstructionAction) {
      onInstructionAction(record, actions);
    }
    if (!embedded && record.purpose === 'instruction') {
      const dec = currentPolicy().actions.addDiscussionComment;
      if (dec.visible) {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'unit-text-button';
        replyBtn.dataset.instructionReply = record.id;
        replyBtn.textContent = 'Reply';
        replyBtn.disabled = !dec.enabled;
        replyBtn.title = dec.reason;
        replyBtn.onclick = () => {
          if (!currentPolicy().can('addDiscussionComment')) return;
          openComposer({purpose: 'discussion', parentId: null});
        };
        actions.append(replyBtn);
      }
    }
    appendStudentSubmissionActions(actions, record);
    if (allowReplyAction && !embedded && selected?.is_assignment && isStudentSubmission(record)) {
      const dec = currentPolicy().actions.replyDiscussionComment;
      if (dec.visible && (!isTeacher || Boolean(studentId))) {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'unit-text-button';
        replyBtn.dataset.submissionReply = record.id;
        replyBtn.textContent = 'Reply';
        replyBtn.disabled = !dec.enabled;
        replyBtn.title = dec.reason;
        replyBtn.onclick = () => {
          if (!currentPolicy().can('replyDiscussionComment')) return;
          openComposer({
            purpose: 'discussion',
            parentId: record.id,
            studentId: isTeacher ? studentId : null,
            targetLabel: record.purpose === 'writtenSubmission' ? 'Written submission' : 'Video submission'
          });
        };
        actions.append(replyBtn);
      }
    }
    appendLessonDiscussionActions(actions, record, studentId);
    if (!embedded) groupSecondaryActions(actions);
    return actions;
  }

  function videoPrimaryAndSecondaryLabels(record, placement, {integratedAuthorName, instruction, grouped}) {
    const rawTitle = String(placement?.title || '').trim();
    const meaningfulTitle = isMeaningfulVideoTitle(rawTitle) ? rawTitle : '';
    const showAuthor = !integratedAuthorName && showStudioCommentAuthor(record, {
      isAssignment: Boolean(selected?.is_assignment),
      commentsPrivate: lessonCommentsPrivate,
      isTeacher,
      grouped,
      viewerId: userId
    });
    const authorLabel = integratedAuthorName || (showAuthor ? (record.authorRole === 'teacher' ? 'Teacher' : (record.authorName || 'Student')) : '');
    if (authorLabel) {
      return {
        primaryLabel: authorLabel,
        secondaryTitle: meaningfulTitle || (record.purpose === 'videoSubmission' ? 'Video submission' : '')
      };
    }
    const fallback = instruction
      ? 'Instruction video'
      : record.purpose === 'videoSubmission'
        ? 'Video submission'
        : 'Video reply';
    return {
      primaryLabel: meaningfulTitle || fallback,
      secondaryTitle: ''
    };
  }

  function appendVideoCardContent(card, record, {grouped, integratedAuthorName, instruction}) {
    const placements = record.content?.videos || [];
    const dateText = record.createdAt ? formatShortDate(record.createdAt) : '';
    const extraMeta = renderRecordMeta(record, grouped, {
      integratedAuthorName: '',
      includeAuthor: false,
      includeDate: false,
      includeTimestamp: true
    });
    for (let i = 0; i < placements.length; i += 1) {
      const placement = placements[i];
      const {primaryLabel, secondaryTitle} = videoPrimaryAndSecondaryLabels(record, placement, {
        integratedAuthorName: i === 0 ? integratedAuthorName : '',
        instruction,
        grouped
      });
      const statusBadgeText = i === 0 && record.purpose !== 'videoSubmission' ? recordBadgeText(record) : '';
      const statusNode = statusBadgeText ? Object.assign(document.createElement('span'), {className: 'unit-comment-badge', textContent: statusBadgeText}) : null;
      card.append(createVideoThumbnailTile({
        assetId: placement.assetId,
        storage,
        primaryLabel,
        secondaryTitle,
        durationMs: placement.durationMs ?? null,
        dateText: i === 0 ? dateText : '',
        statusNode,
        active: !(isTeacher && selectedQuizStudentId) && focusedVideoInstanceId === placement.instanceId,
        onClick: () => loadStageVideo(record, placement)
      }));
    }
    if (extraMeta.childElementCount > 0) card.append(extraMeta);
  }

  function bindRecordCardSelection(card, selectCard) {
    card.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('button, a, input, textarea, select')) return;
      selectCard();
    });
    card.addEventListener('keydown', event => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectCard();
      }
    });
  }

  function buildRecordCardElement(record, isVideoRecord) {
    const card = document.createElement('article');
    const instruction = record.purpose === 'instruction';
    const isSelectedCard = Boolean(!(isTeacher && selectedQuizStudentId) && focusedRecord?.id === record.id);
    card.className = `unit-comment unit-comment-card${instruction ? ' is-instruction' : ' is-discussion-comment'}${isVideoRecord ? ' is-video-entry' : ' is-text-entry'}${isSelectedCard ? ' selected' : ''}`;
    card.dataset.commentId = record.id;
    card.dataset.commentPurpose = record.purpose;
    card.tabIndex = 0;
    if (record.status === 'draft') card.classList.add('is-draft');
    bindRecordCardSelection(card, () => loadStageVideo(record, record.content?.videos?.[0] || null));
    return {card, instruction};
  }

  function renderRecordCard(record, {grouped = false, studentId = null, allowReplyAction = false, integratedAuthorName = ''} = {}) {
    const isVideoRecord = Boolean(record.content?.videos?.length);
    const {card, instruction} = buildRecordCardElement(record, isVideoRecord);

    if (!embedded && integratedAuthorName && !instruction) {
      const avatar = document.createElement('span');
      avatar.className = 'studio-initials';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = integratedAuthorName.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
      card.append(avatar);
    }
    if (isVideoRecord) {
      appendVideoCardContent(card, record, {grouped, integratedAuthorName, instruction});
    } else {
      card.append(renderRecordMeta(record, grouped, {integratedAuthorName}));
      if (record.content?.richText?.length) {
        const body = document.createElement('div');
        body.className = 'unit-comment-body unit-comment-preview-wrap';
        renderCommentSidePreview(body, {rich_text: record.content.richText});
        card.append(body);
      }
    }
    const actions = renderRecordActions(record, {studentId, allowReplyAction});
    if (actions.childElementCount > 0) card.append(actions);
    return card;
  }

  function renderInstructionsSection() {
    if (!instructionsHeadingWrap) return null;
    instructionsHeadingWrap.hidden = false;
    if (instructionsChevron) instructionsChevron.textContent = instructionsExpanded ? '▾' : '▸';
    instructionsToggle?.setAttribute('aria-expanded', String(instructionsExpanded));

    const section = document.createElement('section');
    section.id = 'unit-assignment-instructions';
    section.className = 'unit-instructions-list';
    section.hidden = !instructionsExpanded;
    const {instructions} = partitionStudioDiscussion(instructionComments);
    for (const inst of instructions) {
      section.append(renderRecordCard(inst));
    }
    return section;
  }

  function renderFeedbackConflictNotice(studentId, entry) {
    if (!isTeacher) return null;
    const review = Array.isArray(entry?.feedbackReview) ? entry.feedbackReview : [];
    if (!review.length) return null;
    const notice = document.createElement('div');
    notice.className = 'unit-feedback-conflict';
    notice.dataset.testid = 'teacher-feedback-conflict';
    notice.setAttribute('role', 'alert');
    const msg = document.createElement('p');
    msg.textContent = review[0]?.error?.message || 'Another device changed this feedback. Your unsent local draft is preserved.';
    const actions = document.createElement('div');
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'unit-text-button';
    copyBtn.textContent = 'Copy local draft';
    copyBtn.onclick = async () => {
      const text = JSON.stringify(review.map(r => r.operation), null, 2);
      try {
        await navigator.clipboard?.writeText?.(text);
        say('Local feedback draft copied for comparison.');
      } catch {
        say('Copy failed. Review the preserved local draft before reloading.', true);
      }
    };
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'unit-text-button';
    reloadBtn.textContent = 'Discard local draft & load latest';
    reloadBtn.onclick = async () => {
      if (!teacherFeedbackStore) return;
      await teacherFeedbackStore.discardStudentReview(selected.id, studentId);
      const state = await teacherFeedbackStore.getStudentState(selected.id, studentId);
      applyFeedbackStoreStateToEntry(entry, state);
      renderComments();
      say('Loaded latest saved feedback.');
    };
    actions.append(copyBtn, reloadBtn);
    notice.append(msg, actions);
    return notice;
  }

  function formatQuizSubmissionStatusText(lifecycle) {
    if (lifecycle.state === 'submitted') {
      const formatted = lifecycle.submittedAt ? new Date(lifecycle.submittedAt).toLocaleString() : '';
      return formatted ? `Quiz submitted (${formatted}).` : 'Quiz submitted.';
    }
    if (lifecycle.state === 'submitting_local') {
      const syncState = lifecycle.pendingSubmitPatch?.sync_state || 'local_saved';
      if (syncState === 'failed') {
        return 'Submission failed to synchronize. Your answers and submission are preserved on this device.';
      }
      if (globalThis.navigator?.onLine === false || syncState === 'local_saved') {
        return 'Submitted locally. Waiting to synchronize when online.';
      }
      return 'Submitted locally. Synchronizing…';
    }
    if (lifecycle.state === 'ready_to_submit') {
      return `All ${lifecycle.totalQuestions} questions answered. Ready to submit.`;
    }
    return `${lifecycle.answeredCount} of ${lifecycle.totalQuestions} questions answered.`;
  }

  function renderStudentQuizSubmissionPanel() {
    const lifecycle = currentQuizLifecycle();
    if (!lifecycle || lifecycle.totalQuestions === 0) return null;
    const studentEntry = assignmentResponsesByStudent.get(userId);
    const policy = currentPolicy({studentLocked: Boolean(studentEntry?.server?.locked)});
    const card = document.createElement('section');
    card.className = 'unit-quiz-submission-card';
    card.dataset.quizSubmissionPanel = '1';
    card.dataset.testid = 'quiz-submission-panel';
    card.dataset.quizLifecycleState = lifecycle.state;

    const status = document.createElement('p');
    status.className = 'unit-quiz-submission-status';
    status.dataset.quizStatus = '1';
    status.dataset.testid = 'quiz-submission-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = formatQuizSubmissionStatusText(lifecycle);
    card.append(status);

    if (lifecycle.state === 'ready_to_submit') {
      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'primary small';
      submitBtn.dataset.submitQuiz = '1';
      submitBtn.dataset.testid = 'submit-quiz-button';
      submitBtn.textContent = submittingQuiz ? 'Submitting…' : 'Submit Quiz';
      const canSubmit = policy.can('submitQuiz') && !submittingQuiz;
      submitBtn.disabled = !canSubmit;
      submitBtn.title = canSubmit ? '' : (policy.reason('submitQuiz') || '');
      submitBtn.onclick = () => { void submitStudentQuiz(); };
      card.append(submitBtn);
    }

    return card;
  }

  function appendAssignmentStudentReplies(groupEl, entries, {studentId, parentIds}) {
    const remaining = entries.filter(c => !parentIds.has(c.parentId));
    for (const c of orderDiscussionThreads(remaining)) {
      const card = renderRecordCard(c, {grouped: isTeacher, studentId});
      if (c.parentId) card.classList.add('unit-comment-reply');
      groupEl.append(card);
    }
  }

  function collectAssignmentStudentGroups() {
    const threadsByStudent = new Map(
      lessonStudentThreads.filter(t => t?.student_id).map(t => [String(t.student_id), t])
    );
    const allStudentIds = new Set([
      ...assignmentResponsesByStudent.keys(),
      ...threadsByStudent.keys()
    ]);
    return [...allStudentIds].map(studentId => {
      const entry = assignmentResponsesByStudent.get(studentId) || null;
      const thread = threadsByStudent.get(studentId) || null;
      const threadEntries = orderDiscussionThreads([
        ...(thread?.comments || []),
        ...(thread?.replies || [])
      ]);
      const latestReply = threadEntries.filter(c=>c.authorRole==='student').reduce((max, c) => Math.max(max, Number(c?.createdAt) || 0), 0);
      const sortTime = Math.max(
        Number(entry?.server?.submitted_at || entry?.server?.started_at || 0),
        latestReply
      );
      return {studentId, entry, thread, threadEntries, sortTime};
    }).sort((a, b) => b.sortTime - a.sortTime || a.studentId.localeCompare(b.studentId));
  }

  function renderTeacherQuizStudentCard(studentId, studentName, entry) {
    const isSelected = selectedQuizStudentId === studentId;
    const card = document.createElement('article');
    card.className = `unit-comment unit-quiz-review-card${isSelected ? ' is-selected' : ''}`;
    card.dataset.quizStudentId = studentId;
    card.dataset.testid = 'teacher-quiz-student-card';
    const header = document.createElement('header');
    header.className = 'unit-quiz-review-header';
    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'unit-text-button unit-quiz-review-select';
    nameBtn.dataset.selectQuizStudent = studentId;
    nameBtn.dataset.testid = 'select-quiz-student';
    nameBtn.setAttribute('aria-pressed', String(isSelected));
    nameBtn.textContent = studentName;
    nameBtn.onclick = () => selectQuizStudentForReview(studentId);
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = entry.server?.submitted_at
      ? `Submitted ${new Date(entry.server.submitted_at).toLocaleString()}`
      : 'Submitted';
    header.append(nameBtn, meta);
    const actions = document.createElement('div');
    actions.className = 'unit-comment-actions';
    const reviewBtn = document.createElement('button');
    reviewBtn.type = 'button';
    reviewBtn.className = 'unit-text-button';
    reviewBtn.dataset.reviewQuizStudent = studentId;
    reviewBtn.textContent = isSelected ? 'Reviewing answers' : 'Review answers';
    reviewBtn.onclick = () => selectQuizStudentForReview(studentId);
    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'unit-text-button';
    replyBtn.dataset.action = 'reply';
    replyBtn.dataset.testid = 'quiz-overall-feedback-btn';
    replyBtn.textContent = 'Reply';
    replyBtn.onclick = () => openComposer({
      purpose: 'discussion',
      parentId: selected.id,
      studentId,
      targetLabel: studentName
    });
    actions.append(reviewBtn, replyBtn);
    card.append(header, actions);
    return card;
  }

  function renderStudentSubmissionReviewNotice(studentId, entry) {
    if (isTeacher || studentId !== userId || !Array.isArray(entry?.review) || !entry.review.length) return null;
    const reviewNotice = document.createElement('div');
    reviewNotice.className = 'unit-feedback-conflict';
    reviewNotice.dataset.testid = 'student-submission-review-notice';
    reviewNotice.setAttribute('role', 'status');
    const firstErr = entry.review[0]?.error?.message || 'A submission could not synchronize automatically.';
    const p = document.createElement('p');
    p.textContent = `Preserved for review (${entry.review.length}): ${firstErr} Open Saved work to compare or contact your teacher.`;
    reviewNotice.append(p);
    return reviewNotice;
  }

  function appendAssignmentStudentGroupBody({groupEl, studentId, entry, studentName, threadEntries, isQuiz}) {
    if (isQuiz) {
      if (isTeacher && entry) groupEl.append(renderTeacherQuizStudentCard(studentId, studentName, entry));
      for (const reply of threadEntries.filter(r => r.parentId === selected.id)) {
        const replyEl = renderRecordCard(reply, {grouped: true, studentId});
        replyEl.classList.add('unit-comment-reply');
        groupEl.append(replyEl);
      }
      appendAssignmentStudentReplies(groupEl, threadEntries, {studentId, parentIds: new Set([selected.id])});
      return groupEl.childNodes.length > 0;
    }

    const submissions = (entry?.submittedComments || [])
      .filter(isStudentSubmission)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const submissionIds = new Set();
    for (let i = 0; i < submissions.length; i += 1) {
      const sub = submissions[i];
      submissionIds.add(sub.id);
      groupEl.append(renderRecordCard(sub, {
        grouped: isTeacher,
        studentId,
        allowReplyAction: true
      }));
      for (const reply of threadEntries.filter(r => r.parentId === sub.id)) {
        const replyEl = renderRecordCard(reply, {grouped: true, studentId});
        replyEl.classList.add('unit-comment-reply');
        groupEl.append(replyEl);
      }
    }
    appendAssignmentStudentReplies(groupEl, threadEntries, {studentId, parentIds: submissionIds});
    return true;
  }

  async function reviewStudent(target,row) {
    const ack=await commentController.request(
      `/api/classes-data/lessons/${encodeURIComponent(target.id)}/student-comments/${encodeURIComponent(row.studentId)}/review`,
      {method:'POST', body:JSON.stringify({
        class_id:target.class_id, expected_student_revision:row.thread?.student_revision ?? 0,
        expected_response_revision:row.entry?.server?.student_revision ?? 0, done:!row.reviewed
      })}
    );
    if (destroyed || selected!==target) return;
    say('');
    const thread=lessonStudentThreads.find(t=>t.student_id===row.studentId);
    if ((thread?.student_revision??0)!==(row.thread?.student_revision??0) ||
        assignmentResponsesByStudent.get(row.studentId)?.server?.student_revision!==row.entry?.server?.student_revision) {
      await loadComments({force:true});
      return;
    }
    if (thread) thread.reviewed_at=ack.reviewed_at;
    else lessonStudentThreads.push({...ack,comments:[],replies:[]});
    const groups=assignmentRows(isCanonicalQuizSelected());
    const reviewed=groups.filter(g=>g.reviewed).length;
    onReviewCounts?.(target,{remaining:groups.length-reviewed,reviewed,unknown:0});
    renderComments();
  }

  function submissionDetail(submissions,quiz,sortTime) {
    const kinds=new Set(submissions.map(c=>c.purpose==='videoSubmission'?'Video':'Written'));
    const type=quiz?'Quiz':[...kinds].join(' + ')||'Discussion';
    return [type,sortTime && formatShortDate(sortTime)].filter(Boolean).join(' · ');
  }

  function assignmentRows(isQuiz) {
    const rows=[];
    for (const group of collectAssignmentStudentGroups()) {
      const {studentId,entry,thread,threadEntries,sortTime}=group;
      const submissions=(entry?.submittedComments||[]).filter(isStudentSubmission);
      const quiz=isQuiz && entry?.server?.submitted_at!=null;
      if (!submissions.length && !quiz && !threadEntries.length && !entry?.feedbackReview?.length) continue;
      const studentName=entry?.server?.student_name || thread?.student_name || 'Student';
      rows.push({...group,studentName,first:submissions[0]||threadEntries.find(c=>c.authorRole==='student'),reviewed:thread?.reviewed_at!=null,
        detail:submissionDetail(submissions,quiz,sortTime),
        render(groupEl){
          const conflict=entry && renderFeedbackConflictNotice(studentId,entry);
          if (conflict) groupEl.append(conflict);
          appendAssignmentStudentGroupBody({groupEl,studentId,entry,studentName,threadEntries,isQuiz});
        }
      });
    }
    return rows.sort((a,b)=>Number(a.reviewed)-Number(b.reviewed) ||
      (b.thread?.reviewed_at||0)-(a.thread?.reviewed_at||0));
  }

  function renderAssignmentSubmissions() {
    const frag = document.createDocumentFragment();
    const isQuiz = isCanonicalQuizSelected();
    const quizCard = !isTeacher ? renderStudentQuizSubmissionPanel() : null;
    if (quizCard) frag.append(quizCard);
    if (isTeacher && isQuiz && selectedQuizStudentId && !assignmentResponsesByStudent.has(selectedQuizStudentId)) {
      selectedQuizStudentId = null;
    }

    if (evaluation) {
      studentList(frag,selected,assignmentRows(isQuiz));
      return frag;
    }
    for (const {studentId, entry, thread, threadEntries} of collectAssignmentStudentGroups()) {
      const groupEl = document.createElement('section');
      groupEl.className = 'unit-student-group';
      groupEl.dataset.studentId = studentId;
      const studentName = entry?.server?.student_name || thread?.student_name || 'Student';
      const conflictNotice = entry ? renderFeedbackConflictNotice(studentId, entry) : null;
      if (conflictNotice) groupEl.append(conflictNotice);
      const reviewNotice = renderStudentSubmissionReviewNotice(studentId, entry);
      if (reviewNotice) groupEl.append(reviewNotice);
      if (appendAssignmentStudentGroupBody({groupEl, studentId, entry, studentName, threadEntries, isQuiz})) {
        frag.append(groupEl);
      }
    }
    return frag;
  }

  function appendLegacyTeacherComments(frag, comments) {
    if (!comments.length) return;
    const legacySection = document.createElement('section');
    legacySection.className = 'unit-legacy-teacher-group';
    legacySection.dataset.testid = 'legacy-teacher-comments';
    for (const comment of comments) {
      const card = renderRecordCard(comment);
      if (comment.parentId) card.classList.add('unit-comment-reply');
      legacySection.append(card);
    }
    frag.append(legacySection);
  }

  function renderGroupedStudentSection(group, section = document.createElement('section')) {
    section.className = 'unit-student-group';
    section.dataset.studentId = group.studentId;
    let integratedStudent = false;
    for (const entry of group.entries) {
      const isFirstStudentEntry = !integratedStudent && entry.authorRole === 'student' && !entry.parentId;
      if (isFirstStudentEntry) integratedStudent = true;
      const card = renderRecordCard(entry, {
        grouped: true,
        studentId: group.studentId,
        integratedAuthorName: !evaluation && isFirstStudentEntry ? group.studentName : ''
      });
      if (entry.parentId) card.classList.add('unit-comment-reply');
      section.append(card);
    }
    return section;
  }

  function renderLessonDiscussion() {
    const frag = document.createDocumentFragment();
    if (evaluation || !lessonCommentsPrivate) {
      const {groups, legacyTeacherComments} = groupPublicLessonDiscussion({
        teacherComments: lessonTeacherComments,
        studentThreads: evaluation ? lessonStudentThreads.map(thread=>({
          ...thread,comments:(thread.comments||[]).filter(c=>c.status!=='draft')
        })) : lessonStudentThreads
      });
      if (evaluation) {
        studentList(frag,selected,groups.map(group=>({
          studentId:group.studentId,studentName:group.studentName,count:group.comments.length,first:group.comments[0],
          detail:formatShortDate(group.latest),render:section=>renderGroupedStudentSection(group,section)
        })));
      } else {
        for (const group of groups) frag.append(renderGroupedStudentSection(group));
      }
      appendLegacyTeacherComments(frag, legacyTeacherComments);
      return frag;
    }

    // Student private lesson view: preserve own-name suppression and legacy teacher comments.
    const ownEntries = [
      ...lessonTeacherComments,
      ...lessonStudentThreads.flatMap(t => [...(t.comments || []), ...(t.replies || [])])
    ];
    for (const c of orderDiscussionThreads(ownEntries)) {
      const card = renderRecordCard(c);
      if (c.parentId) card.classList.add('unit-comment-reply');
      frag.append(card);
    }
    return frag;
  }

  function renderComments() {
    if (!commentsContainer) return;
    const focusedSearch = commentsContainer.querySelector('[data-student-search]:focus');
    const savedScroll = commentsContainer.scrollTop;
    commentsContainer.replaceChildren();
    const instSection = renderInstructionsSection();
    if (instSection) commentsContainer.append(instSection);
    if (!embedded) {
      const responses = selected?.is_assignment ? renderAssignmentSubmissions() : renderLessonDiscussion();
      if (discussionHeading) {
        discussionHeading.textContent = discussionTitle();
        commentsContainer.append(discussionHeading);
      }
      commentsContainer.append(responses);
      if (evaluation) {
        commentsContainer.scrollTop=savedScroll;
        focusedSearch?.focus({preventScroll:true});
      }
    }
    syncActionButtons();
    refreshQueuedNotice();
  }

  async function loadTeacherAssignmentResponses(target,cached,current) {
    const route='/api/classes-data/teacher/responses/'+encodeURIComponent(target.id);
    const {responses=[]}=await apiJson(route+'?class_id='+encodeURIComponent(target.class_id));
    if(!current())return cached;
    const visible=new Set(responses.map(row=>String(row.student_id)));
    await teacherFeedbackStore?.pruneResponses?.(target.class_id,target.id,visible);
    const nextMap=new Map([...cached].filter(([id])=>visible.has(id)));
    const queue=responses.values();
    async function readStudent(){
      for(const meta of queue){
        if(!current())return;
        const prior=cached.get(meta.student_id)?.server;
        if(prior&&prior.student_revision===meta.student_revision&&prior.teacher_revision===meta.teacher_revision&&
            prior.updated_at===meta.updated_at&&prior.assignment_version===meta.assignment_version){
          nextMap.get(meta.student_id).server={...prior,...meta};
          continue;
        }
        const {response}=await apiJson(route+'/'+encodeURIComponent(meta.student_id));
        if(!current())return;
        if(!response){nextMap.delete(meta.student_id);continue;}
        const empty={schemaVersion:RECORD_SCHEMA_VERSION,comments:[],annotations:[]};
        const entry={server:{...meta,...response},submittedComments:response.submitted_data?.comments||[],
          teacherFeedbackDoc:response.teacher_feedback_data||empty,publishedFeedbackDoc:response.published_feedback_data||empty};
        await syncFeedbackStore(meta.student_id,entry);
        nextMap.set(meta.student_id,entry);
      }
    }
    await Promise.all(Array.from({length:Math.min(4,responses.length)},readStudent));
    return nextMap;
  }

  function applyPendingStudentPatches(serverComments, pendingPatches) {
    const merged = [...serverComments];
    for (const item of pendingPatches || []) {
      const appended = item?.patch?.appendComment;
      if (appended && !merged.some(c => c.id === appended.id)) merged.push(appended);
      const updated = item?.patch?.updateComment;
      if (updated) {
        const idx = merged.findIndex(c => c.id === updated.id);
        if (idx >= 0) merged[idx] = updated;
      }
      const deletedId = item?.patch?.deleteCommentId;
      if (deletedId) {
        const idx = merged.findIndex(c => c.id === deletedId);
        if (idx >= 0) merged.splice(idx, 1);
      }
    }
    return merged;
  }

  function buildLocalStudentResponseEntry(record, emptyFeedback) {
    const server = record?.server || null;
    const pendingPatches = record?.pending_patches || [];
    const review = record?.review || [];
    const mergedComments = applyPendingStudentPatches(server?.submitted_data?.comments || [], pendingPatches);
    if (!server && !mergedComments.length && !pendingPatches.length && !review.length) return null;
    return {
      server,
      submittedComments: mergedComments,
      pendingPatches,
      review,
      teacherFeedbackDoc: null,
      publishedFeedbackDoc: server?.published_feedback_data || emptyFeedback
    };
  }

  async function loadStudentAssignmentResponses({localOnly = false} = {}) {
    const nextMap = new Map();
    const emptyFeedback = {schemaVersion: RECORD_SCHEMA_VERSION, comments: [], annotations: []};
    if (storage?.studentResponseStore?.getResponse) {
      const record = await storage.studentResponseStore.getResponse(selected.id, {refresh: !localOnly});
      const entry = buildLocalStudentResponseEntry(record, emptyFeedback);
      if (entry) nextMap.set(userId, entry);
      return nextMap;
    }
    const res = await apiJson(`/api/classes-data/student/responses/${encodeURIComponent(selected.id)}`);
    if (res.response) {
      nextMap.set(userId, {
        server: res.response,
        submittedComments: res.response.submitted_data?.comments || [],
        pendingPatches: [],
        review: [],
        teacherFeedbackDoc: null,
        publishedFeedbackDoc: res.response.published_feedback_data || emptyFeedback
      });
    }
    return nextMap;
  }

  function applySyncedDiscussionState(state) {
    lessonTeacherComments = state?.teacher_comments || [];
    lessonStudentThreads = state?.student_threads || [];
    lessonTeacherRevision = state?.teacher_revision ?? 0;
    lessonCommentsPrivate = Boolean(state?.comments_private || selected?.is_assignment);
  }

  async function syncDiscussionThreads(current, {force = false, manifest = null, localOnly = false} = {}) {
    if (!commentController || !selected) return {changed: false};
    const isPrivate = Boolean(selected.is_assignment || selected.comments_private);
    const path = `/api/classes-data/lessons/${encodeURIComponent(selected.id)}/comments?class_id=${encodeURIComponent(selected.class_id)}${isPrivate ? '&private=1' : ''}`;
    if (await refreshLocalLessonProjection()) {
      if (!current()) return {changed: false};
      renderComments();
      if (localOnly) return {changed: true};
    }
    if (!current() || localOnly || studioConnectivity.isOffline()) return {changed: false};
    const {state, changed} = await commentController.sync(path, {force, manifest});
    if (!current()) return {changed: false};
    if (typeof commentController.getLocalState === 'function') {
      await refreshLocalLessonProjection();
    } else {
      applySyncedDiscussionState(state);
    }
    return {changed};
  }

  let responseGeneration=0;
  function showLoading() { if (!evaluation) say('Loading…'); }
  async function loadComments({silent = false, force = false, manifest = null, localOnly = false} = {}) {
    if (destroyed || !selected || embedded) return {changed: false};
    const target=selected,generation=++responseGeneration;
    const current=()=>!destroyed&&selected===target&&generation===responseGeneration;
    if (!silent) showLoading();
    try {
      if (selected.is_assignment) {
        const isTeacherQuiz = Boolean(isTeacher && (
          isCanonicalQuizAssignment(target) || hasCanonicalQuizQuestions(target)
        ));
        let cached=isTeacher
          ? await teacherFeedbackStore?.cachedResponses?.(target.class_id,target.id)||new Map()
          : await loadStudentAssignmentResponses({localOnly:true});
        if (isTeacherQuiz && cached.size) {
          cached = new Map([...cached].filter(([, entry]) => entry?.server?.submitted_at != null));
        }
        if(!current())return {changed:false};
        assignmentResponsesByStudent=cached;
        await refreshLocalLessonProjection();
        if(!current())return {changed:false};
        syncAnsweredQuizAnswers();
        enforceStudentQuizGate();
        renderComments();
        syncEvaluationContext();
        if(!silent)say('');
        if(localOnly||studioConnectivity.isOffline())return {changed:true};
        const [fresh]=await Promise.all([
          isTeacher?loadTeacherAssignmentResponses(target,cached,current):loadStudentAssignmentResponses(),
          syncDiscussionThreads(current, {force, manifest, localOnly: false}).catch(() => ({changed: false}))
        ]);
        if(!current())return {changed:false};
        assignmentResponsesByStudent=fresh;
        syncAnsweredQuizAnswers();
        enforceStudentQuizGate();
        renderComments();
        syncEvaluationContext();
        return {changed:true};
      }
      if (!commentController) return {changed: false};
      const result = await syncDiscussionThreads(current, {force, manifest, localOnly});
      if (!current()) return {changed: false};
      renderComments();
      if (!silent) {
        say(!localOnly && studioConnectivity.isOffline() ? 'Offline. Showing work saved on this device.' : '');
      }
      return result;
    } catch (error) {
      if(!current())return {changed:false};
      if(target.is_assignment&&[401,403,404].includes(error?.status)){
        assignmentResponsesByStudent.clear();
        renderComments();
        if(isTeacher)await teacherFeedbackStore?.pruneResponses?.(target.class_id,target.id,new Set());
      }
      if (!destroyed && ([401, 403, 404].includes(error?.status) || error?.cacheInvalidated)) {
        lessonTeacherComments = [];
        lessonStudentThreads = [];
        lessonTeacherRevision = 0;
        lessonCommentsPrivate = Boolean(selected?.is_assignment || selected?.comments_private);
        if (typeof commentController?.getLocalState === 'function') {
          await refreshLocalLessonProjection();
        }
        renderComments();
      }
      if (!silent) say(error?.message || 'Could not load discussion.', true);
      return {changed: false};
    }
  }

  function discussionTitle() {
    if (embedded) return 'Instructions';
    if (!selected?.is_assignment) return evaluation ? 'Student comments' : 'Discussion';
    return isTeacher ? 'Student submissions' : 'Your responses';
  }

  function updateEntryChrome() {
    const eyebrow = $('[data-eyebrow]');
    const titleEl = $('[data-title]');
    if (eyebrow) eyebrow.textContent = selected?.is_assignment ? 'ASSIGNMENT' : 'LESSON';
    if (titleEl) titleEl.textContent = selected?.title || '';
    if (embedded && discussionHeading) discussionHeading.textContent = discussionTitle();
    if (quickBar) quickBar.hidden = embedded;

    const noticeEl = $('[data-assignment-notice]');
    if (noticeEl) {
      const notice = selected?.is_assignment ? summarizeAssignmentNotice(selected) : null;
      noticeEl.textContent = notice?.summaryText || '';
      noticeEl.hidden = !notice?.summaryText;
    }
  }

  function reconcileStageSelection(orderedInstructions) {
    const allRecords = [...orderedInstructions, ...allVisibleComments()];
    const retainedRecord = focusedRecord ? allRecords.find(c => c?.id === focusedRecord.id) || null : null;
    if (!retainedRecord) {
      const firstInstruction = orderedInstructions[0] || null;
      loadStageVideo(firstInstruction, firstInstruction?.content?.videos?.[0] || null);
      return;
    }
    const retainedPlacement = focusedVideoInstanceId
      ? (retainedRecord.content?.videos || []).find(v => v.instanceId === focusedVideoInstanceId) || null
      : (retainedRecord.content?.videos?.[0] || null);
    if ((retainedPlacement?.instanceId || null) === (focusedVideoInstanceId || null)) {
      focusedRecord = retainedRecord;
      renderStageText(retainedRecord);
      syncEvaluationContext();
      renderOrdinaryMarkers();
      syncActionButtons();
      onStageTargetChange?.();
    } else {
      loadStageVideo(retainedRecord, retainedPlacement, {preserveQuizStudent: true});
    }
  }

  function applyEntry(nextEntry) {
    const switchingEntry = (nextEntry?.id ?? null) !== (selected?.id ?? null);
    if (switchingEntry) selectedQuizStudentId = null;
    selected = nextEntry ? structuredClone(nextEntry) : null;
    if (switchingEntry) {
      answeredQuizAnswers.clear();
    }
    instructionComments = (Array.isArray(selected?.comments) ? selected.comments : [])
      .filter(c => c && isStudioInstruction(c));
    instructionAnnotations = (Array.isArray(selected?.annotations) ? selected.annotations : [])
      .filter(a => a && (a.purpose === 'timedInstruction' || a.purpose === 'quizQuestion'));
    updateEntryChrome();

    clearTimeout(participationTimer);
    const nextChange = studioParticipationNextChange(selected, {isTeacher});
    if (nextChange != null) {
      participationTimer = setTimeout(() => syncActionButtons(), Math.min(2_147_000_000, Math.max(1000, nextChange - Date.now())));
    }

    const {instructions: orderedInstructions} = partitionStudioDiscussion(instructionComments);
    reconcileStageSelection(orderedInstructions);
    renderComments();
    if (!embedded) void loadComments();
  }

  function bindControlEvents() {
    instructionsToggle?.addEventListener('click', () => {
      instructionsExpanded = !instructionsExpanded;
      renderComments();
    });
    fixedAddInstructionButton?.addEventListener('click', () => {
      openComposer({purpose: 'instruction', parentId: null});
    });
    openComposerButton?.addEventListener('click', () => {
      const purpose = selected?.is_assignment ? 'submission' : 'discussion';
      if (purpose === 'discussion' && !currentPolicy().can('addDiscussionComment')) return;
      openComposer({purpose, parentId: null});
    });
    feedbackButton?.addEventListener('click', handleFeedbackButtonClick);
    $('[data-refresh]')?.addEventListener('click', () => void refreshWithReleaseCheck(() => loadComments({force: true})));
    closeComposerButton?.addEventListener('click', closeComposer);
    cancelReplyButton?.addEventListener('click', () => {
      if (composerIntent) {
        if (!currentPolicy().can('addDiscussionComment')) {
          closeComposer();
          return;
        }
        const previousIntent = composerIntent;
        clearActiveDraft(previousIntent);
        composerIntent = {...composerIntent, parentId: null, studentId: null, targetLabel: ''};
        if (replyBanner) replyBanner.hidden = true;
        persistDraft();
      }
    });
    captureButton?.addEventListener('click', () => {
      capturedMs = convertSecondsToMs(player.currentTime || 0);
      if (capturedLabel) capturedLabel.textContent = `At ${time(convertMsToSeconds(capturedMs))}`;
      persistDraft();
    });
    uploadButton?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      if (isStudentAssignmentVideoIntent() || isLessonDiscussionVideoIntent() || isInstructionVideoIntent()) {
        const isLesson = isLessonDiscussionVideoIntent();
        const isInstruction = isInstructionVideoIntent();
        openVideoPopup({
          file,
          src: null,
          assetId: null,
          title: file.name || (isInstruction ? 'Review instruction video' : (isLesson ? 'Review video before posting' : 'Review video before submitting')),
          storage,
          onUse: async acceptedFile => {
            acceptedFile.recordingSource = 'uploaded';
            if (isInstruction) await acceptAndDisplayInstructionVideo(acceptedFile);
            else if (isLesson) await acceptAndDisplayLessonVideo(acceptedFile);
            else await acceptAndDisplayStudentVideo(acceptedFile);
          }
        });
        return;
      }
      clearPendingVideo();
      pendingFile = file;
      pendingPreviewUrl = URL.createObjectURL(file);
      if (videoSelectedEl) videoSelectedEl.textContent = file.name || 'Video selected';
      if (previewButton) previewButton.hidden = false;
      if (removeVideoButton) removeVideoButton.hidden = false;
      syncComposerSeparation();
    });
    recordButton?.addEventListener('click', handleRecordButtonClick);
    previewButton?.addEventListener('click', () => {
      if (pendingPreviewUrl) {
        openVideoPopup({
          file: pendingFile,
          src: pendingPreviewUrl,
          assetId: null,
          title: pendingFile?.name || 'Video preview',
          storage,
          onUse: null
        });
      }
    });
    removeVideoButton?.addEventListener('click', clearPendingVideo);
    saveDraftButton?.addEventListener('click', () => void submitComposer('draft'));
    form?.addEventListener('submit', event => {
      event.preventDefault();
      void submitComposer('published');
    });
    $('[data-close-overlay]')?.addEventListener('click', () => {
      if (replyOverlay) replyOverlay.hidden = true;
      if (overlayVideo) { overlayVideo.pause(); overlayVideo.removeAttribute('src'); overlayVideo.load(); }
      if (overlayTitle) overlayTitle.textContent = 'Video reply';
    });
  }

  function openEmbeddedFeedbackEditor() {
    const purpose = options.isQuizMode?.() ? 'quizQuestion' : 'timedInstruction';
    teacherEvaluation?.open({
      key: JSON.stringify([selected.id, focusedVideoInstanceId]),
      title: selected.title || 'Instruction',
      owner: currentOwner(),
      authorId: userId || 'teacher',
      purpose,
      videoInstanceId: focusedVideoInstanceId,
      entries: activeAnnotationsForVideo(focusedVideoInstanceId),
      canView: () => true,
      canEdit: () => currentPolicy().can(purpose === 'quizQuestion' ? 'addQuizQuestion' : 'addTimedInstruction'),
      seek: sec => seek(sec),
      ...(typeof onAcceptTimedInstructionVideo === 'function'
        ? {acceptVideo: ({file: videoFile, annotation}) => onAcceptTimedInstructionVideo({file: videoFile, annotation})}
        : {}),
      save: async (annotation, remove) => {
        const isQuizSave = Boolean(embedded && options.isQuizMode?.());
        const next = instructionAnnotations.filter(a =>
          a.id !== annotation.id && (!isQuizSave || a.purpose !== 'timedInstruction')
        );
        if (!remove) next.push(annotation);
        if (onSaveInstructionRecords) {
          await onSaveInstructionRecords({comments: instructionComments, annotations: next, isQuizSave});
        }
        instructionAnnotations = next;
        return next.filter(a => a.videoInstanceId === focusedVideoInstanceId);
      }
    }, {createNew: true});
  }

  function handleFeedbackButtonClick() {
    if (embedded) {
      openEmbeddedFeedbackEditor();
      return;
    }
    if (selected?.is_assignment && isTeacher && focusedRecord?.purpose === 'videoSubmission') {
      const studentId = focusedRecord.authorId;
      teacherEvaluation?.open({
        key: JSON.stringify([selected.id, focusedVideoInstanceId]),
        title: selected.title || 'Feedback',
        owner: currentOwner(studentId),
        authorId: userId || 'teacher',
        purpose: 'timedFeedback',
        videoInstanceId: focusedVideoInstanceId,
        entries: activeAnnotationsForVideo(focusedVideoInstanceId),
        canView: () => true,
        canEdit: () => currentPolicy().can('addTimedFeedback'),
        seek: sec => seek(sec),
        acceptVideo: ({file: videoFile, annotation}) => acceptStudentTimedFeedbackVideo(studentId, videoFile, annotation),
        save: (annotation, remove) => saveStudentTimedFeedbackAnnotation(studentId, annotation, remove)
      }, {createNew: true});
      return;
    }
    if (!currentPolicy().can('addTimedDiscussionComment')) return;
    const timedParentId = selected?.is_assignment && focusedRecord?.purpose === 'videoSubmission'
      ? focusedRecord.id
      : null;
    openComposer({
      purpose: 'discussion',
      parentId: timedParentId,
      videoInstanceId: focusedVideoInstanceId,
      timestampMs: convertSecondsToMs(player.currentTime || 0)
    });
  }

  function handleRecordButtonClick() {
    recordingActive = true;
    const isSub = isAssignmentSubmissionIntent(composerIntent);
    const isStudentVideo = isStudentAssignmentVideoIntent();
    const isLessonVideo = isLessonDiscussionVideoIntent();
    const isInstructionVideo = isInstructionVideoIntent();
    const immediateVideoAcceptance = isStudentVideo || isLessonVideo || isInstructionVideo;
    const timeLimitSeconds = isSub
      ? (selected?.assessment?.time_limit_seconds ?? selected?.time_limit_seconds ?? null)
      : null;
    const continuousRecording = isSub
      ? Boolean(selected?.assessment?.continuous_recording || selected?.continuous_recording_only)
      : false;
    void recordStudentSubmission({
      submitLabel: immediateVideoAcceptance ? 'Use video' : 'Attach video',
      maxDurationSeconds: timeLimitSeconds,
      continuousRecordingOnly: continuousRecording,
      onClose: () => { recordingActive = false; },
      onSubmit: async recordedFile => {
        recordedFile.recordingSource = 'camera';
        if (isInstructionVideo) {
          await acceptAndDisplayInstructionVideo(recordedFile);
          return;
        }
        if (isStudentVideo) {
          await acceptAndDisplayStudentVideo(recordedFile);
          return;
        }
        if (isLessonVideo) {
          await acceptAndDisplayLessonVideo(recordedFile);
          return;
        }
        clearPendingVideo();
        pendingFile = recordedFile;
        pendingPreviewUrl = URL.createObjectURL(recordedFile);
        if (videoSelectedEl) videoSelectedEl.textContent = recordedFile.name || 'Recorded video';
        if (previewButton) previewButton.hidden = false;
        if (removeVideoButton) removeVideoButton.hidden = false;
        syncComposerSeparation();
      }
    }).catch(() => { recordingActive = false; });
  }

  bindControlEvents();

  const unsubscribeStudentResponses = !embedded && !isTeacher && storage?.studentResponseStore?.subscribe
    ? storage.studentResponseStore.subscribe(detail => {
      if (destroyed || !selected?.is_assignment) return;
      if (Array.isArray(detail?.assignmentIds) && detail.assignmentIds.includes(selected.id) &&
          ['sync', 'queued', 'status', 'review', 'refresh'].includes(detail.reason)) {
        void loadComments({silent: true, localOnly: true});
      }
    })
    : null;

  const unsubscribeLessonComments = !embedded && commentController?.subscribe
    ? commentController.subscribe(changedKey => {
      if (destroyed || !selected) return;
      const expectedKey = JSON.stringify([selected.class_id, selected.id]);
      if (changedKey === expectedKey) {
        void refreshLocalLessonProjection().then(() => {
          if (!destroyed) renderComments();
        });
      }
    })
    : null;

  function subscribeTeacherFeedbackUpdates() {
    if (embedded || !isTeacher || !teacherFeedbackStore?.subscribe) return null;
    return teacherFeedbackStore.subscribe(detail => {
      if (destroyed || !selected?.is_assignment) return;
      if (detail?.assignmentId && String(detail.assignmentId) !== String(selected.id)) return;
      const targetStudentIds = detail?.studentId
        ? [String(detail.studentId)]
        : [...assignmentResponsesByStudent.keys()];
      void Promise.all(targetStudentIds.map(async sid => {
        const entry = assignmentResponsesByStudent.get(sid);
        if (!entry) return;
        const state = await teacherFeedbackStore.getStudentState(selected.id, sid);
        applyFeedbackStoreStateToEntry(entry, state);
      })).then(() => {
        if (!destroyed) {
          renderComments();
          if (focusedRecord?.purpose === 'videoSubmission' && focusedVideoInstanceId) {
            syncEvaluationContext();
          }
        }
      });
    });
  }

  const unsubscribeTeacherFeedback = subscribeTeacherFeedbackUpdates();

  const resumeDiscussion=()=>void loadComments({silent:true});
  if(!embedded)globalThis.window?.addEventListener?.('still-studio-online',resumeDiscussion);
  if (selected) applyEntry(selected);

  return {
    player,
    evaluationPanel: teacherEvaluation,
    updateEntry(next) {
      if (destroyed) return false;
      applyEntry(next);
      return true;
    },
    updateEntryComments(next) {
      return this.updateEntry(next);
    },
    syncSilent(manifest = null) {
      return loadComments({silent: true, manifest});
    },
    hasPendingWork() {
      return Boolean(
        posting ||
        recordingActive ||
        (composerOpen && (pendingFile || hasUnsavedComposerDraft(currentComposerDraftPayload().draft))) ||
        teacherEvaluation?.hasPendingWork?.()
      );
    },
    isRecording() {
      return Boolean(recordingActive || teacherEvaluation?.isRecording?.());
    },
    getTarget() {
      if (destroyed || !selected || embedded) return null;
      return {
        classId: selected.class_id,
        itemId: selected.id,
        isPrivate: Boolean(selected.is_assignment || lessonCommentsPrivate)
      };
    },
    hasInstructionVideo() {
      return Boolean(focusedRecord?.purpose === 'instruction' && focusedVideoInstanceId);
    },
    seekTo(seconds) {
      if (!destroyed) seek(seconds);
    },
    syncQuizMode() {
      if (!destroyed) {
        syncEvaluationContext();
        syncActionButtons();
        onStageTargetChange?.();
      }
    },
    destroy() {
      globalThis.window?.removeEventListener?.('still-studio-online',resumeDiscussion);
      destroyed = true;
      clearTimeout(participationTimer);
      clearPendingVideo();
      composerEditor.cancelPending();
      unsubscribeStudentResponses?.();
      unsubscribeLessonComments?.();
      unsubscribeTeacherFeedback?.();
      if (ownsCommentController && !posting) commentController?.close();
      if (ownsTeacherFeedbackStore && !posting) teacherFeedbackStore?.close();
      transportAbort.abort();
      teacherEvaluation?.destroy();
      howToEdit.destroy();
      stageDownload?.destroy();
      unbindStudioAspect?.();
      clearMediaPlayer(player);
      player.pause();
      player.removeAttribute('src');
      player.load();
      root.replaceChildren();
    }
  };
}
