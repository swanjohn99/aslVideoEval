import test from 'node:test';
import assert from 'node:assert/strict';
import {buildStudioEditGuidance} from '../../shared/classes-data/studio-edit-guidance.js';
import {
  partitionAssignmentAudience,
  isAssignmentOpenForSplit,
  classifyDirectAssignmentEdit,
  formatSplitWarningCopy,
  formatSplitReminderCopy,
  formatBlockedSplitCopy
} from '../../shared/classes-data/assignment-split-policy.js';
import {
  MAX_WRITTEN_QUIZ_ANSWER_LENGTH,
  publishedQuizQuestions,
  validateQuizAnswer,
  isQuizAnswerValidForQuestion,
  evaluateQuizCompletion,
  computeQuizLifecycleState,
  computeQuizCorrectness
} from '../../shared/classes-data/quiz-submission.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);

function baseCourse(overrides = {}) {
  return {
    id: 'c1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    timezone: 'UTC',
    ...overrides
  };
}

function baseUnit(overrides = {}) {
  return {
    id: 'u1',
    title: 'Unit 1',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    ...overrides
  };
}

function baseItem(overrides = {}) {
  return {
    id: 'a1',
    type: 'assignment',
    title: 'Assign 1',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    closes_at: END,
    grace_days: 0,
    ...overrides
  };
}

test('studio-edit-guidance.js covers all outcomes, singular/plural phrasing, and lock states', () => {
  const course = baseCourse();
  const unit = baseUnit();
  const item = baseItem();

  // Editable lesson
  assert.equal(buildStudioEditGuidance({kind: 'lesson', course, unit, item: baseItem({type: 'lesson'}), now: NOW}).outcome, 'lesson_editable');

  // Inactive / read-only / archived class (both lesson & assignment, with/without title, with verified counts)
  assert.equal(buildStudioEditGuidance({kind: 'lesson', course: baseCourse({archived_at: NOW - 1000}), unit, item, now: NOW}).outcome, 'inactive_class');
  const roAssign = buildStudioEditGuidance({
    kind: 'assignment',
    course: {read_only: true},
    unit,
    item,
    participation: {retained: false, authorized: ['s1'], started: [], submitted: []},
    participationStatus: 'ok',
    now: NOW
  });
  assert.equal(roAssign.outcome, 'inactive_class');
  assert.ok(roAssign.countsLine.includes('1 assigned'));

  // Linked ancestor (active class + ended class + directLink on child)
  const linkedClass = baseCourse({library_id: 'lib-c', reuse_mode: 'link'});
  const directLinkedItem = baseItem({library_id: 'lib-a', reuse_mode: 'link'});
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course: linkedClass, unit, item: directLinkedItem, now: NOW}).outcome, 'linked_ancestor');
  assert.equal(buildStudioEditGuidance({kind: 'lesson', course: baseCourse({library_id: 'lib-c', reuse_mode: 'link', ends_at: NOW - 1000, archived_at: null}), unit, item: baseItem({type: 'lesson'}), now: NOW}).outcome, 'inactive_class');
  const linkedUnit = baseUnit({library_id: 'lib-u', reuse_mode: 'link'});
  assert.equal(buildStudioEditGuidance({kind: 'lesson', course, unit: linkedUnit, item: baseItem({type: 'lesson'}), now: NOW}).outcome, 'linked_ancestor');

  // Linked direct (via reuse_mode: 'link' and via linked_library flag)
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item: directLinkedItem, now: NOW}).outcome, 'linked_direct');
  assert.equal(buildStudioEditGuidance({kind: 'lesson', course, unit, item: baseItem({type: 'lesson', linked_library: true}), now: NOW}).outcome, 'linked_direct');

  // Loading, offline, error, missing participation
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participationStatus: 'loading', now: NOW}).outcome, 'loading');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participationStatus: 'offline', now: NOW}).outcome, 'unavailable');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participationStatus: 'error', errorMessage: 'Timeout', now: NOW}).outcome, 'unavailable');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participationStatus: 'error', now: NOW}).outcome, 'unavailable');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: null, now: NOW}).outcome, 'unavailable');

  // In place: 0 assigned, 1 assigned restricted, 2 assigned
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: false, authorized: [], started: [], submitted: []}, now: NOW}).outcome, 'in_place');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: false, authorized: ['s1'], started: [], submitted: [], restricted: true}, now: NOW}).outcome, 'in_place');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: false, authorized: ['s1', 's2'], started: [], submitted: []}, now: NOW}).outcome, 'in_place');

  // Split: retainedOnlyFormer, 1 remaining + inProgress + submitted, multiple remaining
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1'], started: [], submitted: []}, now: NOW}).outcome, 'split');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1', 's2', 's3'], started: ['s1', 's2'], submitted: ['s1']}, now: NOW}).outcome, 'split');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1', 's2', 's3', 's4'], started: ['s1'], submitted: []}, now: NOW}).outcome, 'split');

  // Blocked: no authorized, all submitted (1 & 2, createDraftCopyAvailable true & false), all started (1 & 2, with/without submitted), closed
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: [], started: [], submitted: []}, now: NOW}).outcome, 'blocked_no_authorized');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1'], started: ['s1'], submitted: ['s1']}, createDraftCopyAvailable: false, now: NOW}).outcome, 'blocked_all_submitted');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1', 's2'], started: ['s1', 's2'], submitted: ['s1', 's2']}, createDraftCopyAvailable: true, now: NOW}).outcome, 'blocked_all_submitted');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1'], started: ['s1'], submitted: []}, now: NOW}).outcome, 'blocked_all_started');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item, participation: {retained: true, authorized: ['s1', 's2'], started: ['s1', 's2'], submitted: ['s1']}, now: NOW}).outcome, 'blocked_all_started');
  assert.equal(buildStudioEditGuidance({kind: 'assignment', course, unit, item: baseItem({closes_at: NOW - 1000, ends_at: NOW - 1000}), participation: {retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []}, now: NOW}).outcome, 'blocked_closed');
});

