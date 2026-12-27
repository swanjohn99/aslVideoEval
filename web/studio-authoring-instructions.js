import {commentAttachments, commentPreview} from '../shared/classes-data/comment-rich-text.js';

const EXCLUDED_KINDS = new Set(['reply', 'submission', 'feedback', 'quiz_answer']);
const nonEmpty = value => typeof value === 'string' && value.trim() ? value.trim() : null;

function isLinkedLibraryNode(item) {
  const mode = item.source?.mode || item.reuse_mode || null;
  return mode === 'link' || (mode !== 'copy' && Boolean(item.library_id));
}

function promptInstruction(item, isAssignment) {
  const description = Array.isArray(item.description_rich) && item.description_rich.length
    ? item.description_rich
    : item.description;
  const assetId = nonEmpty(item.asset_id) || nonEmpty(item.video_asset_id);
  const isRich = Array.isArray(description);
  const text = isRich ? commentPreview({rich_text: description}) : (nonEmpty(description) || '');
  const hasAttachments = isRich && commentAttachments(description).length > 0;
  if (!text && !hasAttachments && !assetId) return null;
  return {
    id: '__prompt__',
    is_prompt: true,
    is_study_material: true,
    status: item.publication_state === 'draft' ? 'draft' : 'published',
    asset_id: assetId,
    body: text || (assetId ? (isAssignment ? 'Assignment video prompt' : 'Lesson video') : ''),
    ...(isRich && (text || (hasAttachments && !assetId)) ? {rich_text: description} : {})
  };
}

function isExcludedComment(comment) {
  return comment.is_teacher === false ||
    comment.is_study_material === false ||
    Boolean(comment.target_comment_id || comment.replyStudentId || comment.student_id) ||
    EXCLUDED_KINDS.has(comment.comment_kind);
}

function studyCommentInstruction(comment, seen) {
  if (!comment || typeof comment !== 'object') return null;
  const id = nonEmpty(comment.id);
  if (!id || seen.has(id) || isExcludedComment(comment)) return null;
  seen.add(id);
  return {
    id,
    is_prompt: false,
    is_study_material: true,
    status: comment.status === 'draft' ? 'draft' : 'published',
    asset_id: nonEmpty(comment.asset_id) || nonEmpty(comment.video_asset_id),
    body: typeof comment.body === 'string' ? comment.body : '',
    ...(Array.isArray(comment.rich_text) ? {rich_text: comment.rich_text} : {}),
    ...(Number.isFinite(comment.timestamp) ? {timestamp: comment.timestamp} : {}),
    ...(nonEmpty(comment.parent_comment_id) ? {parent_comment_id: nonEmpty(comment.parent_comment_id)} : {}),
    ...(nonEmpty(comment.comment_kind) ? {comment_kind: nonEmpty(comment.comment_kind)} : {}),
    ...(comment.question && typeof comment.question === 'object' ? {question: structuredClone(comment.question)} : {}),
    ...(Number.isFinite(comment.created_at) ? {created_at: comment.created_at} : {})
  };
}

// Project an owned lesson or assignment into its prompt and own study comments.
// Never reads discussion threads, replies, submissions, feedback or quiz answers.
export function authoringItemInstructions(item, {viewClassSnapshot = false} = {}) {
  if (!item || typeof item !== 'object') return [];
  const kind = item.library_type || item.type || null;
  if (kind && kind !== 'lesson' && kind !== 'assignment') return [];
  if (isLinkedLibraryNode(item) && !viewClassSnapshot) return [];
  const result = [];
  const seen = new Set();
  const prompt = promptInstruction(item, kind === 'assignment' || Boolean(item.is_assignment));
  if (prompt) {
    result.push(prompt);
    seen.add(prompt.id);
  }
  for (const comment of Array.isArray(item.comments) ? item.comments : []) {
    const entry = studyCommentInstruction(comment, seen);
    if (entry) result.push(entry);
  }
  return result;
}

// Convert the parent's authorized instruction comments before mounting the shell.
// The list carries display text and comment identity, not media URLs or submissions.
export function authoringInstructionRows(items) {
  return items.map((item,index) => ({
    id:item.id,
    label:item.comment_kind === 'question'
      ? `Quiz checkpoint ${index + 1}`
      : `${item.asset_id ? 'Video' : 'Text'} instruction ${index + 1}`,
    preview:commentPreview(item)
  }));
}
