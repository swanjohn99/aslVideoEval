// Shared, JSON-native instructional content contracts. No browser or Worker I/O.
// Single canonical assessment policy validator (video quizzes use quizQuestion annotations).
import {keys, object, oneOf, integer, bool, nullable, own, fail, canonicalJson} from './contracts.js';
import {hasCanonicalQuizQuestions, isCanonicalQuizAssignment} from './studio-records.js';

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

export function summarizeAssignmentNotice(assessmentOrEntry) {
  if (isCanonicalQuizAssignment(assessmentOrEntry)) {
    return {responseFormatLabel: null, restrictions: [], hasRestrictions: false, noticeItems: [], summaryText: ''};
  }
  const assessment = assessmentOrEntry?.type === 'submission'
    ? assessmentOrEntry
    : assessmentOrEntry?.assessment ?? null;
  if (!assessment || assessment.type !== 'submission') {
    return {responseFormatLabel: null, restrictions: [], hasRestrictions: false, noticeItems: [], summaryText: ''};
  }
  const responseFormatLabel = expectedResponseFormatLabel(assessment.response_mode);
  const restrictions = [];
  if (assessment.timed_recording && Number.isFinite(Number(assessment.time_limit_seconds)) && Number(assessment.time_limit_seconds) > 0) {
    restrictions.push(`Time limit: ${Number(assessment.time_limit_seconds)} seconds`);
  }
  if (assessment.continuous_recording) {
    restrictions.push('Continuous recording (no pause)');
  }
  if (assessment.max_attempts !== null && assessment.max_attempts !== undefined && Number.isFinite(Number(assessment.max_attempts)) && Number(assessment.max_attempts) > 0) {
    const count = Number(assessment.max_attempts);
    restrictions.push(count === 1 ? '1 attempt only' : `${count} attempts max`);
  }
  const noticeItems = [
    ...(responseFormatLabel ? [`Expected submission: ${responseFormatLabel.replace('response', 'submission')}`] : []),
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

export function defaultAssessment(type = 'submission') {
  oneOf(type, ['submission'], 'assessment type');
  return {
    type: 'submission',
    response_mode: 'choice',
    continuous_recording: false,
    timed_recording: false,
    time_limit_seconds: null,
    max_attempts: null
  };
}

export function validateAssessment(value) {
  object(value, 'assessment');
  oneOf(value.type, ['submission'], 'assessment type');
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

export function validateInstructionalContent(item) {
  if (own(item, 'assessment')) {
    if (item.type !== 'assignment') {
      fail('Only assignments can define an assessment.');
    }
    validateAssessment(item.assessment);
  }
  if (
    item?.type === 'assignment' &&
    item.publication_state === 'published' &&
    isCanonicalQuizAssignment(item) &&
    !hasCanonicalQuizQuestions(item, {publishedOnly: true})
  ) {
    fail('A published quiz must have at least one published question. Add a question, turn off Quiz mode, or change the assignment to Draft.');
  }
  return item;
}

export function publicAssessment(value) {
  validateAssessment(value);
  return {...value};
}
