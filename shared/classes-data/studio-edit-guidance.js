// Pure decision-to-guidance mapper for Teacher Studio's "How to edit" dialog (#679).
// Reuses canonical permissions and direct-split classification from Classes (#674/#675).
// No DOM, network, IndexedDB, or Node runtime imports.
import {classifyDirectAssignmentEdit, partitionAssignmentAudience} from './assignment-split-policy.js';
import {resolveInstructionalPermissions} from './instructional-permissions.js';
import {hasClassEnded, isInactiveClass} from './class-projection.js';

const plural = (count, singular, pluralWord = singular + 's') => count === 1 ? singular : pluralWord;
const capitalize = word => word ? word[0].toUpperCase() + word.slice(1) : '';
const studentPhrase = count => `${count} ${plural(count, 'student')}`;
const demonstrativeStudents = count => count === 1 ? 'that 1 student' : `those ${count} students`;
const remainingStudents = count => count === 1 ? 'the 1 remaining student' : `the other ${count} students`;
const allAssignedPhrase = count => count === 1 ? 'the 1 assigned student' : `all ${count} assigned students`;

function formatCountsLine(partition) {
  return `${partition.assignedCount} assigned · ${partition.inProgressCount} in progress · ${partition.submittedCount} submitted`;
}

function commonAssignmentDetails() {
  return [
    'Opening the editor, canceling, or saving unchanged content creates no new version.',
    'Protected content includes instruction text, embedded links/attachments, instructional images/videos, and quiz questions. Administrative changes (such as dates or student access) stay on this version.'
  ];
}

const ASSIGNMENT_FOOTER = 'This guidance reflects student activity when opened and may change as students start work. Classes rechecks live participation before editing and saving.';

function baseResult(overrides = {}) {
  return {
    outcome: '',
    title: 'How to edit',
    countsLine: '',
    summary: '',
    emphasis: '',
    details: [],
    footer: '',
    canRetry: false,
    partition: null,
    decisionMode: null,
    ...overrides
  };
}

function inactiveClassGuidance({kind, course}) {
  const label = kind === 'assignment' ? 'assignment' : 'lesson';
  const details = [
    `This class is inactive or read-only, so this ${label} cannot be edited here.`,
    'You can still inspect the saved instructions in Classes with View in Studio.',
    'To make an editable version, open Classes and use More options ⌄ → Copy class (or Add to Library, then add a copy to an editable class).'
  ];
  if (kind === 'assignment') {
    details.push('Original student submissions, feedback, and history remain intact.');
  }
  return baseResult({
    outcome: 'inactive_class',
    title: course?.title ? `Read-only class: ${course.title}` : 'This class is read-only',
    summary: `This ${label} is in an inactive or read-only class and cannot be edited directly.`,
    details
  });
}

function linkedAncestorGuidance({kind, perms, classEnded}) {
  const label = kind === 'assignment' ? 'assignment' : 'lesson';
  const ancestor = perms.controllingAncestor;
  const ancestorKind = ancestor?.kind || 'class';
  const ancestorLabel = capitalize(ancestorKind);
  const ancestorName = ancestor?.title ? ` “${ancestor.title}”` : '';
  const details = [];
  if (classEnded) {
    details.push(`Because this class has already ended, edits in the source ${ancestorLabel} Library will no longer sync to this class.`);
  } else {
    details.push(`To update the shared source, open Classes, find the linked ${ancestorKind}${ancestorName}, and select Linked · Open source.`);
  }
  details.push(`To edit this ${label} independently in Classes, detach the controlling ${ancestorKind}${ancestorName} first via More options ⌄ → Detach.`);
  if (perms.directLink) {
    details.push(`This ${label} also has its own direct Library link, so after detaching the ${ancestorKind}, detach this ${label} separately to unlock Edit in Studio.`);
  }
  details.push('Class administration settings (such as dates, publication, and student access) remain editable in Classes without detaching.');
  return baseResult({
    outcome: 'linked_ancestor',
    title: `Controlled by linked ${ancestorLabel}`,
    summary: `This ${label} inherits its instructions from the linked ${ancestorLabel}${ancestorName} (Locked · Linked ${ancestorLabel}).`,
    details
  });
}

