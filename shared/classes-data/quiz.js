// Canonical Quiz domain model, single question lookup, checkpoint gating,
// student answer storage contract, and single scoring implementation.
// Pure, JSON-native, zero DOM or Worker I/O.
import {
  array,
  bool,
  canonicalJson,
  fail,
  id,
  integer,
  keys,
  nullable,
  object,
  oneOf,
  own,
  string
} from './contracts.js';

export const QUIZ_KINDS = Object.freeze(['video', 'non_video']);
export const QUIZ_QUESTION_FORMATS = Object.freeze(['multiple_choice', 'written']);
export const QUIZ_ANSWER_VISIBILITY = Object.freeze(['never', 'after_publish']);
export const MAX_QUIZ_OPTIONS = 20;
export const MIN_MCQ_OPTIONS = 2;

export function validateQuizOption(option) {
  object(option, 'quiz option');
  keys(option, ['id', 'text'], [], 'quiz option');
  id(option.id, 'quiz option id');
  string(option.text, 'quiz option text');
  const text = option.text.trim();
  if (!text || text.length > 500) fail('Quiz option text must be between 1 and 500 characters.');
  return {id: option.id, text};
}

export function validateQuizQuestionPayload(question) {
  object(question, 'quiz question payload');
  keys(
    question,
    ['format'],
    ['options', 'correctOptionId', 'points', 'mandatory', 'order'],
    'quiz question payload'
  );
  oneOf(question.format, QUIZ_QUESTION_FORMATS, 'quiz question format');
  const points = own(question, 'points') && question.points !== null
    ? integer(question.points, 'quiz question points', 1)
    : 1;
  const mandatory = own(question, 'mandatory')
    ? bool(question.mandatory, 'quiz question mandatory')
    : true;
  const order = own(question, 'order') && question.order !== null
    ? integer(question.order, 'quiz question order', 0)
    : 0;

  if (question.format === 'multiple_choice') {
    if (!Array.isArray(question.options) || question.options.length < MIN_MCQ_OPTIONS) {
      fail('Multiple-choice questions require at least 2 options.');
    }
    const seenOptionIds = new Set();
    const options = [];
    array(question.options, opt => {
      const validated = validateQuizOption(opt);
      if (seenOptionIds.has(validated.id)) fail('Duplicate quiz option ID.');
      seenOptionIds.add(validated.id);
      options.push(validated);
    }, 'quiz options', MAX_QUIZ_OPTIONS);

    const correctOptionId = own(question, 'correctOptionId')
      ? nullable(question.correctOptionId, value => id(value, 'correctOptionId'))
      : null;
    if (correctOptionId !== null && !seenOptionIds.has(correctOptionId)) {
      fail('correctOptionId must reference one of the question options.');
    }
    const out = {
      format: 'multiple_choice',
      options,
      correctOptionId,
      points,
      mandatory,
      order
    };
    canonicalJson(out);
    return out;
  }

  if (own(question, 'options') && question.options !== null && question.options.length > 0) {
    fail('Written quiz questions cannot define multiple-choice options.');
  }
  if (own(question, 'correctOptionId') && question.correctOptionId !== null) {
    fail('Written quiz questions cannot define correctOptionId.');
  }
  const out = {
    format: 'written',
    points,
    mandatory,
    order
  };
  canonicalJson(out);
  return out;
}

// Strict allowlist student projection: NEVER exposes correctOptionId.
export function projectQuizQuestionForStudent(question) {
  if (!question || typeof question !== 'object') return null;
  const out = {
    format: question.format,
    points: Number.isSafeInteger(question.points) && question.points >= 1 ? question.points : 1,
    mandatory: question.mandatory !== false,
    order: Number.isSafeInteger(question.order) && question.order >= 0 ? question.order : 0
  };
  if (question.format === 'multiple_choice') {
    out.options = Array.isArray(question.options)
      ? question.options.map(opt => ({id: opt.id, text: opt.text}))
      : [];
  }
  return out;
}

export function isQuizAssignment(item) {
  return Boolean(item && item.assessment?.type === 'quiz');
}

export function quizKindOf(item) {
  if (!isQuizAssignment(item)) return null;
  return item.assessment.quiz_kind === 'non_video' ? 'non_video' : 'video';
}

