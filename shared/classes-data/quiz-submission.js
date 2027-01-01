// Centralized canonical video quiz completion, answer validation, lifecycle state,
// and post-submission multiple-choice correctness helpers.
// Pure, JSON-native, no DOM or network I/O.

export const MAX_WRITTEN_QUIZ_ANSWER_LENGTH = 4000;

const validId = v => typeof v === 'string' && v.length > 0 && v.length <= 128;

/**
 * Extracts all published canonical quizQuestion annotations across every
 * instructional video of an assignment. Draft questions are excluded.
 */
export function publishedQuizQuestions(itemOrAnnotations) {
  const annotations = Array.isArray(itemOrAnnotations)
    ? itemOrAnnotations
    : Array.isArray(itemOrAnnotations?.annotations)
      ? itemOrAnnotations.annotations
      : [];
  return annotations.filter(a => a && a.purpose === 'quizQuestion' && a.status === 'published' && a.question);
}

/**
 * Validates a single student quiz answer against its published question definition.
 * Throws a structured error ({code, status}) on invalid payloads.
 */
export function validateQuizAnswer(raw, itemOrAnnotations, now = Date.now()) {
  const makeErr = (code, message, status = 400) => Object.assign(new Error(message), {code, status});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !validId(raw.questionId)) {
    throw makeErr('INVALID_REQUEST', 'Invalid quiz answer payload.', 400);
  }
  const questions = publishedQuizQuestions(itemOrAnnotations);
  const questionAnn = questions.find(a => a.id === raw.questionId);
  if (!questionAnn || !questionAnn.question) {
    throw makeErr('NOT_FOUND', 'Quiz question not found on this assignment.', 404);
  }
  const format = questionAnn.question.format === 'written' ? 'written' : 'multiple_choice';
  if (raw.format !== format) {
    throw makeErr('INVALID_REQUEST', 'Quiz answer format does not match the question.', 400);
  }
  const answeredAt = Number.isSafeInteger(raw.answeredAt) && raw.answeredAt >= 0 ? raw.answeredAt : now;
  if (format === 'multiple_choice') {
    if (!validId(raw.selectedOptionId)) {
      throw makeErr('INVALID_REQUEST', 'Select a valid answer option.', 400);
    }
    const validOption = (questionAnn.question.options || []).some(opt => opt && opt.id === raw.selectedOptionId);
    if (!validOption) {
      throw makeErr('INVALID_REQUEST', 'Selected option does not exist on this question.', 400);
    }
    return {
      questionId: raw.questionId,
      format: 'multiple_choice',
      selectedOptionId: raw.selectedOptionId,
      textAnswer: null,
      answeredAt,
      locked: true
    };
  }
  const text = typeof raw.textAnswer === 'string' ? raw.textAnswer.trim() : '';
  if (!text || text.length > MAX_WRITTEN_QUIZ_ANSWER_LENGTH) {
    throw makeErr('INVALID_REQUEST', `Written quiz answer must be between 1 and ${MAX_WRITTEN_QUIZ_ANSWER_LENGTH} characters.`, 400);
  }
  return {
    questionId: raw.questionId,
    format: 'written',
    selectedOptionId: null,
    textAnswer: text,
    answeredAt,
    locked: true
  };
}

/**
 * Checks whether a single stored/queued answer satisfies a published question definition.
 */
export function isQuizAnswerValidForQuestion(answer, questionAnn) {
  if (!answer || !questionAnn?.question || answer.questionId !== questionAnn.id) return false;
  const format = questionAnn.question.format === 'written' ? 'written' : 'multiple_choice';
  if (answer.format !== format) return false;
  if (format === 'multiple_choice') {
    if (!validId(answer.selectedOptionId)) return false;
    return (questionAnn.question.options || []).some(opt => opt && opt.id === answer.selectedOptionId);
  }
  const text = typeof answer.textAnswer === 'string' ? answer.textAnswer.trim() : '';
  return text.length > 0 && text.length <= MAX_WRITTEN_QUIZ_ANSWER_LENGTH;
}

function indexQuizAnswers(quizAnswers) {
  const byQuestionId = new Map();
  for (const ans of Array.isArray(quizAnswers) ? quizAnswers : []) {
    if (ans?.questionId && !byQuestionId.has(ans.questionId)) {
      byQuestionId.set(ans.questionId, ans);
    }
  }
  return byQuestionId;
}