test('assignment-split-policy.js covers audience partition, copy formatters, and blocked messages', () => {
  const part = partitionAssignmentAudience({
    authorized: ['s1', 's1', '', null, 's2', 's3'],
    started: ['s1', 's2', 'outsider'],
    submitted: ['s1', 'not-started']
  });
  assert.deepEqual(part.authorizedIds, ['s1', 's2', 's3']);
  assert.deepEqual(part.startedIds, ['s1', 's2']);
  assert.deepEqual(part.submittedIds, ['s1']);
  assert.deepEqual(part.inProgressIds, ['s2']);
  assert.deepEqual(part.notStartedIds, ['s3']);

  assert.equal(isAssignmentOpenForSplit(null, null, null, NOW), false);
  const w1 = formatSplitWarningCopy({partition: part, retainedOnlyFormer: false});
  assert.ok(w1.impactLead.includes('the 1 student'));
  const w2 = formatSplitWarningCopy({partition: {...part, assignedCount: 1, notStartedCount: 2}, retainedOnlyFormer: true});
  assert.ok(w2.impactLead.includes('the 2 students'));
  assert.ok(w2.retainedNote.includes('former class member'));

  assert.ok(formatSplitReminderCopy({draftCount: 1, committed: true}).includes('the 1 student'));
  assert.ok(formatSplitReminderCopy({draftCount: 3, committed: false}).includes('waiting for server confirmation'));

  assert.ok(formatBlockedSplitCopy({mode: 'blocked_closed', partition: part}).message.includes('already closed'));
  assert.ok(formatBlockedSplitCopy({mode: 'blocked_no_eligible', partition: {assignedCount: 0}}).message.includes('No currently assigned'));
  assert.ok(formatBlockedSplitCopy({mode: 'blocked_no_eligible', partition: {assignedCount: 2}}).message.includes('Every assigned student'));

  const c = classifyDirectAssignmentEdit({course: baseCourse(), unit: baseUnit(), item: baseItem(), participation: null, now: NOW});
  assert.equal(c.mode, 'in_place');
});

