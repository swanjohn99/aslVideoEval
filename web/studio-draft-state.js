// Local persistence and dirty-state helpers for Studio composer drafts and prompt editing.
const DRAFT_PREFIX = 'clipresponse:studio-composer-draft:';

export function composerDraftKey(userId, targetId) {
  return `${DRAFT_PREFIX}${String(userId || '')}:${String(targetId || '')}`;
}

export function hasUnsavedComposerDraft(draft) {
  if (!draft) return false;
  return Boolean(
    String(draft.body || '').trim() ||
    draft.file ||
    draft.localId ||
    draft.jobId ||
    draft.assetId
  );
}

export function saveComposerDraft(storage, userId, targetId, draft, replyTarget = null) {
  if (!storage || !targetId) return;
  const key = composerDraftKey(userId, targetId);
  const body = String(draft?.body || '');
  const hasContent = Boolean(
    body.trim() ||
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
    storage.setItem(key, JSON.stringify({
      body,
      ...(draft?.assignmentVersion?{assignmentVersion:draft.assignmentVersion}:{}),
      ...(Array.isArray(draft?.rich_text)?{rich_text:draft.rich_text}:{}),
      timestamp: draft?.timestamp ?? 0,
      captured: Boolean(draft?.captured),
      standalone: Boolean(draft?.standalone),
      instruction: draft?.instruction,
      parentId: draft?.parentId || null,
      commentId: draft?.commentId || null,
      localId: draft?.localId || null,
      jobId: draft?.jobId || null,
      assetId: draft?.assetId || null,
      fileName: draft?.file?.name || draft?.fileName || null,
      replyTarget: replyTarget ? {
        student_id: replyTarget.student_id,
        comment_id: replyTarget.comment_id,
        author_name: replyTarget.author_name
      } : null
    }));
  } catch {
    // Ignore storage quota / private-mode errors without blocking typing.
  }
}

export function loadComposerDraft(storage, userId, targetId) {
  if (!storage || !targetId) return null;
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
  if (!storage || !targetId) return;
  try {
    storage.removeItem(composerDraftKey(userId, targetId));
  } catch {}
}
