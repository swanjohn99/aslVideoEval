// Canonical Comment and Annotation data structures for Studio.
// Pure, JSON-native domain schema with strict allowlists. No browser or Worker I/O.
import {
  array,
  canonicalJson,
  fail,
  id,
  integer,
  keys,
  nullable,
  object,
  oneOf,
  own,
  string
} from './contracts.js';
import {
  commentAttachments,
  commentPlainText,
  normalizeCommentRichText
} from './comment-rich-text.js';

export const RECORD_SCHEMA_VERSION = 2;

export const COMMENT_PURPOSES = Object.freeze([
  'instruction',
  'discussion',
  'writtenSubmission',
  'videoSubmission'
]);

export const ACTIVE_ANNOTATION_PURPOSES = Object.freeze([
  'timedInstruction',
  'quizQuestion',
  'timedFeedback'
]);

export const RECORD_STATUSES = Object.freeze(['draft', 'published']);
export const AUTHOR_ROLES = Object.freeze(['teacher', 'student']);
export const OWNER_SCOPES = Object.freeze(['class', 'library']);
export const OWNER_LIBRARY_TYPES = Object.freeze(['class', 'unit', 'lesson', 'assignment']);

const COMMENT_KEYS = Object.freeze([
  'id',
  'owner',
  'authorId',
  'authorRole',
  'purpose',
  'content',
  'status',
  'parentId',
  'videoInstanceId',
  'timestampMs',
  'createdAt',
  'updatedAt'
]);

const COMMENT_OPTIONAL_KEYS = Object.freeze(['authorName']);

const ANNOTATION_KEYS = Object.freeze([
  'id',
  'owner',
  'authorId',
  'authorRole',
  'purpose',
  'videoInstanceId',
  'timestampMs',
  'content',
  'status',
  'createdAt',
  'updatedAt'
]);

const ANNOTATION_OPTIONAL_KEYS = Object.freeze([
  'responseLibraryId',
  'endTimestampMs',
  'category',
  'label',
  'privateNote',
  'private_note',
  'question',
  'questionId'
]);

const VIDEO_PLACEMENT_REQUIRED = Object.freeze(['instanceId', 'assetId']);
const VIDEO_PLACEMENT_OPTIONAL = Object.freeze(['title', 'caption', 'trim', 'overlay', 'durationMs']);

// Record metadata may originate on different devices. Keep edits chronological
// without changing the authoritative clock used for schedules or permissions.
export function nextRecordUpdatedAt(record, now = Date.now()) {
  const previous = Number.isSafeInteger(record.updatedAt) ? record.updatedAt : 0;
  return Math.max(now, record.createdAt, previous);
}

export function convertMsToSeconds(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return ms / 1000;
}

export function convertSecondsToMs(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.round(seconds * 1000);
}

export function validateOwner(owner) {
  object(owner, 'record owner');
  oneOf(owner.scope, OWNER_SCOPES, 'owner scope');
  if (owner.scope === 'class') {
    keys(owner, ['scope', 'classId', 'itemId'], ['studentId'], 'class record owner');
    id(owner.classId, 'owner classId');
    id(owner.itemId, 'owner itemId');
    if (own(owner, 'studentId')) nullable(owner.studentId, value => id(value, 'owner studentId'));
    return {
      scope: 'class',
      classId: owner.classId,
      itemId: owner.itemId,
      ...(owner.studentId != null ? {studentId: owner.studentId} : {})
    };
  }
  keys(owner, ['scope', 'libraryType', 'entryId'], ['itemId'], 'library record owner');
  oneOf(owner.libraryType, OWNER_LIBRARY_TYPES, 'owner libraryType');
  id(owner.entryId, 'owner entryId');
  if (own(owner, 'itemId')) nullable(owner.itemId, value => id(value, 'owner itemId'));
  return {
    scope: 'library',
    libraryType: owner.libraryType,
    entryId: owner.entryId,
    ...(owner.itemId != null ? {itemId: owner.itemId} : {})
  };
}

