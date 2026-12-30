// Shared, JSON-native instructional content contracts. No browser or Worker I/O.
// Single canonical assessment policy validator for submission and quiz assignments.
import {keys, object, oneOf, integer, bool, nullable, own, fail, canonicalJson} from './contracts.js';
import {QUIZ_ANSWER_VISIBILITY, QUIZ_KINDS, listQuizQuestions} from './quiz.js';
import {resolveVideoPlacement} from './studio-records.js';

export const isInstructionalContent = kind => kind === 'lesson' || kind === 'assignment';

export const EXPECTED_RESPONSE_FORMAT_OPTIONS = Object.freeze([
  Object.freeze(['video', 'Video response only']),
  Object.freeze(['written', 'Written response only']),
  Object.freeze(['both', 'Video and written response']),
  Object.freeze(['choice', "Video or written response — student's choice"])
]);

export const VALID_RESPONSE_MODES = Object.freeze(
  EXPECTED_RESPONSE_FORMAT_OPTIONS.map(([mode]) => mode)
);

export function validateResponseModeOverride(value) {
  return value === null ? null : oneOf(value, VALID_RESPONSE_MODES, 'response mode override');
}

const RESPONSE_FORMAT_LABELS = new Map(EXPECTED_RESPONSE_FORMAT_OPTIONS);
export const expectedResponseFormatLabel = mode => RESPONSE_FORMAT_LABELS.get(mode) ?? null;

function appendLimitRestrictions(restrictions, {timeLimitSeconds, maxAttempts}) {
  if (timeLimitSeconds !== null && timeLimitSeconds !== undefined &&
      Number.isFinite(Number(timeLimitSeconds)) && Number(timeLimitSeconds) > 0) {
    restrictions.push(`Time limit: ${Number(timeLimitSeconds)} seconds`);
  }
  if (maxAttempts !== null && maxAttempts !== undefined &&
      Number.isFinite(Number(maxAttempts)) && Number(maxAttempts) > 0) {
    const count = Number(maxAttempts);
    restrictions.push(count === 1 ? '1 attempt only' : `${count} attempts max`);
  }
}

export function summarizeAssignmentNotice(assessmentOrEntry) {
  const assessment = assessmentOrEntry?.type === 'submission' || assessmentOrEntry?.type === 'quiz'
    ? assessmentOrEntry
    : assessmentOrEntry?.assessment ?? null;
  if (!assessment) {
    return {responseFormatLabel: null, restrictions: [], hasRestrictions: false, noticeItems: [], summaryText: ''};
  }
  if (assessment.type === 'quiz') {
    const restrictions = [];
    appendLimitRestrictions(restrictions, {
      timeLimitSeconds: assessment.time_limit_seconds,
      maxAttempts: assessment.max_attempts
    });
    const modeLabel = assessment.quiz_kind === 'non_video' ? 'Quiz' : 'Video quiz';
    const noticeItems = [modeLabel, ...restrictions];
    return {
      responseFormatLabel: modeLabel,
      restrictions,
      hasRestrictions: restrictions.length > 0,
      noticeItems,
      summaryText: noticeItems.join(' · ')
    };
  }
  if (assessment.type !== 'submission') {
    return {responseFormatLabel: null, restrictions: [], hasRestrictions: false, noticeItems: [], summaryText: ''};
  }
  const responseFormatLabel = expectedResponseFormatLabel(assessment.response_mode);
  const restrictions = [];
  if (assessment.timed_recording) {
    appendLimitRestrictions(restrictions, {timeLimitSeconds: assessment.time_limit_seconds, maxAttempts: null});
  }
  if (assessment.continuous_recording) {
    restrictions.push('Continuous recording (no pause)');
  }
  appendLimitRestrictions(restrictions, {timeLimitSeconds: null, maxAttempts: assessment.max_attempts});
  const noticeItems = [
    ...(responseFormatLabel ? [`Expected response: ${responseFormatLabel}`] : []),
    ...restrictions
  ];
  return {
    responseFormatLabel,
    restrictions,
    hasRestrictions: restrictions.length > 0,
    noticeItems,
    summaryText: noticeItems.join(' · ')
  };
}