/**
 * Evaluates whether every published quiz question across every instructional video
 * has a valid answer. Draft questions are never counted.
 */
export function evaluateQuizCompletion(itemOrAnnotations, quizAnswers) {
  const questions = publishedQuizQuestions(itemOrAnnotations);
  const byQuestionId = indexQuizAnswers(quizAnswers);
  const missingQuestionIds = [];
  let answeredCount = 0;
  for (const q of questions) {
    const ans = byQuestionId.get(q.id);
    if (isQuizAnswerValidForQuestion(ans, q)) {
      answeredCount += 1;
    } else {
      missingQuestionIds.push(q.id);
    }
  }
  return {
    totalQuestions: questions.length,
    answeredCount,
    missingQuestionIds,
    isComplete: questions.length > 0 && missingQuestionIds.length === 0
  };
}

/**
 * Derives the student's quiz lifecycle state solely from persisted server fields
 * and local pending/review patches — no redundant persisted status field required.
 *
 * Lifecycle states:
 * - 'not_started'      : Not started
 * - 'in_progress'      : In progress
 * - 'ready_to_submit'  : All questions answered, ready to submit
 * - 'submitting_local' : Submitted locally, awaiting synchronization
 * - 'submitted'        : Submitted successfully (server-confirmed)
 */
function mergeQuizAnswers(server, pendingPatches) {
  const mergedByQuestionId = new Map();
  for (const ans of server?.submitted_data?.quizAnswers || []) {
    if (ans?.questionId) mergedByQuestionId.set(ans.questionId, ans);
  }
  for (const pendingItem of Array.isArray(pendingPatches) ? pendingPatches : []) {
    const qa = pendingItem?.patch?.quizAnswer;
    if (qa?.questionId) mergedByQuestionId.set(qa.questionId, qa);
  }
  return [...mergedByQuestionId.values()];
}

function deriveQuizState({submittedAt, pendingSubmitPatch, completion, server}) {
  if (submittedAt != null) return 'submitted';
  if (pendingSubmitPatch) return 'submitting_local';
  if (completion.isComplete) return 'ready_to_submit';
  if (completion.answeredCount > 0 || server?.started_at != null) return 'in_progress';
  return 'not_started';
}

export function computeQuizLifecycleState({itemOrAnnotations = null, server = null, pendingPatches = [], review = []} = {}) {
  const completion = evaluateQuizCompletion(itemOrAnnotations, mergeQuizAnswers(server, pendingPatches));
  const pendingSubmitPatch = (Array.isArray(pendingPatches) ? pendingPatches : [])
    .find(item => item?.patch?.submitQuiz === true) || null;
  const failedSubmitReview = (Array.isArray(review) ? review : [])
    .find(item => item?.patch?.submitQuiz === true) || null;
  const submittedAt = server?.submitted_at ?? null;
  const state = deriveQuizState({submittedAt, pendingSubmitPatch, completion, server});

  return {
    state,
    ...completion,
    submittedAt,
    pendingSubmitPatch,
    failedSubmitReview
  };
}

/**
 * Computes per-question multiple-choice correctness from authoritative question
 * definitions. Returns ONLY { [questionId]: { isCorrect: boolean } } for
 * multiple-choice questions that have a configured correctOptionId.
 * Never returns correctOptionId, answer keys, or numerical scores.
 * Questions without a configured answer key and written questions remain neutral (omitted).
 */
export function computeQuizCorrectness(itemOrAnnotations, quizAnswers) {
  const questions = publishedQuizQuestions(itemOrAnnotations);
  const byQuestionId = indexQuizAnswers(quizAnswers);
  const result = {};
  for (const q of questions) {
    if (q.question?.format !== 'multiple_choice') continue;
    const correctOptionId = q.question.correctOptionId ?? null;
    if (!correctOptionId) continue;
    const ans = byQuestionId.get(q.id);
    if (!ans || ans.format !== 'multiple_choice' || !ans.selectedOptionId) continue;
    result[q.id] = {isCorrect: ans.selectedOptionId === correctOptionId};
  }
  return result;
}
