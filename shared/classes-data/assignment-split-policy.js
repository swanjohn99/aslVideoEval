// Shared audience partition and direct protected-edit policy for Classes assignments.
// Used by Library-triggered splits, direct Classes protected splits, and server validation.
import {participationWindow} from './scheduling.js';

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128;

function uniqueIds(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const value of list) {
    if (!validId(value) || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function partitionAssignmentAudience({authorized = [], started = [], submitted = []} = {}) {
  const authorizedIds = uniqueIds(authorized);
  const authorizedSet = new Set(authorizedIds);
  const startedIds = uniqueIds(started).filter(uid => authorizedSet.has(uid));
  const startedSet = new Set(startedIds);
  const submittedIds = uniqueIds(submitted).filter(uid => startedSet.has(uid));
  const submittedSet = new Set(submittedIds);
  const inProgressIds = startedIds.filter(uid => !submittedSet.has(uid));
  const notStartedIds = authorizedIds.filter(uid => !startedSet.has(uid));
  return {
    authorizedIds,
    startedIds,
    submittedIds,
    inProgressIds,
    notStartedIds,
    assignedCount: authorizedIds.length,
    startedCount: startedIds.length,
    inProgressCount: inProgressIds.length,
    submittedCount: submittedIds.length,
    notStartedCount: notStartedIds.length
  };
}

export function isAssignmentOpenForSplit(course, unit, item, now) {
  if (!course || !unit || !item) return false;
  const {cutoff} = participationWindow(course, unit, item);
  return cutoff == null || now < cutoff;
}

export function classifyDirectAssignmentEdit({course, unit, item, participation, now}) {
  const partition = partitionAssignmentAudience(participation || {});
  const open = isAssignmentOpenForSplit(course, unit, item, now);
  if (!participation?.retained) {
    return {mode: 'in_place', open, partition, retainedOnlyFormer: false};
  }
  const retainedOnlyFormer = partition.startedCount === 0;
  if (!open) {
    return {mode: 'blocked_closed', open, partition, retainedOnlyFormer};
  }
  if (partition.notStartedCount === 0) {
    return {mode: 'blocked_no_eligible', open, partition, retainedOnlyFormer};
  }
  return {mode: 'split', open, partition, retainedOnlyFormer};
}

const plural = (count, singular, pluralWord = singular + 's') => count === 1 ? singular : pluralWord;

export function formatSplitWarningCopy({partition, retainedOnlyFormer = false}) {
  const {assignedCount, inProgressCount, submittedCount, notStartedCount} = partition;
  const assignedLabel = `${assignedCount} ${plural(assignedCount, 'student')} assigned`;
  const countsLine = `${assignedLabel} · ${inProgressCount} in progress · ${submittedCount} submitted`;
  const notStartedText = notStartedCount === 1
    ? 'the 1 student who hasn’t started'
    : `the ${notStartedCount} students who haven’t started`;
  const retainedNote = retainedOnlyFormer
    ? 'Retained work from a former class member will stay on the original assignment.'
    : 'Students who started or submitted will keep the original assignment, deadlines and all their work. Students in progress can continue working.';
  return {
    title: 'Create a new assignment version?',
    countsLine,
    impactLead: `If you save changes to the assignment content, ${notStartedText} will automatically lose access to the original and be assigned to a new draft.`,
    impactEmphasis: 'They won’t have access until you publish the new version.',
    retainedNote,
    manualGuidance: 'To have selected students start over, add them to the new version and notify them separately. To have everyone restart, also close the original and include everyone intended in the new version. No notifications are sent automatically.',
    cancelLabel: 'Cancel',
    confirmLabel: 'Edit as new version'
  };
}

export function formatSplitReminderCopy({draftCount, committed = true}) {
  const count = Math.max(0, Number(draftCount) || 0);
  const target = count === 1
    ? 'the 1 student who hasn’t started'
    : `the ${count} students who haven’t started`;
  if (!committed) {
    return `New draft saved locally and waiting for server confirmation. Once saved, publish it so ${target} can access it.`;
  }
  return `New draft created. Publish it so ${target} can access it.`;
}

export function formatBlockedSplitCopy({mode, partition}) {
  const assigned = partition?.assignedCount ?? 0;
  if (mode === 'blocked_closed') {
    return {
      title: 'Protected content cannot be edited',
      message: 'This assignment is already closed and has student participation. Protected content cannot be edited in place or split automatically. Use Duplicate to create a new assignment manually. Permitted administrative settings remain editable on this version.'
    };
  }
  const detail = assigned === 0
    ? 'No currently assigned students remain to move to a new draft.'
    : 'Every assigned student has already started this assignment, so no unstarted students remain for a new draft.';
  return {
    title: 'Protected content cannot be edited',
    message: `${detail} Use Duplicate to create a new assignment manually. Permitted administrative settings remain editable on this version.`
  };
}