export function isVideoQuizAssignment(item) {
  return quizKindOf(item) === 'video';
}

export function isNonVideoQuizAssignment(item) {
  return quizKindOf(item) === 'non_video';
}

// Single authoritative question lookup mechanism.
// Reads ONLY canonical quizQuestion Annotations from item.annotations.
export function listQuizQuestions(item, {publishedOnly = false, videoInstanceId = undefined} = {}) {
  const annotations = Array.isArray(item?.annotations) ? item.annotations : [];
  const filtered = annotations.filter(ann => {
    if (!ann || ann.purpose !== 'quizQuestion' || !ann.question) return false;
    if (publishedOnly && ann.status !== 'published') return false;
    if (videoInstanceId !== undefined && (ann.videoInstanceId ?? null) !== videoInstanceId) return false;
    return true;
  });
  return filtered.sort((a, b) => {
    const aHasTime = Number.isSafeInteger(a.timestampMs);
    const bHasTime = Number.isSafeInteger(b.timestampMs);
    if (aHasTime && bHasTime && a.timestampMs !== b.timestampMs) {
      return a.timestampMs - b.timestampMs;
    }
    const aOrder = Number.isSafeInteger(a.question?.order) ? a.question.order : 0;
    const bOrder = Number.isSafeInteger(b.question?.order) ? b.question.order : 0;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return String(a.id).localeCompare(String(b.id));
  });
}

export function findQuizQuestionById(item, questionId, options = {}) {
  if (typeof questionId !== 'string' || !questionId) return null;
  return listQuizQuestions(item, options).find(q => q.id === questionId) || null;
}

// Resolve the primary video placement for a video quiz from canonical instruction Comments.
export function resolveQuizVideoPlacement(item, preferredVideoInstanceId = null) {
  const comments = Array.isArray(item?.comments) ? item.comments : [];
  const placements = [];
  for (const comment of comments) {
    if (!comment || comment.purpose !== 'instruction') continue;
    for (const placement of Array.isArray(comment.content?.videos) ? comment.content.videos : []) {
      if (placement?.instanceId && placement?.assetId) {
        placements.push({comment, placement});
      }
    }
  }
  if (preferredVideoInstanceId) {
    const match = placements.find(entry => entry.placement.instanceId === preferredVideoInstanceId);
    if (match) return match;
  }
  const questions = listQuizQuestions(item);
  const firstQuestionVideoId = questions.find(q => q.videoInstanceId)?.videoInstanceId || null;
  if (firstQuestionVideoId) {
    const match = placements.find(entry => entry.placement.instanceId === firstQuestionVideoId);
    if (match) return match;
  }
  return placements[0] || null;
}

// Checkpoint gating: returns the earliest unanswered mandatory video question.
export function nextUnansweredCheckpoint(questions, answeredQuestionIds) {
  const answered = answeredQuestionIds instanceof Set
    ? answeredQuestionIds
    : new Set(Array.isArray(answeredQuestionIds) ? answeredQuestionIds : []);
  for (const question of Array.isArray(questions) ? questions : []) {
    if (!question || question.purpose !== 'quizQuestion') continue;
    if (question.question?.mandatory === false) continue;
    if (!answered.has(question.id)) return question;
  }
  return null;
}

export function clampQuizSeekMs(requestedMs, nextCheckpoint, durationMs) {
  const end = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const requested = Number.isFinite(requestedMs) ? Math.max(0, requestedMs) : 0;
  if (!nextCheckpoint || !Number.isSafeInteger(nextCheckpoint.timestampMs)) {
    return end > 0 ? Math.min(requested, end) : requested;
  }
  const gate = end > 0 ? Math.min(end, nextCheckpoint.timestampMs) : nextCheckpoint.timestampMs;
  return Math.min(requested, Math.max(0, gate));
}

