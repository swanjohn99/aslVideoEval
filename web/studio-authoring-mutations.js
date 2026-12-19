import {commentAttachments} from '../shared/classes-data/comment-rich-text.js';

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|ogv|ogg|mkv|avi|3gp)$/i;
const nonEmpty = value => typeof value === 'string' && value.trim() ? value.trim() : '';
const mutationError = (code, message) => Object.assign(new Error(message), {code});

export function formatAuthoringTimestamp(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function isAuthoringVideoFile(file) {
  if (!file) return false;
  return Boolean(file.type?.startsWith('video/') || VIDEO_EXT.test(file.name || ''));
}

export function canEditInstruction(instruction) {
  return Boolean(instruction && !instruction.is_prompt && instruction.comment_kind !== 'question');
}

export function canDeleteInstruction(instruction, {canDelete = true} = {}) {
  return Boolean(canDelete && instruction && !instruction.is_prompt && instruction.comment_kind !== 'question');
}

export function canReplaceInstructionVideo(instruction) {
  return Boolean(instruction && instruction.asset_id && instruction.comment_kind !== 'question');
}

function hasInstructionContent({body, rich_text, asset_id}) {
  return Boolean(nonEmpty(asset_id) || nonEmpty(body) || commentAttachments(rich_text).length > 0);
}

// Build a study-material patch for adding a text or video instruction.
// Reusing the same id makes retries idempotent across Classes and Libraries.
export function buildAddInstructionPatch(item, entry = {}, {now = Date.now()} = {}) {
  const id = nonEmpty(entry.id);
  if (!id) throw mutationError('INVALID_REQUEST', 'Instruction ID is required.');
  const assetId = nonEmpty(entry.asset_id) || null;
  const bodyText = nonEmpty(entry.body);
  const richText = Array.isArray(entry.rich_text) ? structuredClone(entry.rich_text) : undefined;
  if (!hasInstructionContent({body: bodyText, rich_text: richText, asset_id: assetId})) {
    throw mutationError('INVALID_REQUEST', 'Enter instruction text, attach a file, or choose a video.');
  }
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  if (existing.some(comment => comment?.id === id)) {
    return {unchanged: true, comment: existing.find(comment => comment?.id === id), patch: null};
  }
  const comment = {
    id,
    timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : null,
    parent_comment_id: nonEmpty(entry.parent_comment_id) || null,
    comment_kind: assetId ? 'video' : 'text',
    body: bodyText || (assetId ? 'Video comment' : ''),
    ...(richText ? {rich_text: richText} : {}),
    asset_id: assetId,
    status: entry.status === 'draft' ? 'draft' : 'published',
    created_at: Number.isFinite(entry.created_at) ? entry.created_at : now
  };
  return {unchanged: false, comment, patch: {comments: [...structuredClone(existing), comment]}};
}

function findStudyComment(item, targetId, quizMessage) {
  const id = nonEmpty(targetId);
  const existing = Array.isArray(item?.comments) ? item.comments : [];
  const target = existing.find(comment => comment?.id === id);
  if (!target) throw mutationError('NOT_FOUND', 'Instruction not found.');
  if (target.comment_kind === 'question') throw mutationError('READ_ONLY', quizMessage);
  return {id, existing, target};
}

// Edit only text/rich-text fields on an existing study instruction, preserving
// immutable identity, timestamps, video attachment, and replacement metadata.
export function buildEditInstructionPatch(item, targetId, {body = '', rich_text} = {}) {
  const targetKey = nonEmpty(targetId);
  if (!targetKey || targetKey === '__prompt__') {
    throw mutationError('READ_ONLY', 'Opening prompt text cannot be edited here.');
  }
  const {id, existing, target} = findStudyComment(item, targetKey, 'Quiz checkpoints are edited in the quiz editor.');
  const bodyText = nonEmpty(body);
  const richText = Array.isArray(rich_text) ? structuredClone(rich_text) : undefined;
  if (!hasInstructionContent({body: bodyText, rich_text: richText, asset_id: target.asset_id})) {
    throw mutationError('INVALID_REQUEST', 'Enter some text or keep an attachment.');
  }
  const nextBody = bodyText || (target.asset_id ? 'Video comment' : '');
  const unchanged = (target.body || '') === nextBody &&
    JSON.stringify(target.rich_text || null) === JSON.stringify(richText || null);
  if (unchanged) return {unchanged: true, comment: target, patch: null};
  const updated = {
    ...structuredClone(target),
    body: nextBody,
    ...(richText ? {rich_text: richText} : {})
  };
  if (!richText) delete updated.rich_text;
  const comments = existing.map(comment => comment?.id === id ? updated : structuredClone(comment));
  return {unchanged: false, comment: updated, patch: {comments}};
}

// Replace a video on either the opening prompt or a study comment while
// preserving video_replaced_at and existing comment timestamps/text.
export function buildReplaceVideoPatch(item, targetId, {assetId, now = Date.now()} = {}) {
  const id = nonEmpty(targetId);
  const nextAssetId = nonEmpty(assetId);
  if (!nextAssetId) throw mutationError('INVALID_REQUEST', 'Video asset ID is required.');
  if (id === '__prompt__') {
    const currentAsset = nonEmpty(item?.asset_id) || nonEmpty(item?.video_asset_id) || null;
    if (currentAsset === nextAssetId) return {unchanged: true, patch: null};
    return {unchanged: false, patch: {asset_id: nextAssetId}};
  }
  const {existing, target} = findStudyComment(item, id, 'Quiz checkpoints are edited in the quiz editor.');
  if (nonEmpty(target.asset_id) === nextAssetId) return {unchanged: true, comment: target, patch: null};
  const updated = {
    ...structuredClone(target),
    asset_id: nextAssetId,
    comment_kind: 'video',
    ...(nonEmpty(target.asset_id) ? {video_replaced_at: now} : {})
  };
  const comments = existing.map(comment => comment?.id === id ? updated : structuredClone(comment));
  return {unchanged: false, comment: updated, patch: {comments}};
}

// Delete a permitted non-quiz study comment without touching discussion threads.
export function buildDeleteInstructionPatch(item, targetId, {canDelete = true} = {}) {
  if (!canDelete) throw mutationError('READ_ONLY', 'You do not have permission to delete this instruction.');
  const targetKey = nonEmpty(targetId);
  if (!targetKey || targetKey === '__prompt__') {
    throw mutationError('READ_ONLY', 'Opening prompts cannot be deleted as comments.');
  }
  const {id, existing} = findStudyComment(item, targetKey, 'Quiz checkpoints cannot be deleted here.');
  const comments = existing.filter(comment => comment?.id !== id).map(comment => structuredClone(comment));
  return {unchanged: false, patch: {comments}};
}

function resolvedAssetId(result) {
  return nonEmpty(result?.asset_id || result?.assetId || result?.asset?.id || result?.receipt?.asset_id || result?.receipt?.asset?.id);
}

// Await a durable media session job and commit its instruction patch idempotently.
export async function finalizeAuthoringVideoJob(job, {media, getItem, savePatch, active = () => true, signal = null, now = () => Date.now()} = {}) {
  if (!media?.awaitVideoSynced) throw mutationError('UNAVAILABLE', 'Media upload service is unavailable.');
  const synced = await media.awaitVideoSynced(job.jobId);
  if (signal?.aborted || !active()) return {aborted: true, item: null};
  const assetId = resolvedAssetId(synced);
  if (!assetId) throw mutationError('UPLOAD_FAILED', 'Video upload did not confirm a server asset.');
  const currentItem = getItem();
  const built = job.mode === 'replace'
    ? buildReplaceVideoPatch(currentItem, job.targetId, {assetId, now: now()})
    : buildAddInstructionPatch(currentItem, {
        id: job.commentId,
        asset_id: assetId,
        body: job.body,
        rich_text: job.rich_text,
        timestamp: job.timestamp,
        parent_comment_id: job.parentCommentId
      }, {now: now()});
  if (built.unchanged || !built.patch) return {aborted: false, unchanged: true, assetId, item: currentItem};
  if (signal?.aborted || !active()) return {aborted: true, item: null};
  const item = await savePatch(built.patch, {signal, active});
  return {aborted: false, unchanged: false, assetId, item: item || getItem()};
}