export function defaultAssessment(type = 'submission', {quizKind = 'video', libraryMode = false} = {}) {
  if (type === 'quiz') {
    oneOf(quizKind, QUIZ_KINDS, 'quiz kind');
    if (libraryMode) return {type: 'quiz', quiz_kind: quizKind};
    return {
      type: 'quiz',
      quiz_kind: quizKind,
      max_attempts: 1,
      time_limit_seconds: null,
      show_correct_answers: 'after_publish'
    };
  }
  return {
    type: 'submission',
    response_mode: 'choice',
    continuous_recording: false,
    timed_recording: false,
    time_limit_seconds: null,
    max_attempts: null
  };
}

export function validateAssessment(value, {libraryMode = false} = {}) {
  object(value, 'assessment');
  oneOf(value.type, ['submission', 'quiz'], 'assessment type');
  if (value.type === 'quiz') {
    if (libraryMode) {
      keys(value, ['type', 'quiz_kind'], [], 'library quiz assessment');
      oneOf(value.quiz_kind, QUIZ_KINDS, 'quiz kind');
      canonicalJson(value);
      return value;
    }
    keys(
      value,
      ['type', 'quiz_kind'],
      ['max_attempts', 'time_limit_seconds', 'show_correct_answers'],
      'quiz assessment'
    );
    oneOf(value.quiz_kind, QUIZ_KINDS, 'quiz kind');
    if (own(value, 'max_attempts')) nullable(value.max_attempts, v => integer(v, 'max attempts', 1));
    if (own(value, 'time_limit_seconds')) nullable(value.time_limit_seconds, v => integer(v, 'time limit', 1));
    if (own(value, 'show_correct_answers')) oneOf(value.show_correct_answers, QUIZ_ANSWER_VISIBILITY, 'show_correct_answers');
    canonicalJson(value);
    return value;
  }
  keys(
    value,
    ['type', 'response_mode', 'continuous_recording', 'timed_recording', 'time_limit_seconds', 'max_attempts'],
    [],
    'submission assessment'
  );
  oneOf(value.response_mode, VALID_RESPONSE_MODES, 'response mode');
  bool(value.continuous_recording, 'continuous_recording');
  bool(value.timed_recording, 'timed_recording');
  nullable(value.time_limit_seconds, v => integer(v, 'time limit', 1));
  nullable(value.max_attempts, v => integer(v, 'max attempts', 1));
  if (value.timed_recording !== (value.time_limit_seconds !== null)) {
    fail('Timed recording requires a positive time limit; untimed recording has no limit.');
  }
  canonicalJson(value);
  return value;
}

export function validateInstructionalContent(item, {libraryMode = false} = {}) {
  const isAssignment = item?.type === 'assignment' || item?.library_type === 'assignment';
  const quizQuestions = listQuizQuestions(item);
  if (own(item, 'assessment') && item.assessment != null) {
    if (!isAssignment) {
      fail('Only assignments can define an assessment.');
    }
    validateAssessment(item.assessment, {libraryMode});
  }
  if (quizQuestions.length > 0) {
    if (!isAssignment || item.assessment?.type !== 'quiz') {
      fail('Quiz questions are only permitted on quiz assignments.');
    }
  }
  if (item?.assessment?.type === 'quiz') {
    const kind = item.assessment.quiz_kind;
    for (const q of quizQuestions) {
      if (kind === 'video') {
        if (!q.videoInstanceId || !Number.isSafeInteger(q.timestampMs)) {
          fail('Video quiz questions require a videoInstanceId and millisecond timestampMs.');
        }
        const resolved = resolveVideoPlacement(item.comments || [], q.videoInstanceId);
        if (!resolved || resolved.comment.purpose !== 'instruction') {
          fail('Video quiz question references a missing instructional video.');
        }
      } else if (q.videoInstanceId !== null || q.timestampMs !== null) {
        fail('Non-video quiz questions cannot reference a videoInstanceId or timestampMs.');
      }
    }
    // Published video quiz must have at least one attached instructional video resolved from comments.
    if (item.publication_state === 'published' && kind === 'video') {
      const hasVideo = (item.comments || []).some(
        c => c && c.purpose === 'instruction' && c.status === 'published' && Array.isArray(c.content?.videos) && c.content.videos.length > 0
      );
      if (!hasVideo) {
        fail('Published video quizzes require at least one published instructional video.');
      }
    }
  }
  return item;
}

export function publicAssessment(value) {
  validateAssessment(value);
  return {...value};
}