export function validateQuizAnswer(answer, questionAnnotation = null) {
  object(answer, 'quiz answer');
  keys(
    answer,
    ['questionId', 'format', 'answeredAt', 'locked'],
    ['selectedOptionId', 'textAnswer'],
    'quiz answer'
  );
  id(answer.questionId, 'quiz answer questionId');
  oneOf(answer.format, QUIZ_QUESTION_FORMATS, 'quiz answer format');
  const answeredAt = integer(answer.answeredAt, 'quiz answer answeredAt', 0);
  const locked = bool(answer.locked, 'quiz answer locked');
  if (!locked) fail('Submitted quiz answers must be locked.');

  if (questionAnnotation) {
    if (questionAnnotation.id !== answer.questionId) fail('Quiz answer questionId mismatch.');
    if (questionAnnotation.question?.format !== answer.format) {
      fail('Quiz answer format does not match question format.');
    }
  }

  if (answer.format === 'multiple_choice') {
    const selectedOptionId = id(answer.selectedOptionId, 'selectedOptionId');
    if (questionAnnotation) {
      const validOption = (questionAnnotation.question?.options || []).some(opt => opt.id === selectedOptionId);
      if (!validOption) fail('Selected option does not exist on this question.');
    }
    return {
      questionId: answer.questionId,
      format: 'multiple_choice',
      selectedOptionId,
      textAnswer: null,
      answeredAt,
      locked: true
    };
  }

  string(answer.textAnswer, 'textAnswer');
  const trimmed = answer.textAnswer.trim();
  if (!trimmed || trimmed.length > 4000) {
    fail('Written quiz answer must be between 1 and 4000 characters.');
  }
  return {
    questionId: answer.questionId,
    format: 'written',
    selectedOptionId: null,
    textAnswer: trimmed,
    answeredAt,
    locked: true
  };
}

export function validateQuizSubmissionState(quizState) {
  if (quizState === null || quizState === undefined) return null;
  object(quizState, 'quiz submission state');
  keys(
    quizState,
    ['attemptId', 'attemptNumber', 'startedAt', 'answers'],
    ['expiresAt', 'completedAt', 'score'],
    'quiz submission state'
  );
  id(quizState.attemptId, 'quiz attemptId');
  const attemptNumber = integer(quizState.attemptNumber, 'quiz attemptNumber', 1);
  const startedAt = integer(quizState.startedAt, 'quiz startedAt', 0);
  const expiresAt = own(quizState, 'expiresAt')
    ? nullable(quizState.expiresAt, v => integer(v, 'quiz expiresAt', startedAt))
    : null;
  const completedAt = own(quizState, 'completedAt')
    ? nullable(quizState.completedAt, v => integer(v, 'quiz completedAt', startedAt))
    : null;
  const seen = new Set();
  const answers = [];
  array(quizState.answers, raw => {
    const validated = validateQuizAnswer(raw);
    if (seen.has(validated.questionId)) fail('Duplicate answer for questionId.');
    seen.add(validated.questionId);
    answers.push(validated);
  }, 'quiz answers', 500);
  return {
    attemptId: quizState.attemptId,
    attemptNumber,
    startedAt,
    expiresAt,
    completedAt,
    answers,
    ...(own(quizState, 'score') && quizState.score !== undefined ? {score: quizState.score} : {})
  };
}