function linkedDirectGuidance({kind, classEnded}) {
  const label = kind === 'assignment' ? 'assignment' : 'lesson';
  const kindLabel = capitalize(label);
  const details = [];
  if (classEnded) {
    details.push(`Because this class has already ended, edits in the ${kindLabel} Library will no longer sync to this class.`);
  } else {
    details.push(`To update the shared source, open Classes, locate this ${label}, and select Linked · Open source.`);
  }
  details.push(`To make an independent editable copy here, open Classes, select More options ⌄ → Detach on this ${label}, and then select Edit in Studio.`);
  details.push('Class administration settings (such as dates, publication, and student access) remain editable in Classes without detaching.');
  return baseResult({
    outcome: 'linked_direct',
    title: `Linked ${label}`,
    summary: `This ${label} is directly linked to the ${kindLabel} Library (Linked · Open source).`,
    details
  });
}

function manualCopyWorkflowLines({assignedCount = 0} = {}) {
  const accessNote = assignedCount > 0
    ? 'New copies default to All students, so review Student access carefully before publishing and notify intended students separately.'
    : 'Review Student access before publishing and notify intended students separately.';
  return [
    'To make a revised version manually, open Classes and use More options ⌄ → Add to Library on this assignment, then add a Copy into the unit (or create a new draft assignment).',
    accessNote
  ];
}

function inPlaceGuidance({partition, restricted}) {
  const details = [...commonAssignmentDetails()];
  if (partition.assignedCount === 0) {
    return baseResult({
      outcome: 'in_place',
      title: 'Edit in place',
      countsLine: formatCountsLine(partition),
      summary: 'Open Classes, locate this assignment, select Edit in Studio, and save. No students are currently assigned, so changes apply in place.',
      details: ['Review Student access in Classes when you are ready to assign students.', ...details],
      footer: ASSIGNMENT_FOOTER,
      partition,
      decisionMode: 'in_place'
    });
  }
  if (restricted) {
    details.unshift('This assignment uses Selected students access, so future students who join the class will not gain access automatically.');
  }
  return baseResult({
    outcome: 'in_place',
    title: 'Edit in place',
    countsLine: formatCountsLine(partition),
    summary: `Open Classes → locate this assignment → Edit in Studio → save. Changes apply to ${allAssignedPhrase(partition.assignedCount)} in place.`,
    details,
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'in_place'
  });
}

function splitKeepingClause(partition, retainedOnlyFormer) {
  if (retainedOnlyFormer) {
    return 'Retained work from a former class member stays on the original assignment with its feedback and deadlines intact.';
  }
  const keptParts = [];
  if (partition.inProgressCount > 0) keptParts.push(`${partition.inProgressCount} in progress`);
  if (partition.submittedCount > 0) keptParts.push(`${partition.submittedCount} submitted`);
  const keptBreakdown = keptParts.length ? ` (${keptParts.join(', ')})` : '';
  return `Saving changed protected content keeps ${studentPhrase(partition.startedCount)}${keptBreakdown} on the original assignment with their work, feedback, and deadlines intact.`;
}

function splitGuidance({partition, retainedOnlyFormer}) {
  const moveClause = partition.notStartedCount === 1
    ? 'The 1 remaining student loses access to the original and moves to a new draft in the same unit.'
    : `${capitalize(remainingStudents(partition.notStartedCount))} lose access to the original and move to a new draft in the same unit.`;
  const movedAccess = demonstrativeStudents(partition.notStartedCount);
  return baseResult({
    outcome: 'split',
    title: 'Edit creates a new draft version',
    countsLine: formatCountsLine(partition),
    summary: `Open Classes → locate this assignment → Edit in Studio → confirm the warning (Edit as new version) → edit → save. ${splitKeepingClause(partition, retainedOnlyFormer)} ${moveClause}`,
    emphasis: `Publish the draft so ${movedAccess} can access the assignment again.`,
    details: [
      'Both the original assignment and the new draft switch to Selected students access based on the current assigned students, so future joiners will not gain access automatically.',
      'For redos, manually include the intended students in Student access and notify them separately (no notifications are sent automatically).',
      ...commonAssignmentDetails()
    ],
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'split'
  });
}

