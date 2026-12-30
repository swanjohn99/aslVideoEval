// Pure canonical ordering, partitioning, and participation schedule helpers for Studio.
// Uses canonical Comment purpose, owner, parentId, and videoInstanceId fields.
import {formatScheduleDay} from './schedule-dates.js';
import {nextScheduleBoundary} from '../shared/classes-data/scheduling.js';
import {resolveVideoPlacement} from '../shared/classes-data/studio-records.js';

const compareCreated = (a, b) =>
  (Number(a?.createdAt) || 0) - (Number(b?.createdAt) || 0) ||
  String(a?.id || '').localeCompare(String(b?.id || ''));

export function isStudioInstruction(record) {
  return Boolean(record && record.purpose === 'instruction');
}

export function isStudentSubmission(record) {
  return Boolean(record && (record.purpose === 'writtenSubmission' || record.purpose === 'videoSubmission'));
}

export function isGeneralFeedback(record) {
  return Boolean(record && record.purpose === 'generalFeedback');
}

// Private student views already identify the viewer; grouped views identify each student once.
export function showStudioCommentAuthor(record, {isAssignment = false, commentsPrivate = false, isTeacher = false, grouped = false, viewerId = null} = {}) {
  if (!record || isStudioInstruction(record)) return false;
  if (record.authorRole === 'teacher') return true;
  if (grouped) return false;
  return !(!isTeacher && (isAssignment || commentsPrivate) && viewerId != null && record.authorId === viewerId);
}

export function partitionStudioDiscussion(comments) {
  const instructions = [];
  const discussion = [];
  for (const record of comments || []) {
    if (!record) continue;
    (isStudioInstruction(record) ? instructions : discussion).push(record);
  }
  instructions.sort(compareCreated);
  return {instructions, discussion};
}

export function orderDiscussionThreads(comments) {
  const ordered = [...(comments || [])].sort(compareCreated);
  const byId = new Map(ordered.map(c => [c.id, c]));
  const rootId = record => {
    const seen = new Set([record.id]);
    let current = record;
    while (current.parentId && byId.has(current.parentId)) {
      if (seen.has(current.parentId)) return record.id;
      seen.add(current.parentId);
      current = byId.get(current.parentId);
    }
    return current.id;
  };
  const children = new Map();
  for (const record of ordered) {
    const root = rootId(record);
    if (root !== record.id) {
      if (!children.has(root)) children.set(root, []);
      children.get(root).push(record);
    }
  }
  return ordered.filter(c => rootId(c) === c.id).flatMap(c => [c, ...(children.get(c.id) || [])]);
}

// Resolve the target video placement for a timed comment using canonical videoInstanceId.
export function studentTimedCommentVideo(record, allComments) {
  if (!record?.videoInstanceId) return undefined;
  const resolved = resolveVideoPlacement(allComments, record.videoInstanceId);
  return resolved ? resolved.comment : undefined;
}

export function studioStageAuthor(record, hasSelection = true) {
  if (!hasSelection) return '';
  if (!record || record.authorRole === 'teacher' || isStudioInstruction(record)) return 'Teacher';
  return record.authorName || 'Student';
}

// Class comment preferences are presentation policy, not assignment response permissions.
export function studioCommentOptions(item, {isTeacher = false, isSubmission = false} = {}) {
  const exempt = isTeacher || Boolean(item?.is_assignment && isSubmission);
  return {video: exempt || item?.allow_video_comments !== false, text: exempt || item?.allow_text_comments !== false};
}

export function studioCommentFormatAllowed(options, {video = false, text = false} = {}) {
  return (options.video || !video) && (options.text || !text) && (options.video || options.text);
}

export function studioParticipationStart(item, {isTeacher = false, now = Date.now()} = {}) {
  if (isTeacher || !item) return null;
  const raw = item.effective_starts_at ?? item.release_at ?? item.starts_at;
  const start = Number(raw);
  return raw != null && Number.isFinite(start) && start > now ? start : null;
}

function assignmentCutoff(item, {isTeacher = false} = {}) {
  if (isTeacher || !item) return null;
  const raw = item.is_assignment ? item.closes_at : item.ends_at;
  const end = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(end) ? end : null;
}

export function studioParticipationEnd(item, {isTeacher = false, now = Date.now()} = {}) {
  const cutoff = assignmentCutoff(item, {isTeacher});
  return cutoff !== null && now >= cutoff ? cutoff : null;
}