export function sameOwnerOccurrence(a, b) {
  if (!a || !b || a.scope !== b.scope) return false;
  if (a.scope === 'class') {
    return a.classId === b.classId && a.itemId === b.itemId;
  }
  return a.libraryType === b.libraryType && a.entryId === b.entryId && (a.itemId ?? null) === (b.itemId ?? null);
}

export function validateVideoPlacement(placement) {
  keys(placement, VIDEO_PLACEMENT_REQUIRED, VIDEO_PLACEMENT_OPTIONAL, 'video placement');
  id(placement.instanceId, 'video instanceId');
  id(placement.assetId, 'video assetId');
  const out = {
    instanceId: placement.instanceId,
    assetId: placement.assetId
  };
  if (own(placement, 'title')) {
    string(placement.title, 'video title');
    if (placement.title.length > 240) fail('Video title exceeds maximum length.');
    out.title = placement.title;
  }
  if (own(placement, 'caption')) {
    string(placement.caption, 'video caption');
    if (placement.caption.length > 1000) fail('Video caption exceeds maximum length.');
    out.caption = placement.caption;
  }
  if (own(placement, 'durationMs') && placement.durationMs !== null) {
    integer(placement.durationMs, 'video durationMs', 0);
    out.durationMs = placement.durationMs;
  }
  if (own(placement, 'trim') && placement.trim !== null) {
    keys(placement.trim, ['startMs', 'endMs'], [], 'video trim');
    integer(placement.trim.startMs, 'trim startMs', 0);
    integer(placement.trim.endMs, 'trim endMs', placement.trim.startMs);
    out.trim = {startMs: placement.trim.startMs, endMs: placement.trim.endMs};
  }
  if (own(placement, 'overlay') && placement.overlay !== null) {
    object(placement.overlay, 'video overlay');
    canonicalJson(placement.overlay);
    out.overlay = structuredClone(placement.overlay);
  }
  return out;
}

export function validateSharedContent(content, {maxVideos = 10} = {}) {
  keys(content, ['richText', 'videos'], [], 'record content');
  if (!Array.isArray(content.richText)) fail('Invalid content richText');
  const normalizedRichText = normalizeCommentRichText(content.richText);
  if (normalizedRichText === null) fail('Invalid richText nodes or unsafe markup');
  const seenInstances = new Set();
  const videos = [];
  array(content.videos, placement => {
    const validated = validateVideoPlacement(placement);
    if (seenInstances.has(validated.instanceId)) fail('Duplicate video instanceId in content');
    seenInstances.add(validated.instanceId);
    videos.push(validated);
  }, 'content videos', maxVideos);
  return {
    richText: normalizedRichText,
    videos
  };
}

export function hasRichTextContent(richText) {
  if (!Array.isArray(richText) || !richText.length) return false;
  return Boolean(commentPlainText(richText).trim() || commentAttachments(richText).length > 0);
}

export function hasMeaningfulContent(content) {
  if (!content || typeof content !== 'object') return false;
  return hasRichTextContent(content.richText) || (Array.isArray(content.videos) && content.videos.length > 0);
}

export function hasPublicAnnotationContent(annotation) {
  return hasMeaningfulContent(annotation?.content) ||
    (typeof annotation?.label === 'string' && Boolean(annotation.label.trim()));
}

export function annotationPrivateNote(annotation) {
  if (annotation?.purpose !== 'timedFeedback') return '';
  const note = annotation.privateNote ?? annotation.private_note;
  return typeof note === 'string' ? note : '';
}

export function hasAnnotationContent(annotation) {
  return hasPublicAnnotationContent(annotation) || Boolean(annotationPrivateNote(annotation).trim());
}

export function hasCanonicalQuizQuestions(item, {publishedOnly = false} = {}) {
  if (!item || typeof item !== 'object') return false;
  return Array.isArray(item.annotations) && item.annotations.some(a =>
    a && a.purpose === 'quizQuestion' && (!publishedOnly || a.status === 'published')
  );
}

