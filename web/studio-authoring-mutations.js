// Canonical Studio authoring command builders for instructional Comments and
// timedInstruction Annotations. Uses centralized studio-records validation and
// studio-policy authorization.
import {
  createRichTextParagraph,
  hasMeaningfulContent,
  resolveVideoPlacement,
  validateAnnotation,
  validateAnnotationTarget,
  validateComment
} from '../shared/classes-data/studio-records.js';
import {assertStudioActionAllowed, evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|ogv|ogg|mkv|avi|3gp)$/i;
const nonEmpty = value => typeof value === 'string' && value.trim() ? value.trim() : '';
const mutationError = (code, message) => Object.assign(new Error(message), {code});
const newId = () => globalThis.crypto.randomUUID();

export function formatAuthoringTimestamp(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function isAuthoringVideoFile(file) {
  if (!file) return false;
  return Boolean(file.type?.startsWith('video/') || VIDEO_EXT.test(file.name || ''));
}

function authoringPolicy(item, {selectedRecord = null, selectedVideoInstanceId = null, locked = false, readOnly = false} = {}) {
  return evaluateStudioPolicy({
    role: 'teacher',
    mode: readOnly ? 'readonly' : 'authoring',
    itemType: (item?.library_type || item?.type) === 'assignment' ? 'assignment' : 'lesson',
    isOwnerEditable: !readOnly,
    hasActivityLock: Boolean(locked),
    selectedRecord,
    selectedVideoInstanceId,
    readOnly
  });
}

function defaultOwnerFor(item, owner) {
  if (owner) return owner;
  if (item?.library_type) {
    return {scope: 'library', libraryType: item.library_type, entryId: item.id, itemId: item.id};
  }
  return {scope: 'class', classId: item?.class_id || 'unknown', itemId: item?.id || 'unknown'};
}

function normalizeRichTextInput(entry) {
  if (Array.isArray(entry.richText)) return structuredClone(entry.richText);
  if (typeof entry.body === 'string' && entry.body.trim()) return createRichTextParagraph(entry.body);
  return [];
}

// Build a canonical instructional patch appending a teacher instruction Comment.
// Reusing the same id makes retries idempotent across Classes and Libraries.
export function buildAddInstructionPatch(item, entry = {}, {
  owner = null,
  authorId = 'teacher',
  now = Date.now(),
  readOnly = false
} = {}) {
  const policy = authoringPolicy(item, {readOnly});
  assertStudioActionAllowed(policy, 'addInstruction');

  const id = nonEmpty(entry.id) || newId();
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  const found = existing.find(comment => comment?.id === id);
  if (found) return {unchanged: true, comment: found, patch: null};

  const videos = Array.isArray(entry.videos)
    ? structuredClone(entry.videos)
    : nonEmpty(entry.assetId)
      ? [{instanceId: nonEmpty(entry.videoInstanceId) || newId(), assetId: nonEmpty(entry.assetId)}]
      : [];
  const richText = videos.length > 0 ? [] : normalizeRichTextInput(entry);
  if (videos.length > 0 && normalizeRichTextInput(entry).length > 0) {
    throw mutationError('INVALID_REQUEST', 'Video and text instructions must be stored separately.');
  }
  const content = {richText, videos};
  if (!hasMeaningfulContent(content)) {
    throw mutationError('INVALID_REQUEST', 'Enter instruction text, attach a file, or choose a video.');
  }
  const comment = validateComment({
    id,
    owner: defaultOwnerFor(item, owner),
    authorId,
    authorRole: 'teacher',
    purpose: 'instruction',
    content,
    status: entry.status === 'draft' ? 'draft' : 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: Number.isSafeInteger(entry.createdAt) ? entry.createdAt : now,
    updatedAt: now
  }, {allowedPurposes: ['instruction']});

  return {
    unchanged: false,
    comment,
    patch: {comments: [...structuredClone(existing), comment]}
  };
}

export function buildEditInstructionPatch(item, targetId, entry = {}, {now = Date.now(), readOnly = false} = {}) {
  const id = nonEmpty(targetId);
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  const target = existing.find(comment => comment?.id === id);
  if (!target || target.purpose !== 'instruction') {
    throw mutationError('NOT_FOUND', 'Instruction not found.');
  }
  const policy = authoringPolicy(item, {selectedRecord: target, readOnly});
  assertStudioActionAllowed(policy, 'editInstruction');
  if (target.content?.videos?.length > 0) {
    throw mutationError('READ_ONLY', 'Text editing is disabled on video instructions.');
  }

  const nextRichText = normalizeRichTextInput(entry);
  const nextContent = {
    richText: nextRichText,
    videos: structuredClone(target.content?.videos || [])
  };
  if (!hasMeaningfulContent(nextContent)) {
    throw mutationError('INVALID_REQUEST', 'Enter some text or keep an attachment or video.');
  }
  const unchanged = JSON.stringify(target.content.richText) === JSON.stringify(nextRichText);
  if (unchanged) return {unchanged: true, comment: target, patch: null};

  const updated = validateComment({
    ...structuredClone(target),
    content: nextContent,
    updatedAt: now
  }, {allowedPurposes: ['instruction']});

  return {
    unchanged: false,
    comment: updated,
    patch: {comments: existing.map(c => c?.id === id ? updated : structuredClone(c))}
  };
}

export function buildDeleteInstructionPatch(item, targetId, {locked = false, readOnly = false} = {}) {
  const id = nonEmpty(targetId);
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  const target = existing.find(comment => comment?.id === id);
  if (!target || target.purpose !== 'instruction') {
    throw mutationError('NOT_FOUND', 'Instruction not found.');
  }
  const policy = authoringPolicy(item, {selectedRecord: target, locked, readOnly});
  assertStudioActionAllowed(policy, 'deleteInstruction');

  const removedVideoInstances = new Set((target.content?.videos || []).map(v => v.instanceId));
  const comments = existing.filter(c => c?.id !== id).map(c => structuredClone(c));
  const annotations = (Array.isArray(item?.annotations) ? item.annotations : [])
    .filter(a => !removedVideoInstances.has(a?.videoInstanceId))
    .map(a => structuredClone(a));

  return {unchanged: false, patch: {comments, annotations}};
}

// Replace an instructional video placement with a fresh videoInstanceId (even on
// identical bytes). Blocks replacement if dependent timedInstruction Annotations
// exist unless detachAnnotations is explicitly confirmed.
export function buildReplaceVideoPatch(item, targetId, {
  assetId,
  videoInstanceId = null,
  detachAnnotations = false,
  now = Date.now(),
  readOnly = false
} = {}) {
  const id = nonEmpty(targetId);
  const nextAssetId = nonEmpty(assetId);
  if (!nextAssetId) throw mutationError('INVALID_REQUEST', 'Replacement video assetId is required.');
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  const target = existing.find(comment => comment?.id === id);
  if (!target || target.purpose !== 'instruction' || !target.content?.videos?.length) {
    throw mutationError('NOT_FOUND', 'Instruction video not found.');
  }
  const oldPlacement = videoInstanceId
    ? target.content.videos.find(v => v.instanceId === videoInstanceId)
    : target.content.videos[0];
  if (!oldPlacement) throw mutationError('NOT_FOUND', 'Video placement not found.');

  const policy = authoringPolicy(item, {
    selectedRecord: target,
    selectedVideoInstanceId: oldPlacement.instanceId,
    readOnly
  });
  assertStudioActionAllowed(policy, 'replaceInstructionVideo');

  const existingAnnotations = Array.isArray(item?.annotations) ? item.annotations : [];
  const dependentAnnotations = existingAnnotations.filter(a => a?.videoInstanceId === oldPlacement.instanceId);
  if (dependentAnnotations.length > 0 && !detachAnnotations) {
    throw mutationError(
      'DEPENDENT_ANNOTATIONS',
      `This video has ${dependentAnnotations.length} timed instruction${dependentAnnotations.length === 1 ? '' : 's'}. Confirm replacement to remove those timed instructions.`
    );
  }

  // Always mint a new immutable instanceId on replacement, even for identical bytes.
  const freshInstanceId = newId();
  const nextVideos = target.content.videos.map(v =>
    v.instanceId === oldPlacement.instanceId
      ? {instanceId: freshInstanceId, assetId: nextAssetId}
      : structuredClone(v)
  );
  const updated = validateComment({
    ...structuredClone(target),
    content: {richText: structuredClone(target.content.richText), videos: nextVideos},
    updatedAt: now
  }, {allowedPurposes: ['instruction']});

  const annotations = existingAnnotations
    .filter(a => a?.videoInstanceId !== oldPlacement.instanceId)
    .map(a => structuredClone(a));

  return {
    unchanged: false,
    comment: updated,
    videoInstanceId: freshInstanceId,
    patch: {
      comments: existing.map(c => c?.id === id ? updated : structuredClone(c)),
      annotations
    }
  };
}

export function buildAddTimedInstructionPatch(item, entry = {}, {
  owner = null,
  authorId = 'teacher',
  now = Date.now(),
  readOnly = false
} = {}) {
  const videoInstanceId = nonEmpty(entry.videoInstanceId);
  const policy = authoringPolicy(item, {selectedVideoInstanceId: videoInstanceId, readOnly});
  assertStudioActionAllowed(policy, 'addTimedInstruction');

  const comments = Array.isArray(item?.comments) ? item.comments : [];
  const annotations = Array.isArray(item?.annotations) ? item.annotations : [];
  const id = nonEmpty(entry.id) || newId();
  const found = annotations.find(a => a?.id === id);
  if (found) return {unchanged: true, annotation: found, patch: null};

  const resolved = resolveVideoPlacement(comments, videoInstanceId);
  if (!resolved || resolved.comment.purpose !== 'instruction') {
    throw mutationError('NOT_FOUND', 'Target instructional video placement not found.');
  }

  const annotation = validateAnnotation({
    id,
    owner: defaultOwnerFor(item, owner),
    authorId,
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    videoInstanceId,
    timestampMs: Math.max(0, Math.round(Number(entry.timestampMs ?? 0))),
    ...(entry.endTimestampMs != null ? {endTimestampMs: Math.round(Number(entry.endTimestampMs))} : {}),
    ...(entry.label ? {label: String(entry.label)} : {}),
    ...(entry.category ? {category: String(entry.category)} : {}),
    ...(entry.privateNote ? {privateNote: String(entry.privateNote)} : {}),
    content: {
      richText: normalizeRichTextInput(entry),
      videos: Array.isArray(entry.videos) ? structuredClone(entry.videos) : []
    },
    status: entry.status === 'draft' ? 'draft' : 'published',
    createdAt: Number.isSafeInteger(entry.createdAt) ? entry.createdAt : now,
    updatedAt: now
  }, {allowedPurposes: ['timedInstruction']});

  validateAnnotationTarget(annotation, comments);

  return {
    unchanged: false,
    annotation,
    patch: {annotations: [...structuredClone(annotations), annotation]}
  };
}

export function buildDeleteTimedInstructionPatch(item, annotationId, {readOnly = false} = {}) {
  const id = nonEmpty(annotationId);
  const policy = authoringPolicy(item, {readOnly});
  assertStudioActionAllowed(policy, 'deleteTimedInstruction');
  const existing = Array.isArray(item?.annotations) ? item.annotations : [];
  if (!existing.some(a => a?.id === id)) throw mutationError('NOT_FOUND', 'Timed instruction not found.');
  return {
    unchanged: false,
    patch: {annotations: existing.filter(a => a?.id !== id).map(a => structuredClone(a))}
  };
}