function blockedNoAuthorizedGuidance({partition}) {
  return baseResult({
    outcome: 'blocked_no_authorized',
    title: 'Protected content cannot be edited',
    countsLine: formatCountsLine(partition),
    summary: 'No currently assigned students remain, and retained work from a former class member locks this assignment’s original instructions. Direct instructional changes are blocked to preserve that history.',
    details: [
      ...manualCopyWorkflowLines({assignedCount: 0}),
      ...commonAssignmentDetails()
    ],
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'blocked_no_eligible'
  });
}

function blockedAllSubmittedGuidance({partition, createDraftCopyAvailable}) {
  const submittedLead = partition.submittedCount === 1
    ? 'The 1 assigned student has submitted this assignment.'
    : `All ${studentPhrase(partition.submittedCount)} have submitted this assignment.`;
  const summary = createDraftCopyAvailable
    ? `${submittedLead} Direct instructional edits are blocked to preserve original work and feedback. Open Classes → Edit in Studio → confirm the warning → select Create draft copy.`
    : `${submittedLead} Direct instructional edits are blocked to preserve original work and feedback.`;
  const details = createDraftCopyAvailable
    ? [
        'Previously participating students start unchecked in the new draft. Edit the draft, select the intended students, publish it, and notify them separately.',
        'Original student submissions, feedback, and deadlines stay intact.',
        ...commonAssignmentDetails()
      ]
    : [
        'Prototype note: the Create draft copy warning action (#675) is not yet available in this prototype, and Classes does not have a permanent Duplicate button for assignments.',
        ...manualCopyWorkflowLines({assignedCount: partition.assignedCount}),
        'Original student submissions, feedback, and deadlines stay intact.',
        ...commonAssignmentDetails()
      ];
  return baseResult({
    outcome: 'blocked_all_submitted',
    title: createDraftCopyAvailable ? 'Create a draft copy to revise' : 'Protected content cannot be edited',
    countsLine: formatCountsLine(partition),
    summary,
    details,
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'blocked_no_eligible'
  });
}

function blockedAllStartedGuidance({partition}) {
  const breakdown = partition.submittedCount > 0
    ? `${partition.inProgressCount} in progress and ${partition.submittedCount} submitted`
    : `${partition.inProgressCount} in progress`;
  const starterPhrase = partition.assignedCount === 1
    ? 'The 1 assigned student has already started'
    : `All ${partition.assignedCount} assigned students have already started`;
  return baseResult({
    outcome: 'blocked_all_started',
    title: 'Protected content cannot be edited',
    countsLine: formatCountsLine(partition),
    summary: `${starterPhrase} (${breakdown}). Direct instructional changes are blocked to preserve the original assignment and ongoing student work.`,
    details: [
      ...manualCopyWorkflowLines({assignedCount: partition.assignedCount}),
      ...commonAssignmentDetails()
    ],
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'blocked_no_eligible'
  });
}

function blockedClosedGuidance({partition}) {
  return baseResult({
    outcome: 'blocked_closed',
    title: 'Protected content cannot be edited',
    countsLine: formatCountsLine(partition),
    summary: 'This assignment is closed and already has student participation. Direct instructional changes are blocked so the original assignment and student work are preserved without reopening it.',
    details: [
      'Permitted administrative settings (such as dates or Reopen submissions in an active class) remain editable in Classes.',
      ...manualCopyWorkflowLines({assignedCount: partition.assignedCount}),
      ...commonAssignmentDetails()
    ],
    footer: ASSIGNMENT_FOOTER,
    partition,
    decisionMode: 'blocked_closed'
  });
}

function unavailableGuidance({participationStatus, errorMessage}) {
  const isOffline = participationStatus === 'offline';
  const summary = isOffline
    ? 'Current student activity cannot be verified while offline. Reconnect to the internet and select Retry (or reopen How to edit) to check whether editing will apply in place or create a draft.'
    : `Current student activity cannot be verified right now${errorMessage ? `: ${errorMessage}` : '.'} Select Retry or reopen How to edit to try again.`;
  return baseResult({
    outcome: 'unavailable',
    title: 'Activity could not be verified',
    summary,
    details: [
      'ClipResponse never assumes zero student participation when verification fails.',
      'Classes will still recheck live student participation before editing or saving.'
    ],
    footer: ASSIGNMENT_FOOTER,
    canRetry: true
  });
}

