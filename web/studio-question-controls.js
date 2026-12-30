// Canonical Studio quiz question controls and mode-switch helpers.
// Uses shared/classes-data/quiz.js and studio-records.js with zero legacy converters.
import {uid} from './core.js';
import {
  buildQuizModeSwitchPatch,
  isQuizAssignment,
  listQuizQuestions,
  quizKindOf,
  resolveQuizVideoPlacement,
  validateQuizQuestionPayload
} from '../shared/classes-data/quiz.js';
import {
  commentDisplayText,
  convertSecondsToMs,
  createRichTextParagraph,
  validateAnnotation
} from '../shared/classes-data/studio-records.js';

export {isQuizAssignment};

export function listQuizVideoCandidates(item) {
  const comments = Array.isArray(item?.comments) ? item.comments : [];
  const candidates = [];
  for (const comment of comments) {
    if (!comment || comment.purpose !== 'instruction') continue;
    for (const placement of Array.isArray(comment.content?.videos) ? comment.content.videos : []) {
      if (!placement?.instanceId || !placement?.assetId) continue;
      candidates.push({
        commentId: comment.id,
        videoInstanceId: placement.instanceId,
        assetId: placement.assetId,
        durationMs: placement.durationMs ?? null,
        label: placement.title || commentDisplayText(comment) || 'Instruction video'
      });
    }
  }
  return candidates;
}

export function resolveQuizVideoSelection(item, preferredVideoInstanceId = null) {
  return resolveQuizVideoPlacement(item, preferredVideoInstanceId);
}

export function quizSwitchBlocker(item, {readOnly = false, isLocked = false} = {}) {
  if (!item || (item.type !== 'assignment' && item.library_type !== 'assignment')) {
    return 'Quiz mode is only available for assignments.';
  }
  if (readOnly) return 'This view is read-only.';
  if (isLocked) return 'Cannot switch quiz mode on an assignment with student activity.';
  return null;
}

export function requiresModeSwitchConfirmation(item, targetType, targetQuizKind = 'video') {
  const currentlyQuiz = isQuizAssignment(item);
  const currentKind = quizKindOf(item);
  if (targetType === 'quiz' && !currentlyQuiz) {
    const timedCount = (Array.isArray(item?.annotations) ? item.annotations : [])
      .filter(a => a && a.purpose === 'timedInstruction').length;
    const hasSubmissionRules = item?.assessment?.type === 'submission' && (
      item.assessment.timed_recording ||
      item.assessment.continuous_recording ||
      item.assessment.max_attempts != null
    );
    return timedCount > 0 || hasSubmissionRules;
  }
  if (targetType === 'submission' && currentlyQuiz) {
    return listQuizQuestions(item).length > 0;
  }
  if (targetType === 'quiz' && currentlyQuiz && currentKind !== targetQuizKind) {
    return listQuizQuestions(item).length > 0;
  }
  return false;
}

export function buildAssignmentTypeSwitchPatch(item, {targetType, quizKind = 'video', libraryMode = false} = {}) {
  return buildQuizModeSwitchPatch(item, {targetType, quizKind, libraryMode});
}

export function buildCheckpointQuestionPayload({
  id = null,
  owner,
  authorId = 'teacher',
  videoInstanceId = null,
  timestampMs = null,
  promptText = '',
  richText = null,
  videos = [],
  format = 'multiple_choice',
  options = [],
  correctOptionId = null,
  points = 1,
  mandatory = true,
  order = 0,
  status = 'published',
  privateNote = null,
  createdAt = null,
  now = Date.now()
}) {
  const normalizedRichText = Array.isArray(richText) && richText.length
    ? richText
    : createRichTextParagraph(promptText);
  const payload = validateQuizQuestionPayload({
    format,
    ...(format === 'multiple_choice'
      ? {
          options: options.map(opt => ({
            id: opt?.id || uid(),
            text: String(opt?.text || '').trim()
          })),
          correctOptionId: correctOptionId || null
        }
      : {}),
    points: Number.isFinite(Number(points)) && Number(points) >= 1 ? Math.round(Number(points)) : 1,
    mandatory: mandatory !== false,
    order: Number.isFinite(Number(order)) && Number(order) >= 0 ? Math.round(Number(order)) : 0
  });
  const isVideo = videoInstanceId !== null && videoInstanceId !== '';
  const annotation = {
    id: id || uid(),
    owner: structuredClone(owner),
    authorId: String(authorId || 'teacher'),
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: isVideo ? String(videoInstanceId) : null,
    timestampMs: isVideo ? Math.max(0, Math.round(Number(timestampMs) || 0)) : null,
    content: {
      richText: normalizedRichText,
      videos: Array.isArray(videos) ? structuredClone(videos) : []
    },
    question: payload,
    status: status === 'draft' ? 'draft' : 'published',
    createdAt: Number.isSafeInteger(createdAt) ? createdAt : now,
    updatedAt: now,
    ...(privateNote ? {privateNote: String(privateNote).slice(0, 4000)} : {})
  };
  return validateAnnotation(annotation, {allowedPurposes: ['quizQuestion']});
}

export function reorderQuizQuestions(annotations, questionId, direction) {
  const list = Array.isArray(annotations) ? structuredClone(annotations) : [];
  const quizItems = list
    .filter(a => a && a.purpose === 'quizQuestion')
    .sort((a, b) => (a.question?.order ?? 0) - (b.question?.order ?? 0) || String(a.id).localeCompare(String(b.id)));
  const index = quizItems.findIndex(q => q.id === questionId);
  const swapIndex = index + (direction < 0 ? -1 : 1);
  if (index === -1 || swapIndex < 0 || swapIndex >= quizItems.length) return list;
  const [moved] = quizItems.splice(index, 1);
  quizItems.splice(swapIndex, 0, moved);
  const orderById = new Map(quizItems.map((q, i) => [q.id, i]));
  return list.map(ann => {
    if (!ann || ann.purpose !== 'quizQuestion' || !orderById.has(ann.id)) return ann;
    return {
      ...ann,
      question: {
        ...ann.question,
        order: orderById.get(ann.id)
      }
    };
  });
}

export function createQuizEl(doc, tag, className = '', text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

export function formatMsClock(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseClockToMs(value, fallbackSeconds = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return convertSecondsToMs(value);
  const text = String(value || '').trim();
  const match = /^(\d+):(\d{1,2})(?:\.(\d+))?$/.exec(text);
  if (match) {
    const mins = Number(match[1]);
    const secs = Number(match[2]);
    const frac = match[3] ? Number('0.' + match[3]) : 0;
    return Math.round((mins * 60 + secs + frac) * 1000);
  }
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric * 1000);
  return convertSecondsToMs(fallbackSeconds);
}