export function isCanonicalQuizAssignment(item) {
  if (!item || typeof item !== 'object') return false;
  return item.quiz_mode === true || hasCanonicalQuizQuestions(item);
}

function validateCommentPurposeConstraints(comment) {
  const {purpose, authorRole, content, parentId, videoInstanceId, timestampMs} = comment;
  if (timestampMs !== null && videoInstanceId === null) {
    fail('Comment timestampMs requires videoInstanceId.');
  }
  // Separate video and text policy: no Comment may combine video placements with text/attachments.
  if (content.videos.length > 0 && hasRichTextContent(content.richText)) {
    fail('Video and text comments must be stored separately.');
  }
  if (purpose === 'instruction') {
    if (authorRole !== 'teacher') fail('Instruction comments must be teacher-authored.');
    if (parentId !== null || videoInstanceId !== null || timestampMs !== null) {
      fail('Instruction comments cannot have parentId or timestamp targets.');
    }
    if (!hasMeaningfulContent(content)) fail('Instruction comment requires content.');
    return;
  }
  if (purpose === 'discussion') {
    if (!hasMeaningfulContent(content)) fail('Discussion comment requires content.');
    return;
  }
  if (purpose === 'writtenSubmission' || purpose === 'videoSubmission') return validateSubmission(comment);
}

function validateSubmission({purpose, authorRole, content, parentId, videoInstanceId, timestampMs}) {
  if (purpose === 'writtenSubmission') {
    if (authorRole !== 'student') fail('Written submissions must be student-authored.');
    if (parentId !== null || videoInstanceId !== null || timestampMs !== null) {
      fail('Written submissions cannot target a parent or video timestamp.');
    }
    if (!hasRichTextContent(content.richText)) fail('Written submission requires written content.');
    if (content.videos.length > 0) fail('Written submission cannot include primary video placements.');
    return;
  }
  if (purpose === 'videoSubmission') {
    if (authorRole !== 'student') fail('Video submissions must be student-authored.');
    if (parentId !== null || videoInstanceId !== null || timestampMs !== null) {
      fail('Video submissions cannot target a parent or video timestamp.');
    }
    if (content.videos.length !== 1) fail('Video submission requires exactly one primary video placement.');
    return;
  }
}

export function validateComment(record, {expectedOwner = null, allowedPurposes = COMMENT_PURPOSES} = {}) {
  keys(record, COMMENT_KEYS, COMMENT_OPTIONAL_KEYS, 'Comment');
  id(record.id, 'Comment id');
  const owner = validateOwner(record.owner);
  if (expectedOwner && !sameOwnerOccurrence(owner, expectedOwner)) {
    fail('Comment owner mismatch.');
  }
  id(record.authorId, 'Comment authorId');
  oneOf(record.authorRole, AUTHOR_ROLES, 'Comment authorRole');
  oneOf(record.purpose, allowedPurposes, 'Comment purpose');
  oneOf(record.status, RECORD_STATUSES, 'Comment status');
  const parentId = nullable(record.parentId, value => id(value, 'Comment parentId'));
  const videoInstanceId = nullable(record.videoInstanceId, value => id(value, 'Comment videoInstanceId'));
  const timestampMs = nullable(record.timestampMs, value => integer(value, 'Comment timestampMs', 0));
  const createdAt = integer(record.createdAt, 'Comment createdAt', 0);
  const updatedAt = integer(record.updatedAt, 'Comment updatedAt', createdAt);
  const content = validateSharedContent(record.content, {
    maxVideos: record.purpose === 'videoSubmission' ? 1 : 10
  });
  const validated = {
    id: record.id,
    owner,
    authorId: record.authorId,
    authorRole: record.authorRole,
    purpose: record.purpose,
    content,
    status: record.status,
    parentId,
    videoInstanceId,
    timestampMs,
    createdAt,
    updatedAt,
    ...(own(record, 'authorName') && typeof record.authorName === 'string' && record.authorName.trim()
      ? {authorName: record.authorName.trim().slice(0, 120)}
      : {})
  };
  validateCommentPurposeConstraints(validated);
  canonicalJson(validated);
  return validated;
}

