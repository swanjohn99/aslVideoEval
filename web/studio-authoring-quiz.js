// Video quiz authoring — DEFERRED integration point.
// Preserves approved authoring quiz UI controls in a disabled state and prevents
// writing incompatible quiz data until Phase 2 quiz integration.

export const QUIZ_DEFERRED_REASON =
  'Video quizzes are temporarily unavailable while Studio is updated.';

export function mountAuthoringQuiz({root, stage, entry, report} = {}) {
  const modeToggle = root?.querySelector?.('[data-authoring-quiz-toggle]') ||
    stage?.querySelector?.('[data-authoring-quiz-toggle]');
  if (modeToggle) {
    modeToggle.disabled = true;
    modeToggle.checked = false;
    modeToggle.title = QUIZ_DEFERRED_REASON;
  }
  const addQuestionBtn = root?.querySelector?.('[data-add-quiz-question]') ||
    stage?.querySelector?.('[data-add-quiz-question]');
  if (addQuestionBtn) {
    addQuestionBtn.disabled = true;
    addQuestionBtn.hidden = !entry?.is_assignment;
    addQuestionBtn.title = QUIZ_DEFERRED_REASON;
  }
  const checkpointDialog = stage?.querySelector?.('[data-checkpoint-editor]') || {open: false};
  return {
    checkpointDialog,
    isQuizMode: () => false,
    isSaving: () => false,
    isDirty: () => false,
    refresh: () => {},
    syncVisibility: () => {},
    openAddQuickQuestion: () => {
      report?.(QUIZ_DEFERRED_REASON);
    }
  };
}