function participationDate(item, timestamp, includeTime) {
  /** @type {Intl.DateTimeFormatOptions} */
  const format = {dateStyle: 'medium', ...(includeTime ? {timeStyle: 'short'} : {}), timeZone: item.schedule_timezone || 'UTC'};
  try {
    return new Intl.DateTimeFormat(undefined, format).format(timestamp);
  } catch {
    return new Intl.DateTimeFormat(undefined, {...format, timeZone: 'UTC'}).format(timestamp);
  }
}

export function studioParticipationMessage(item, options = {}) {
  const start = studioParticipationStart(item, options);
  const end = studioParticipationEnd(item, options);
  if (start !== null) {
    return 'Class participation starts on ' + participationDate(item, start, true) + ' (' + (item.schedule_timezone || 'UTC') + ').' +
      (item.is_assignment ? ' You can add a submission once the assignment opens.' : '');
  }
  if (end !== null) {
    return (item.is_assignment ? 'Assignment' : 'Lesson') + ' participation ended on ' + participationDate(item, end, true) + ' (' + (item.schedule_timezone || 'UTC') + '). ' +
      (item.is_assignment ? 'New submissions' : 'New comments') + ' are no longer accepted.';
  }
  return '';
}

export function studioResponseButtonLabel(item, options = {}) {
  if (options.isTeacher || !item?.is_assignment) return '+ Add comment';
  const start = studioParticipationStart(item, options);
  if (start !== null) return 'Starts on ' + participationDate(item, start, true);
  const end = studioParticipationEnd(item, options);
  return end !== null
    ? 'Ended on ' + formatScheduleDay(end, item.schedule_timezone || 'UTC', item.cutoff_is_scheduled ?? (item.close_origin !== 'manual_close'))
    : '+ Add submission';
}

export function studioParticipationNextChange(item, {isTeacher = false, now = Date.now()} = {}) {
  const start = studioParticipationStart(item, {isTeacher, now});
  const cutoff = assignmentCutoff(item, {isTeacher});
  return nextScheduleBoundary([start, cutoff], now);
}

function latestVisibleStudentActivity(comments) {
  let latest = 0;
  for (const comment of comments) {
    latest = Math.max(latest, Number(comment?.createdAt) || 0);
  }
  return latest;
}

function normalizeStudentThreadsById(studentThreads = [], {excludeDrafts = false} = {}) {
  const byId = new Map();
  for (const thread of studentThreads || []) {
    if (!thread?.student_id) continue;
    const studentId = String(thread.student_id);
    const visibleComments = (thread.comments || []).filter(c => c && (!excludeDrafts || c.status !== 'draft'));
    if (!visibleComments.length) continue;
    const visibleReplies = (thread.replies || []).filter(Boolean);
    const existing = byId.get(studentId);
    if (!existing) {
      byId.set(studentId, {
        studentId,
        studentName: String(thread.student_name || 'Student'),
        studentRevision: thread.student_revision ?? 0,
        teacherRevision: thread.teacher_revision ?? 0,
        reviewedAt: thread.reviewed_at ?? null,
        comments: [...visibleComments],
        replies: [...visibleReplies]
      });
    } else {
      existing.comments.push(...visibleComments);
      existing.replies.push(...visibleReplies);
      existing.studentRevision = Math.max(existing.studentRevision, thread.student_revision ?? 0);
      existing.teacherRevision = Math.max(existing.teacherRevision, thread.teacher_revision ?? 0);
    }
  }
  return [...byId.values()].map(group => ({
    ...group,
    reviewed: group.reviewedAt != null,
    latest: latestVisibleStudentActivity(group.comments),
    entries: orderDiscussionThreads([...group.comments, ...group.replies])
  }));
}

export function groupPrivateLessonReviews(studentThreads = []) {
  const groups = normalizeStudentThreadsById(studentThreads, {excludeDrafts: true})
    .sort((a, b) =>
      Number(a.reviewed) - Number(b.reviewed) ||
      (a.reviewed ? Number(b.reviewedAt) - Number(a.reviewedAt) : b.latest - a.latest) ||
      a.studentName.localeCompare(b.studentName) ||
      a.studentId.localeCompare(b.studentId)
    );
  const reviewed = groups.filter(g => g.reviewed).length;
  return {
    groups,
    counts: {remaining: groups.length - reviewed, reviewed, unknown: 0}
  };
}

export function groupPublicLessonDiscussion({teacherComments = [], studentThreads = []} = {}) {
  const groups = normalizeStudentThreadsById(studentThreads, {excludeDrafts: false})
    .sort((a, b) => b.latest - a.latest || a.studentId.localeCompare(b.studentId));
  return {
    groups,
    legacyTeacherComments: orderDiscussionThreads((teacherComments || []).filter(Boolean))
  };
}