export function validateAnnotation(record, {
  expectedOwner = null,
  allowedPurposes = ACTIVE_ANNOTATION_PURPOSES,
  maxDurationMs = null
} = {}) {
  keys(record, ANNOTATION_KEYS, ANNOTATION_OPTIONAL_KEYS, 'Annotation');
  id(record.id, 'Annotation id');
  const owner = validateOwner(record.owner);
  if (expectedOwner && !sameOwnerOccurrence(owner, expectedOwner)) {
    fail('Annotation owner mismatch.');
  }
  id(record.authorId, 'Annotation authorId');
  oneOf(record.authorRole, AUTHOR_ROLES, 'Annotation authorRole');
  oneOf(record.purpose, allowedPurposes, 'Annotation purpose');
  if (record.authorRole !== 'teacher') fail('Annotations must be teacher-authored.');
  id(record.videoInstanceId, 'Annotation videoInstanceId');
  const timestampMs = integer(record.timestampMs, 'Annotation timestampMs', 0);
  if (maxDurationMs !== null && timestampMs > maxDurationMs) {
    fail('Annotation timestampMs exceeds verified video duration.');
  }
  oneOf(record.status, RECORD_STATUSES, 'Annotation status');
  const createdAt = integer(record.createdAt, 'Annotation createdAt', 0);
  const updatedAt = integer(record.updatedAt, 'Annotation updatedAt', createdAt);
  const content = validateSharedContent(record.content, {maxVideos: 1});
  const validated = {
    id: record.id,
    owner,
    authorId: record.authorId,
    authorRole: record.authorRole,
    purpose: record.purpose,
    videoInstanceId: record.videoInstanceId,
    timestampMs,
    content,
    status: record.status,
    createdAt,
    updatedAt
  };
  if (own(record, 'responseLibraryId')) {
    id(record.responseLibraryId, 'responseLibraryId');
    if (!['timedInstruction','timedFeedback'].includes(record.purpose)) {
      fail('Invalid feedback link.');
    }
    validated.responseLibraryId = record.responseLibraryId;
  }
  validateAnnotationDetails(record, validated, timestampMs, maxDurationMs);
  if (!hasAnnotationContent(validated)) {
    fail('Annotation requires text, a label, or a video.');
  }
  canonicalJson(validated);
  return validated;
}

// Build a lookup map from immutable videoInstanceId to {comment, placement}.
export function indexVideoPlacements(comments) {
  const index = new Map();
  if (!Array.isArray(comments)) return index;
  for (const comment of comments) {
    if (!comment || !Array.isArray(comment.content?.videos)) continue;
    for (const placement of comment.content.videos) {
      if (typeof placement?.instanceId === 'string' && placement.instanceId && !index.has(placement.instanceId)) {
        index.set(placement.instanceId, {comment, placement});
      }
    }
  }
  return index;
}

// Sole video placement resolver by immutable videoInstanceId.
export function resolveVideoPlacement(comments, videoInstanceId) {
  if (typeof videoInstanceId !== 'string' || !videoInstanceId) return null;
  if (comments instanceof Map) return comments.get(videoInstanceId) || null;
  if (!Array.isArray(comments)) return null;
  for (const comment of comments) {
    if (!comment || !Array.isArray(comment.content?.videos)) continue;
    for (const placement of comment.content.videos) {
      if (placement?.instanceId === videoInstanceId) {
        return {comment, placement};
      }
    }
  }
  return null;
}