// Single authoritative scoring implementation.
// Uses stable option IDs (never array indices) and supports teacher overrides for written answers.
export function scoreQuizAttempt(questions, answers, {teacherGrades = null} = {}) {
  const questionList = Array.isArray(questions) ? questions : [];
  const answerMap = new Map(
    (Array.isArray(answers) ? answers : [])
      .filter(a => a && typeof a.questionId === 'string')
      .map(a => [a.questionId, a])
  );
  const grades = teacherGrades && typeof teacherGrades === 'object' ? teacherGrades : {};

  let answeredCount = 0;
  let autoGradedCount = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let pendingReviewCount = 0;
  let earnedPoints = 0;
  let possiblePoints = 0;
  let autoPossiblePoints = 0;
  const byQuestion = {};

  for (const ann of questionList) {
    if (!ann || ann.purpose !== 'quizQuestion' || !ann.question) continue;
    const q = ann.question;
    const points = Number.isSafeInteger(q.points) && q.points >= 1 ? q.points : 1;
    possiblePoints += points;
    const answer = answerMap.get(ann.id) || null;
    if (!answer) {
      byQuestion[ann.id] = {status: 'unanswered', earnedPoints: 0, possiblePoints: points};
      continue;
    }
    answeredCount++;
    if (q.format === 'multiple_choice' && q.correctOptionId) {
      autoGradedCount++;
      autoPossiblePoints += points;
      const isCorrect = answer.selectedOptionId === q.correctOptionId;
      if (isCorrect) {
        correctCount++;
        earnedPoints += points;
        byQuestion[ann.id] = {status: 'correct', earnedPoints: points, possiblePoints: points};
      } else {
        wrongCount++;
        byQuestion[ann.id] = {status: 'wrong', earnedPoints: 0, possiblePoints: points};
      }
      continue;
    }
    const override = grades[ann.id];
    if (override && Number.isFinite(Number(override.earnedPoints)) && Number(override.earnedPoints) >= 0) {
      const awarded = Math.min(points, Math.max(0, Number(override.earnedPoints)));
      earnedPoints += awarded;
      byQuestion[ann.id] = {
        status: awarded >= points ? 'correct' : awarded > 0 ? 'partial' : 'wrong',
        earnedPoints: awarded,
        possiblePoints: points
      };
    } else {
      pendingReviewCount++;
      byQuestion[ann.id] = {status: 'pending_review', earnedPoints: 0, possiblePoints: points};
    }
  }

  return {
    totalQuestions: questionList.length,
    answeredCount,
    autoGradedCount,
    correctCount,
    wrongCount,
    pendingReviewCount,
    earnedPoints,
    possiblePoints,
    autoPossiblePoints,
    percent: possiblePoints > 0 && pendingReviewCount === 0
      ? Math.round((earnedPoints / possiblePoints) * 100)
      : null,
    byQuestion
  };
}

// Sanitize student-visible quiz state: prevent unauthorized disclosure of grading
// and correct answers until teacher publishes results and visibility permits it.
export function projectQuizStateForStudent(quizState, {resultsPublished = false, showCorrectAnswers = 'after_publish'} = {}) {
  if (!quizState || typeof quizState !== 'object') return null;
  const allowGrading = Boolean(resultsPublished) && showCorrectAnswers !== 'never';
  return {
    attemptId: quizState.attemptId,
    attemptNumber: quizState.attemptNumber,
    startedAt: quizState.startedAt,
    expiresAt: quizState.expiresAt ?? null,
    completedAt: quizState.completedAt ?? null,
    answers: Array.isArray(quizState.answers) ? structuredClone(quizState.answers) : [],
    score: allowGrading ? structuredClone(quizState.score ?? null) : null
  };
}

// Build a clean mode-switch patch with zero automatic conversion between incompatible modes.
export function buildQuizModeSwitchPatch(item, {targetType, quizKind = 'video', libraryMode = false} = {}) {
  if (!item || (item.type !== 'assignment' && item.library_type !== 'assignment')) {
    fail('Quiz mode is only available for assignments.');
  }
  const comments = Array.isArray(item.comments) ? structuredClone(item.comments) : [];
  const annotations = Array.isArray(item.annotations) ? structuredClone(item.annotations) : [];
  if (targetType === 'quiz') {
    oneOf(quizKind, QUIZ_KINDS, 'quiz kind');
    const nextAnnotations = annotations.filter(a => a && a.purpose !== 'quizQuestion' && a.purpose !== 'timedInstruction');
    const assessment = libraryMode
      ? {type: 'quiz', quiz_kind: quizKind}
      : {
          type: 'quiz',
          quiz_kind: quizKind,
          max_attempts: 1,
          time_limit_seconds: null,
          show_correct_answers: 'after_publish'
        };
    return {
      assessment,
      comments,
      annotations: nextAnnotations
    };
  }
  // Switching back to submission mode clears quizQuestion annotations; no automatic conversion.
  const nextAnnotations = annotations.filter(a => a && a.purpose !== 'quizQuestion');
  const assessment = libraryMode
    ? null
    : {
        type: 'submission',
        response_mode: 'choice',
        continuous_recording: false,
        timed_recording: false,
        time_limit_seconds: null,
        max_attempts: null
      };
  return {
    assessment,
    comments,
    annotations: nextAnnotations
  };
}
