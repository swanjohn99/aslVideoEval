// Studio quiz checkpoint controls — DEFERRED integration point.
// Preserves exported signatures while preventing retired quiz writes until Phase 2.

export const QUIZ_CONTROLS_DEFERRED_REASON =
  'Video quiz controls are temporarily unavailable while Studio is updated.';

export function listQuizVideoCandidates() {
  return [];
}

export function isQuizAssignment() {
  return false;
}

export function quizSwitchBlocker() {
  return QUIZ_CONTROLS_DEFERRED_REASON;
}

export function resolveQuizVideoSelection() {
  return null;
}

export function buildCheckpointQuestionPayload() {
  const error = new Error(QUIZ_CONTROLS_DEFERRED_REASON);
  error.code = 'QUIZ_DEFERRED';
  throw error;
}

export function buildAssignmentTypeSwitchPatch() {
  const error = new Error(QUIZ_CONTROLS_DEFERRED_REASON);
  error.code = 'QUIZ_DEFERRED';
  throw error;
}

export function bindQuestionCheckpointControls() {
  return {
    toggle: {closest: () => ({hidden: true})},
    setVisible: () => {},
    setValue: () => {},
    readPayload: buildCheckpointQuestionPayload
  };
}

export function bindAssessmentQuizPanel() {
  return {refresh: () => {}, destroy: () => {}};
}