export function validateAnnotationTarget(annotation, comments) {
  const resolved = resolveVideoPlacement(comments, annotation.videoInstanceId);
  if (!resolved) fail('Annotation references unknown videoInstanceId.');
  if ((annotation.purpose === 'timedInstruction' || annotation.purpose === 'quizQuestion') && resolved.comment.purpose !== 'instruction') {
    fail(`${annotation.purpose} must target an instructional video placement.`);
  }
  if (annotation.purpose === 'timedFeedback' && resolved.comment.purpose !== 'videoSubmission') {
    fail('timedFeedback must target a student videoSubmission video placement.');
  }
  if (!sameOwnerOccurrence(annotation.owner, resolved.comment.owner)) {
    fail('Annotation cannot target a video placement from another occurrence.');
  }
  if (resolved.placement.durationMs != null && annotation.timestampMs > resolved.placement.durationMs) {
    fail('Annotation timestampMs exceeds target video duration.');
  }
  return resolved;
}

export function validateInstructionAnnotations(annotations, comments) {
  const placements = indexVideoPlacements(comments);
  return annotations.map(record => {
    const annotation = validateAnnotation(record, {allowedPurposes: ['timedInstruction', 'quizQuestion']});
    validateAnnotationTarget(annotation, placements);
    return annotation;
  });
}

export function validateInstructionRecords(node, expectedOwner, {
  commentsLabel = 'comments',
  annotationsLabel = 'annotations',
  allowedAnnotationPurposes = ['timedInstruction']
} = {}) {
  const comments = [];
  const seenCommentIds = new Set();
  if (own(node, 'comments')) {
    array(node.comments, c => {
      const validated = validateComment(c, {
        expectedOwner,
        allowedPurposes: ['instruction']
      });
      if (seenCommentIds.has(validated.id)) fail('Duplicate instruction Comment ID');
      seenCommentIds.add(validated.id);
      comments.push(validated);
    }, commentsLabel, 500);
  }
  if (own(node, 'annotations')) {
    const placements = indexVideoPlacements(comments);
    const seenAnnotationIds = new Set();
    array(node.annotations, a => {
      const validated = validateAnnotation(a, {
        expectedOwner,
        allowedPurposes: allowedAnnotationPurposes
      });
      if (seenAnnotationIds.has(validated.id)) fail('Duplicate instruction Annotation ID');
      seenAnnotationIds.add(validated.id);
      validateAnnotationTarget(validated, placements);
    }, annotationsLabel, 500);
  }
}

export function collectContentAssetIds(content, out = new Set()) {
  if (!content || typeof content !== 'object') return out;
  for (const video of Array.isArray(content.videos) ? content.videos : []) {
    if (typeof video?.assetId === 'string' && video.assetId.trim()) {
      out.add(video.assetId.trim());
    }
  }
  for (const attachment of commentAttachments(content.richText)) {
    if (typeof attachment?.id === 'string' && attachment.id.trim()) {
      out.add(attachment.id.trim());
    }
  }
  return out;
}

export function collectRecordAssetIds(records, {publishedOnly = false} = {}) {
  const out = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== 'object') continue;
    if (publishedOnly && record.status !== 'published') continue;
    collectContentAssetIds(record.content, out);
  }
  return [...out].sort();
}

export function projectCommentForStudent(comment, {viewerStudentId = null} = {}) {
  if (!comment || typeof comment !== 'object') return null;
  const isOwnDraft = comment.status === 'draft' &&
    comment.authorRole === 'student' &&
    viewerStudentId != null &&
    comment.authorId === viewerStudentId;
  if (comment.status !== 'published' && !isOwnDraft) return null;
  return {
    id: comment.id,
    owner: structuredClone(comment.owner),
    authorId: comment.authorId,
    authorRole: comment.authorRole,
    ...(comment.authorName ? {authorName: comment.authorName} : {}),
    purpose: comment.purpose,
    content: structuredClone(comment.content),
    status: comment.status,
    parentId: comment.parentId,
    videoInstanceId: comment.videoInstanceId,
    timestampMs: comment.timestampMs,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt
  };
}