test('quiz-submission.js covers validation, completion, lifecycle states, and correctness', () => {
  const qMc = {
    id: 'q1',
    purpose: 'quizQuestion',
    status: 'published',
    question: {format: 'multiple_choice', options: [{id: 'o1', text: 'Yes'}, {id: 'o2', text: 'No'}], correctOptionId: 'o1'}
  };
  const qMcNoKey = {
    id: 'q2',
    purpose: 'quizQuestion',
    status: 'published',
    question: {format: 'multiple_choice', options: [{id: 'o3', text: 'A'}, {id: 'o4', text: 'B'}]}
  };
  const qWritten = {
    id: 'q3',
    purpose: 'quizQuestion',
    status: 'published',
    question: {format: 'written'}
  };
  const qDraft = {
    id: 'q4',
    purpose: 'quizQuestion',
    status: 'draft',
    question: {format: 'written'}
  };
  const item = {annotations: [qMc, qMcNoKey, qWritten, qDraft]};
  assert.equal(publishedQuizQuestions(item).length, 3);
  assert.equal(publishedQuizQuestions(null).length, 0);

  // validateQuizAnswer: valid MC + written + all error branches
  const a1 = validateQuizAnswer({questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'o1', answeredAt: 500}, item, 999);
  assert.equal(a1.answeredAt, 500);
  const a2 = validateQuizAnswer({questionId: 'q2', format: 'multiple_choice', selectedOptionId: 'o3'}, [qMc, qMcNoKey, qWritten], 999);
  assert.equal(a2.answeredAt, 999);
  const a3 = validateQuizAnswer({questionId: 'q3', format: 'written', textAnswer: '  My answer  '}, item, 999);
  assert.equal(a3.textAnswer, 'My answer');

  assert.throws(() => validateQuizAnswer(null, item), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => validateQuizAnswer({questionId: 'missing', format: 'written', textAnswer: 'x'}, item), err => err.code === 'NOT_FOUND');
  assert.throws(() => validateQuizAnswer({questionId: 'q1', format: 'written', textAnswer: 'x'}, item), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => validateQuizAnswer({questionId: 'q1', format: 'multiple_choice', selectedOptionId: ''}, item), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => validateQuizAnswer({questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'nope'}, item), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => validateQuizAnswer({questionId: 'q3', format: 'written', textAnswer: '   '}, item), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => validateQuizAnswer({questionId: 'q3', format: 'written', textAnswer: 'a'.repeat(MAX_WRITTEN_QUIZ_ANSWER_LENGTH + 1)}, item), err => err.code === 'INVALID_REQUEST');

  // isQuizAnswerValidForQuestion edge cases
  assert.equal(isQuizAnswerValidForQuestion(null, qMc), false);
  assert.equal(isQuizAnswerValidForQuestion({questionId: 'q1', format: 'written'}, qMc), false);
  assert.equal(isQuizAnswerValidForQuestion({questionId: 'q1', format: 'multiple_choice', selectedOptionId: ''}, qMc), false);
  assert.equal(isQuizAnswerValidForQuestion(a1, qMc), true);
  assert.equal(isQuizAnswerValidForQuestion(a3, qWritten), true);

  // evaluateQuizCompletion & computeQuizLifecycleState across all 5 states
  assert.equal(evaluateQuizCompletion(item, [a1]).isComplete, false);
  assert.equal(evaluateQuizCompletion(item, [a1, a2, a3]).isComplete, true);

  assert.equal(computeQuizLifecycleState({itemOrAnnotations: item}).state, 'not_started');
  assert.equal(computeQuizLifecycleState({itemOrAnnotations: item, server: {started_at: 100}}).state, 'in_progress');
  assert.equal(computeQuizLifecycleState({itemOrAnnotations: item, server: {submitted_data: {quizAnswers: [a1, a2]}}, pendingPatches: [{patch: {quizAnswer: a3}}]}).state, 'ready_to_submit');
  assert.equal(computeQuizLifecycleState({itemOrAnnotations: item, pendingPatches: [{patch: {submitQuiz: true}}], review: [{patch: {submitQuiz: true}}]}).state, 'submitting_local');
  assert.equal(computeQuizLifecycleState({itemOrAnnotations: item, server: {submitted_at: 200}}).state, 'submitted');

  // computeQuizCorrectness
  assert.deepEqual(computeQuizCorrectness(item, [a1, a2, a3]), {q1: {isCorrect: true}});
  assert.deepEqual(computeQuizCorrectness(item, [{questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'o2'}]), {q1: {isCorrect: false}});
  assert.deepEqual(computeQuizCorrectness(item, []), {});
});
