// Local persistence and dirty-state helpers for Studio composer drafts and prompt editing.
import {hasRichTextContent} from '../shared/classes-data/studio-records.js';

const DRAFT_PREFIX = 'clipresponse:studio-composer-draft:';

function draftRichText(draft) {
  if (Array.isArray(draft?.rich_text)) return draft.rich_text;
  if (Array.isArray(draft?.richText)) return draft.richText;
  return null;
}

export function composerDraftKey(userId, targetId) {
  return `${DRAFT_PREFIX}${String(userId || '')}:${String(targetId || '')}`;
}

export function hasUnsavedComposerDraft(draft) {
  if (!draft || typeof draft !== 'object') return false;
  return Boolean(
    String(draft.body || '').trim() ||
    hasRichTextContent(draftRichText(draft)) ||
    draft.file ||
    draft.localId ||
    draft.jobId ||
    draft.assetId
  );
}

function draftTiming(draft) {
  const timestamp = Number.isFinite(draft?.timestamp)
    ? draft.timestamp
    : (Number.isFinite(draft?.timestampMs) ? draft.timestampMs / 1000 : 0);
  const captured = draft?.captured != null
    ? Boolean(draft.captured)
    : Number.isFinite(draft?.timestampMs);
  return {timestamp, captured};
}

function serializeReplyTarget(replyTarget) {
  return replyTarget ? {
    student_id: replyTarget.student_id,
    comment_id: replyTarget.comment_id,
    author_name: replyTarget.author_name
  } : null;
}

function draftMediaFields(draft) {
  return {
    localId: draft?.localId || null,
    jobId: draft?.jobId || null,
    assetId: draft?.assetId || null,
    fileName: draft?.file?.name || draft?.fileName || null
  };
}

function serializeComposerDraft(body, richText, draft, replyTarget) {
  return JSON.stringify({
    body,
    ...(draft?.assignmentVersion ? {assignmentVersion: draft.assignmentVersion} : {}),
    ...(richText ? {rich_text: richText} : {}),
    ...draftTiming(draft),
    standalone: Boolean(draft?.standalone),
    instruction: draft?.instruction,
    parentId: draft?.parentId || null,
    commentId: draft?.commentId || null,
    ...draftMediaFields(draft),
    replyTarget: serializeReplyTarget(replyTarget)
  });
}

export function saveComposerDraft(storage, userId, targetId, draft, replyTarget = null) {
  if (!storage || !userId || !targetId) return;
  const key = composerDraftKey(userId, targetId);
  const body = String(draft?.body || '');
  const richText = draftRichText(draft);
  const hasContent = Boolean(
    body.trim() ||
    hasRichTextContent(richText) ||
    draft?.localId ||
    draft?.jobId ||
    draft?.assetId ||
    replyTarget
  );
  try {
    if (!hasContent) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, serializeComposerDraft(body, richText, draft, replyTarget));
  } catch {
    // Ignore storage quota / private-mode errors without blocking typing.
  }
}

export function loadComposerDraft(storage, userId, targetId) {
  if (!storage || !userId || !targetId) return null;
  try {
    const raw = storage.getItem(composerDraftKey(userId, targetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearComposerDraft(storage, userId, targetId) {
  if (!storage || !userId || !targetId) return;
  try {
    storage.removeItem(composerDraftKey(userId, targetId));
  } catch {}
}
