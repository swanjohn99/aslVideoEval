// Studio assignment authoring Quiz mode toggle.
import {evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';
import {hasCanonicalQuizQuestions} from '../shared/classes-data/studio-records.js';

function createEl(doc, tag, className = '', text = '') {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function mountAuthoringQuiz({
  root = null,
  stage = null,
  entry = null,
  readOnly = false,
  isLocked = null,
  getItem = null,
  updateInstruction = null,
  releaseUnusedPins = null,
  discussion = null,
  report = () => {},
  signal = null
} = {}) {
  const doc = root?.ownerDocument || stage?.ownerDocument || globalThis.document;
  const isAssignment = Boolean(entry?.is_assignment);
  const editableAssignment = Boolean(isAssignment && !readOnly && doc);
  const checkpointDialog = stage?.querySelector?.('[data-checkpoint-editor]') || {open: false};

  const currentItem = () => (typeof getItem === 'function' ? getItem() : null) || entry || {};

  let quizMode = Boolean(
    isAssignment && (
      currentItem().quiz_mode === true ||
      (Array.isArray(currentItem().annotations) ? currentItem().annotations : [])
        .some(a => a && a.purpose === 'quizQuestion')
    )
  );
  let saving = false;
  let bar = null;
  let modeToggle = null;

  const hasActiveInstructionVideo = () => Boolean(
    typeof discussion?.hasInstructionVideo === 'function'
      ? discussion.hasInstructionVideo()
      : false
  );

  const currentQuizPolicy = () => {
    const videoVisible = hasActiveInstructionVideo();
    return evaluateStudioPolicy({
      role: 'teacher',
      mode: readOnly ? 'readonly' : 'authoring',
      itemType: isAssignment ? 'assignment' : 'lesson',
      isOwnerEditable: !readOnly,
      hasActivityLock: Boolean(isLocked?.()),
      readOnly: Boolean(readOnly),
      selectedRecord: videoVisible ? {purpose: 'instruction'} : null,
      selectedVideoInstanceId: videoVisible ? 'active' : null,
      isQuizMode: quizMode
    });
  };

  const syncVisibility = () => {
    if (!bar || !modeToggle) return;
    const policy = currentQuizPolicy();
    const dec = policy.actions.quizMode;
    bar.hidden = !dec.visible;
    if (!saving) modeToggle.checked = quizMode;
    modeToggle.disabled = saving || !dec.enabled;
    modeToggle.title = dec.reason;
  };

  if (editableAssignment) {
    const headerHost = root?.querySelector?.('[data-authoring-stage-meta]') ||
      root?.querySelector?.('.authoring-header') ||
      stage;
    if (headerHost) {
      bar = createEl(doc, 'div', 'studio-quiz-mode-bar');
      bar.dataset.quizModeBar = '1';
      bar.hidden = true;

      const toggleLabel = createEl(doc, 'label', 'studio-quiz-mode-toggle');
      modeToggle = createEl(doc, 'input');
      modeToggle.type = 'checkbox';
      modeToggle.dataset.quizModeToggle = '1';
      modeToggle.dataset.authoringQuizToggle = '1';
      modeToggle.setAttribute('data-testid', 'quiz-mode-toggle');
      toggleLabel.append(modeToggle, createEl(doc, 'span', '', 'Quiz mode'));
      bar.append(toggleLabel);
      headerHost.append(bar);

      const applyQuizModeChange = async ({nextMode, removePurpose, errorMessage, successMessage}) => {
        if (typeof updateInstruction === 'function') {
          saving = true;
          syncVisibility();
          try {
            discussion?.evaluationPanel?.close?.(true);
            const latest = currentItem();
            const nextAnnotations = (Array.isArray(latest.annotations) ? latest.annotations : [])
              .filter(a => !a || a.purpose !== removePurpose);
            await updateInstruction({
              comments: Array.isArray(latest.comments) ? latest.comments : [],
              annotations: nextAnnotations,
              quiz_mode: nextMode
            });
            releaseUnusedPins?.();
          } catch (error) {
            quizMode = !nextMode;
            modeToggle.checked = !nextMode;
            report?.(error?.message || errorMessage);
            saving = false;
            syncVisibility();
            discussion?.syncQuizMode?.();
            return;
          } finally {
            saving = false;
          }
        }
        quizMode = nextMode;
        syncVisibility();
        discussion?.syncQuizMode?.();
        report?.(successMessage);
      };

      modeToggle.addEventListener('change', async () => {
        if (saving || !currentQuizPolicy().can('quizMode')) {
          modeToggle.checked = quizMode;
          return;
        }
        const item = currentItem();
        const currentAnnotations = Array.isArray(item.annotations) ? item.annotations : [];
        if (modeToggle.checked) {
          const timedCount = currentAnnotations.filter(a => a && a.purpose === 'timedInstruction').length;
          const warning = timedCount > 0
            ? `Enabling Quiz mode will delete ${timedCount} existing timestamp${timedCount === 1 ? '' : 's'}. Continue?`
            : 'Enabling Quiz mode will delete any existing timestamps. Continue?';
          if (typeof confirm === 'function' && !confirm(warning)) {
            modeToggle.checked = false;
            return;
          }
          const requiresPublishedQuestion = item.publication_state === 'published' &&
            !hasCanonicalQuizQuestions(item, {publishedOnly: true});
          if (requiresPublishedQuestion) {
            discussion?.evaluationPanel?.close?.(true);
            quizMode = true;
            syncVisibility();
            discussion?.syncQuizMode?.();
            report?.('Quiz mode enabled. Add and publish a question, turn off Quiz mode, or change the assignment to Draft to save.');
            return;
          }
          await applyQuizModeChange({
            nextMode: true,
            removePurpose: 'timedInstruction',
            errorMessage: 'Could not enable Quiz mode.',
            successMessage: 'Quiz mode enabled.'
          });
        } else {
          const quizCount = currentAnnotations.filter(a => a && a.purpose === 'quizQuestion').length;
          if (quizCount > 0) {
            const warning = `Disabling Quiz mode will delete ${quizCount} existing quiz question${quizCount === 1 ? '' : 's'}. Continue?`;
            if (typeof confirm === 'function' && !confirm(warning)) {
              modeToggle.checked = true;
              return;
            }
          }
          if (item.quiz_mode !== true && quizCount === 0) {
            discussion?.evaluationPanel?.close?.(true);
            quizMode = false;
            syncVisibility();
            discussion?.syncQuizMode?.();
            report?.('Quiz mode disabled.');
            return;
          }
          await applyQuizModeChange({
            nextMode: false,
            removePurpose: 'quizQuestion',
            errorMessage: 'Could not disable Quiz mode.',
            successMessage: 'Quiz mode disabled.'
          });
        }
      }, signal ? {signal} : undefined);

      signal?.addEventListener?.('abort', () => bar?.remove(), {once: true});
      syncVisibility();
    }
  }

  return {
    checkpointDialog,
    isQuizMode: () => quizMode,
    isSaving: () => saving,
    isDirty: () => false,
    refresh: syncVisibility,
    syncVisibility
  };
}