// Strict allowlist projection for student-visible annotations.
// Never forwards drafts.
export function projectAnnotationForStudent(annotation) {
  if (!annotation || typeof annotation !== 'object' || annotation.status !== 'published') return null;
  if (!hasPublicAnnotationContent(annotation)) return null;
  const out = {
    id: annotation.id,
    owner: structuredClone(annotation.owner),
    authorId: annotation.authorId,
    authorRole: annotation.authorRole,
    purpose: annotation.purpose,
    videoInstanceId: annotation.videoInstanceId,
    timestampMs: annotation.timestampMs,
    content: structuredClone(annotation.content),
    status: 'published',
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt
  };
  if (annotation.endTimestampMs != null) out.endTimestampMs = annotation.endTimestampMs;
  if (annotation.category !== undefined) out.category = annotation.category;
  if (annotation.label !== undefined) out.label = annotation.label;
  if (annotation.questionId !== undefined) out.questionId = annotation.questionId;
  if (annotation.purpose === 'quizQuestion' && annotation.question && typeof annotation.question === 'object') {
    const projectedQuestion = {format: annotation.question.format};
    if (annotation.question.format === 'multiple_choice') {
      projectedQuestion.options = Array.isArray(annotation.question.options)
        ? annotation.question.options.map(opt => ({id: opt.id, text: opt.text}))
        : [];
    }
    out.question = projectedQuestion;
  }
  return out;
}

// Remap all Comment IDs, video placement instanceIds, and Annotation IDs when
// copying or instantiating instructional content into a new Library or Class owner.
export function remapInstructionalRecords(comments = [], annotations = [], {
  allocate = () => globalThis.crypto.randomUUID(),
  newOwner = null
} = {}) {
  const owner = validateOwner(newOwner);
  const commentIdMap = new Map();
  const videoInstanceMap = new Map();

  for (const comment of Array.isArray(comments) ? comments : []) {
    if (!comment || typeof comment !== 'object') continue;
    commentIdMap.set(comment.id, allocate());
    for (const video of Array.isArray(comment.content?.videos) ? comment.content.videos : []) {
      videoInstanceMap.set(video.instanceId, allocate());
    }
  }

  const nextComments = (Array.isArray(comments) ? comments : []).map(comment => ({
    ...structuredClone(comment),
    id: commentIdMap.get(comment.id),
    owner: structuredClone(owner),
    parentId: comment.parentId ? (commentIdMap.get(comment.parentId) ?? null) : null,
    videoInstanceId: comment.videoInstanceId ? (videoInstanceMap.get(comment.videoInstanceId) ?? null) : null,
    content: {
      richText: structuredClone(comment.content?.richText || []),
      videos: (comment.content?.videos || []).map(video => ({
        ...structuredClone(video),
        instanceId: videoInstanceMap.get(video.instanceId)
      }))
    }
  }));

  const nextAnnotations = (Array.isArray(annotations) ? annotations : [])
    .filter(ann => ann && videoInstanceMap.has(ann.videoInstanceId))
    .map(ann => ({
      ...structuredClone(ann),
      id: allocate(),
      owner: structuredClone(owner),
      videoInstanceId: videoInstanceMap.get(ann.videoInstanceId),
      content: {
        richText: structuredClone(ann.content?.richText || []),
        videos: (ann.content?.videos || []).map(video => ({
          ...structuredClone(video),
          instanceId: allocate()
        }))
      }
    }));

  return {comments: nextComments, annotations: nextAnnotations, commentIdMap, videoInstanceMap};
}

// A placement owns timing, visibility, notes and quiz identity. Only the public content follows the source.
export function responsePlacementContent(entry, placementId) {
  return validateSharedContent({
    richText: Array.isArray(entry.description) ? structuredClone(entry.description) : createRichTextParagraph(entry.description),
    videos: entry.asset_id ? [{instanceId: 'clip-' + placementId, assetId: entry.asset_id}] : []
  }, {maxVideos: 1});
}

export function createRichTextParagraph(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return [];
  return [{type: 'p', children: [{type: 'text', text: value}]}];
}