function isGuidanceClassReadOnly(course, now) {
  return Boolean(
    course?.archived_at ||
    course?.read_only ||
    course?.inactive ||
    (course && isInactiveClass(course, now))
  );
}

function assignmentParticipationGuidance({course, unit, item, participation, now, createDraftCopyAvailable}) {
  const classified = classifyDirectAssignmentEdit({course, unit, item, participation, now});
  const partition = partitionAssignmentAudience(participation);
  if (classified.mode === 'in_place') {
    return inPlaceGuidance({partition, restricted: Boolean(participation.restricted)});
  }
  if (classified.mode === 'split') {
    return splitGuidance({partition, retainedOnlyFormer: classified.retainedOnlyFormer});
  }
  if (classified.mode === 'blocked_closed') {
    return blockedClosedGuidance({partition});
  }
  if (partition.assignedCount === 0) {
    return blockedNoAuthorizedGuidance({partition});
  }
  if (partition.inProgressCount === 0 && partition.submittedCount === partition.assignedCount) {
    return blockedAllSubmittedGuidance({partition, createDraftCopyAvailable});
  }
  return blockedAllStartedGuidance({partition});
}

function attachVerifiedCounts(result, normalizedKind, participationStatus, participation) {
  if (normalizedKind === 'assignment' && participationStatus === 'ok' && participation) {
    const partition = partitionAssignmentAudience(participation);
    return {...result, countsLine: formatCountsLine(partition), partition};
  }
  return result;
}

function resolveStaticLockGuidance({normalizedKind, course, unit, item, classReadOnly, classEnded, participationStatus, participation}) {
  if (classReadOnly) {
    return attachVerifiedCounts(inactiveClassGuidance({kind: normalizedKind, course}), normalizedKind, participationStatus, participation);
  }
  const ancestors = [
    course ? {kind: 'class', node: course} : null,
    unit ? {kind: 'unit', node: unit} : null
  ].filter(Boolean);
  const perms = resolveInstructionalPermissions({
    workspace: 'classes',
    kind: normalizedKind,
    node: item,
    ancestors,
    classReadOnly,
    classArchived: Boolean(course?.archived_at),
    workspaceReadOnly: false,
    workspaceEditable: true
  });
  if (perms.inheritedLock) {
    return attachVerifiedCounts(linkedAncestorGuidance({kind: normalizedKind, perms, classEnded}), normalizedKind, participationStatus, participation);
  }
  if (perms.activeLinkBoundary || (!perms.effectivelyLinked && item?.linked_library)) {
    return attachVerifiedCounts(linkedDirectGuidance({kind: normalizedKind, classEnded}), normalizedKind, participationStatus, participation);
  }
  return null;
}

/**
 * Map canonical Classes permissions and assignment split classification into
 * Teacher Studio's "How to edit" dialog guidance.
 */
export function buildStudioEditGuidance({
  kind = 'lesson',
  course = null,
  unit = null,
  item = null,
  participation = null,
  participationStatus = 'ok',
  errorMessage = '',
  now = Date.now(),
  createDraftCopyAvailable = false
} = {}) {
  const normalizedKind = kind === 'assignment' ? 'assignment' : 'lesson';
  const classReadOnly = isGuidanceClassReadOnly(course, now);
  const classEnded = Boolean(course && hasClassEnded(course, now));
  const staticLock = resolveStaticLockGuidance({normalizedKind, course, unit, item, classReadOnly, classEnded, participationStatus, participation});
  if (staticLock) return staticLock;
  if (normalizedKind === 'lesson') {
    return baseResult({
      outcome: 'lesson_editable',
      title: 'How to edit this lesson',
      summary: 'Open Classes, locate this lesson, and select Edit in Studio.'
    });
  }
  if (participationStatus === 'loading') {
    return baseResult({
      outcome: 'loading',
      title: 'Checking student activity…',
      summary: 'Checking current student activity for this assignment…'
    });
  }
  if (participationStatus === 'offline' || participationStatus === 'error' || !participation) {
    return unavailableGuidance({participationStatus, errorMessage});
  }
  return assignmentParticipationGuidance({course, unit, item, participation, now, createDraftCopyAvailable});
}
