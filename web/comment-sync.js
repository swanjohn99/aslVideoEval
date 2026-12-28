// Durable canonical Comment publication: immutable destination, stable IDs, no DOM.
import {commentAttachments} from '../shared/classes-data/comment-rich-text.js';
import {createRichTextParagraph} from '../shared/classes-data/studio-records.js';

export function committedAsset(job) {
  const r = job.outcome || {};
  return r.committed_receipt?.asset_id || r.committedReceipt?.asset_id || r.canonical_receipt?.asset_id || r.asset_id || r.asset?.id || r.receipt?.asset_id || r.assetId || null;
}

const segment = encodeURIComponent;
const newId = () => globalThis.crypto.randomUUID();

export async function publishTeacherVideoComment({job, request, teacherStore}) {
  const {target, record, isDraftIsolated} = job.commentPublication;
  const assetId = committedAsset(job);
  if (!assetId) throw Error('Committed video receipt has no asset ID');
  if (!target?.id || !target.class_id || !record?.commentId) {
    throw Object.assign(Error('Missing comment destination'), {code: 'INVALID_REQUEST'});
  }
  const richText = Array.isArray(record.richText)
    ? record.richText
    : createRichTextParagraph(record.body || '');

  for (const node of commentAttachments(richText)) {
    const result = await request('/api/media/cache-permission/' + segment(node.id) + '?version=' + segment(node.id));
    if (!result.allowed || !result.download_available) {
      throw Object.assign(Error('Attachment upload pending'), {status: 409, code: 'ATTACHMENT_NOT_READY'});
    }
  }

  const now = Number.isSafeInteger(record.createdAt) ? record.createdAt : Date.now();
  const videoPlacement = {
    instanceId: record.videoInstanceId || newId(),
    assetId
  };

  const isInstruction = record.purpose === 'instruction' || isDraftIsolated || target.publication_state === 'draft';
  if (isInstruction) {
    const owner = {scope: 'class', classId: target.class_id, itemId: target.id};
    const comment = {
      id: record.commentId,
      owner,
      authorId: record.authorId || 'teacher',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText, videos: [videoPlacement]},
      status: record.status === 'draft' ? 'draft' : 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: now,
      updatedAt: now
    };
    const saved = await teacherStore.saveItemContent(target.class_id, target.id, {appendComment: comment});
    if (saved.status !== 'saved' && saved.status !== 'clean') {
      throw Object.assign(Error('Class save pending; retry after synchronization'), {code: 'SAVE_PENDING'});
    }
    return {item: saved.item};
  }

  if (target.is_assignment) {
    throw Object.assign(Error('Assignment feedback must be saved through assignment feedback.'), {code: 'FORBIDDEN', status: 403});
  }

  const path = '/api/classes-data/lessons/' + segment(target.id);
  const latest = await request(path + '/comments?class_id=' + segment(target.class_id));
  const post = (suffix, body) => request(path + suffix, {
    method: 'POST',
    body: JSON.stringify({
      class_id: target.class_id,
      client_request_id: record.requestId || record.commentId,
      ...body
    })
  });

  if (record.replyTarget) {
    const studentId = record.replyTarget.studentId;
    const parentId = record.replyTarget.commentId;
    const thread = (latest.student_threads || []).find(t => t.student_id === studentId);
    if (!thread || !(thread.comments || []).some(c => c.id === parentId)) {
      throw Object.assign(Error('Original student comment unavailable'), {code: 'NOT_FOUND'});
    }
    const replies = thread.replies || [];
    if (replies.some(c => c.id === record.commentId)) return {};
    const replyComment = {
      id: record.commentId,
      owner: {scope: 'class', classId: target.class_id, itemId: target.id, studentId},
      authorId: record.authorId || 'teacher',
      authorRole: 'teacher',
      purpose: 'discussion',
      content: {richText, videos: [videoPlacement]},
      status: record.status === 'draft' ? 'draft' : 'published',
      parentId,
      videoInstanceId: record.targetVideoInstanceId || null,
      timestampMs: Number.isSafeInteger(record.timestampMs) ? record.timestampMs : null,
      createdAt: now,
      updatedAt: now
    };
    await post('/student-comments/' + segment(studentId) + '/replies', {
      expected_teacher_revision: thread.teacher_revision || 0,
      replies: [...replies, replyComment]
    });
    return {};
  }

  const comments = latest.teacher_comments || [];
  if (comments.some(c => c.id === record.commentId)) return {};
  const discussionComment = {
    id: record.commentId,
    owner: {scope: 'class', classId: target.class_id, itemId: target.id},
    authorId: record.authorId || 'teacher',
    authorRole: 'teacher',
    purpose: 'discussion',
    content: {richText, videos: [videoPlacement]},
    status: record.status === 'draft' ? 'draft' : 'published',
    parentId: record.parentId || null,
    videoInstanceId: record.targetVideoInstanceId || null,
    timestampMs: Number.isSafeInteger(record.timestampMs) ? record.timestampMs : null,
    createdAt: now,
    updatedAt: now
  };
  await post('/teacher-comments', {
    expected_revision: latest.teacher_revision || 0,
    comments: [...comments, discussionComment]
  });
  return {};
}

export function commentRetryable(error) {
  return !['NOT_FOUND', 'READ_ONLY', 'INVALID_REQUEST', 'WORKSPACE_CHANGED', 'SAVE_REJECTED', 'FORBIDDEN', 'ASSIGNMENT_LOCKED'].includes(error?.code) &&
    (!error?.status || [408, 409, 425, 429].includes(error.status) || error.status >= 500);
}