export function commentDisplayText(comment) {
  if (!comment || typeof comment !== 'object') return '';
  return commentPlainText(comment.content?.richText || []).trim();
}

function validateAnnotationQuestion(question) {
  object(question, 'Annotation question');
  keys(question, ['format'], ['options', 'correctOptionId'], 'Annotation question');
  oneOf(question.format, ['multiple_choice', 'written'], 'Annotation question format');
  if (question.format === 'multiple_choice') {
    if (!Array.isArray(question.options) || question.options.length < 2) {
      fail('Multiple-choice quiz questions require at least 2 options.');
    }
    const seenOptionIds = new Set();
    const options = [];
    array(question.options, opt => {
      object(opt, 'quiz option');
      keys(opt, ['id', 'text'], [], 'quiz option');
      id(opt.id, 'quiz option id');
      string(opt.text, 'quiz option text');
      const text = opt.text.trim();
      if (!text || text.length > 500) fail('Quiz option text must be between 1 and 500 characters.');
      if (seenOptionIds.has(opt.id)) fail('Duplicate quiz option ID.');
      seenOptionIds.add(opt.id);
      options.push({id: opt.id, text});
    }, 'quiz options', 20);
    const correctOptionId = own(question, 'correctOptionId')
      ? nullable(question.correctOptionId, value => id(value, 'correctOptionId'))
      : null;
    if (correctOptionId !== null && !seenOptionIds.has(correctOptionId)) {
      fail('correctOptionId must reference one of the question options.');
    }
    return {format: 'multiple_choice', options, correctOptionId};
  }
  if (own(question, 'options') && question.options !== null && question.options.length > 0) {
    fail('Written quiz questions cannot define multiple-choice options.');
  }
  if (own(question, 'correctOptionId') && question.correctOptionId !== null) {
    fail('Written quiz questions cannot define correctOptionId.');
  }
  return {format: 'written'};
}

function validateAnnotationPrivateNote(record, validated) {
  if (!own(record, 'privateNote') && !own(record, 'private_note')) return;
  if (record.purpose !== 'timedFeedback') fail('Only timed feedback can have private notes.');
  const rawNote = record.privateNote ?? record.private_note;
  if (rawNote != null) string(rawNote, 'Annotation private note');
  const note = annotationPrivateNote(record);
  if (note.trim()) validated.privateNote = note;
}

function validateAnnotationQuizFields(record, validated) {
  if (record.purpose === 'quizQuestion') {
    if (!own(record, 'question') || !record.question) {
      fail('quizQuestion annotation requires a question payload.');
    }
    validated.question = validateAnnotationQuestion(record.question);
  } else if (own(record, 'question') && record.question !== null && record.question !== undefined) {
    fail('Only quizQuestion annotations can define a question payload.');
  }
  if (own(record, 'questionId') && record.questionId !== null && record.questionId !== undefined) {
    if (record.purpose !== 'timedFeedback') {
      fail('Only timedFeedback annotations can reference a quiz questionId.');
    }
    validated.questionId = id(record.questionId, 'Annotation questionId');
  }
}

function validateAnnotationDetails(record, validated, timestampMs, maxDurationMs) {
  if (own(record, 'endTimestampMs') && record.endTimestampMs !== null) {
    const endMs = integer(record.endTimestampMs, 'Annotation endTimestampMs', timestampMs);
    if (maxDurationMs !== null && endMs > maxDurationMs) {
      fail('Annotation endTimestampMs exceeds verified video duration.');
    }
    validated.endTimestampMs = endMs;
  }
  if (own(record, 'category') && record.category !== null) {
    string(record.category, 'Annotation category');
    validated.category = record.category.slice(0, 120);
  }
  if (own(record, 'label') && record.label !== null) {
    string(record.label, 'Annotation label');
    validated.label = record.label.slice(0, 200);
  }
  validateAnnotationPrivateNote(record, validated);
  validateAnnotationQuizFields(record, validated);
}
