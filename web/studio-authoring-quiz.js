// Studio assignment authoring Quiz mode toggle.
import {evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';
import {hasCanonicalQuizQuestions} from '../shared/classes-data/studio-records.js';

function createEl(doc, tag, className = '', text = '') {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function createQuizModeBar(doc, headerHost) {
  const bar = createEl(doc, 'div', 'studio-quiz-mode-bar');
  bar.dataset.quizModeBar = '1';
  bar.hidden = true;
  const toggleLabel = createEl(doc, 'label', 'studio-quiz-mode-toggle');
  const modeToggle = createEl(doc, 'input');
  modeToggle.type = 'checkbox';
  modeToggle.dataset.quizModeToggle = '1';
  modeToggle.dataset.authoringQuizToggle = '1';
  modeToggle.setAttribute('data-testid', 'quiz-mode-toggle');
  toggleLabel.append(modeToggle, createEl(doc, 'span', '', 'Quiz mode'));
  bar.append(toggleLabel);
  headerHost.append(bar);
  return {bar, modeToggle};
}

function initialQuizMode(isAssignment, item) {
  if (!isAssignment) return false;
  if (item.quiz_mode === true) return true;
  const annotations = Array.isArray(item.annotations) ? item.annotations : [];
  return annotations.some(a => a && a.purpose === 'quizQuestion');
}

function closeEvalPanel(discussion) {
  if (discussion && discussion.evaluationPanel && discussion.evaluationPanel.close) {
    discussion.evaluationPanel.close(true);
  }
}

async function runQuizModeUpdate({
  nextMode, removePurpose, errorMessage, successMessage,
  state, discussion, currentItem, updateInstruction, releaseUnusedPins, syncVisibility, report, modeToggle
}) {
  if (typeof updateInstruction === 'function') {
    state.saving = true;
    syncVisibility();
    try {
      closeEvalPanel(discussion);
      const latest = currentItem();
      const nextAnnotations = (Array.isArray(latest.annotations) ? latest.annotations : [])
        .filter(a => !a || a.purpose !== removePurpose);
      await updateInstruction({
        comments: Array.isArray(latest.comments) ? latest.comments : [],
        annotations: nextAnnotations,
        quiz_mode: nextMode
      });
      if (releaseUnusedPins) releaseUnusedPins();
    } catch (error) {
      state.quizMode = !nextMode;
      modeToggle.checked = !nextMode;
      if (report) report((error && error.message) || errorMessage);
      state.saving = false;
      syncVisibility();
      if (discussion && discussion.syncQuizMode) discussion.syncQuizMode();
      return;
    } finally {
      state.saving = false;
    }
  }
  state.quizMode = nextMode;
  syncVisibility();
  if (discussion && discussion.syncQuizMode) discussion.syncQuizMode();
  if (report) report(successMessage);
}

async function handleEnableQuizModeToggle(ctx, item, currentAnnotations) {
  const timedCount = currentAnnotations.filter(a => a && a.purpose === 'timedInstruction').length;
  const warning = timedCount > 0
    ? `Enabling Quiz mode will delete ${timedCount} existing timestamp${timedCount === 1 ? '' : 's'}. Continue?`
    : 'Enabling Quiz mode will delete any existing timestamps. Continue?';
  if (typeof confirm === 'function' && !confirm(warning)) {
    ctx.modeToggle.checked = false;
    return;
  }
  const requiresPublishedQuestion = item.publication_state === 'published' &&
    !hasCanonicalQuizQuestions(item, {publishedOnly: true});
  if (requiresPublishedQuestion) {
    closeEvalPanel(ctx.discussion);
    ctx.state.quizMode = true;
    ctx.syncVisibility();
    if (ctx.discussion && ctx.discussion.syncQuizMode) ctx.discussion.syncQuizMode();
    if (ctx.report) ctx.report('Quiz mode enabled. Add and publish a question, turn off Quiz mode, or change the assignment to Draft to save.');
    return;
  }
  await runQuizModeUpdate({
    ...ctx,
    nextMode: true,
    removePurpose: 'timedInstruction',
    errorMessage: 'Could not enable Quiz mode.',
    successMessage: 'Quiz mode enabled.'
  });
}

async function handleDisableQuizModeToggle(ctx, item, currentAnnotations) {
  const quizCount = currentAnnotations.filter(a => a && a.purpose === 'quizQuestion').length;
  if (quizCount > 0) {
    const warning = `Disabling Quiz mode will delete ${quizCount} existing quiz question${quizCount === 1 ? '' : 's'}. Continue?`;
    if (typeof confirm === 'function' && !confirm(warning)) {
      ctx.modeToggle.checked = true;
      return;
    }
  }
  if (item.quiz_mode !== true && quizCount === 0) {
    closeEvalPanel(ctx.discussion);
    ctx.state.quizMode = false;
    ctx.syncVisibility();
    if (ctx.discussion && ctx.discussion.syncQuizMode) ctx.discussion.syncQuizMode();
    if (ctx.report) ctx.report('Quiz mode disabled.');
    return;
  }
  await runQuizModeUpdate({
    ...ctx,
    nextMode: false,
    removePurpose: 'quizQuestion',
    errorMessage: 'Could not disable Quiz mode.',
    successMessage: 'Quiz mode disabled.'
  });
}

function attachQuizModeControls({
  root, stage, state, discussion, currentItem, updateInstruction, releaseUnusedPins, syncVisibility, report, currentQuizPolicy, signal
}) {
  const headerHost = (root && root.querySelector && (root.querySelector('[data-authoring-stage-meta]') || root.querySelector('.authoring-header'))) || stage;
  if (!headerHost) return {bar: null, modeToggle: null};
  const doc = (root && root.ownerDocument) || (stage && stage.ownerDocument) || globalThis.document;
  const {bar, modeToggle} = createQuizModeBar(doc, headerHost);
  const ctx = {state, discussion, currentItem, updateInstruction, releaseUnusedPins, syncVisibility, report, modeToggle};

  modeToggle.addEventListener('change', async () => {
    if (state.saving || !currentQuizPolicy().can('quizMode')) {
      modeToggle.checked = state.quizMode;
      return;
    }
    const item = currentItem();
    const currentAnnotations = Array.isArray(item.annotations) ? item.annotations : [];
    if (modeToggle.checked) await handleEnableQuizModeToggle(ctx, item, currentAnnotations);
    else await handleDisableQuizModeToggle(ctx, item, currentAnnotations);
  }, signal ? {signal} : undefined);

  if (signal && signal.addEventListener) signal.addEventListener('abort', () => bar && bar.remove(), {once: true});
  return {bar, modeToggle};
}

function evaluateQuizAuthoringPolicy({readOnly,isAssignment,isLocked,discussion,quizMode}){
  const hasVideo=Boolean(discussion&&typeof discussion.hasInstructionVideo==='function'&&discussion.hasInstructionVideo());
  return evaluateStudioPolicy({
    role:'teacher',
    mode:readOnly?'readonly':'authoring',
    itemType:isAssignment?'assignment':'lesson',
    isOwnerEditable:!readOnly,
    hasActivityLock:Boolean(isLocked&&isLocked()),
    readOnly:Boolean(readOnly),
    selectedRecord:hasVideo?{purpose:'instruction'}:null,
    selectedVideoInstanceId:hasVideo?'active':null,
    isQuizMode:quizMode
  });
}

function syncQuizBarVisibility({bar, modeToggle, state, policyArgs}) {
  if (!bar || !modeToggle) return;
  const dec = evaluateQuizAuthoringPolicy(policyArgs).actions.quizMode;
  bar.hidden = !dec.visible;
  if (!state.saving) modeToggle.checked = state.quizMode;
  modeToggle.disabled = state.saving || !dec.enabled;
  modeToggle.title = dec.reason;
}

function resolveAuthoringQuizEnv(options) {
  const root = options.root || null;
  const stage = options.stage || null;
  const entry = options.entry || null;
  const readOnly = Boolean(options.readOnly);
  const docOwner = root || stage;
  const doc = (docOwner && docOwner.ownerDocument) || globalThis.document;
  const isAssignment = Boolean(entry && entry.is_assignment);
  const hasStageQuery = Boolean(stage && stage.querySelector);
  const checkpointDialog = (hasStageQuery && stage.querySelector('[data-checkpoint-editor]')) || {open: false};
  return {
    root, stage, entry, readOnly,
    isLocked: options.isLocked || null,
    getItem: options.getItem || null,
    updateInstruction: options.updateInstruction || null,
    releaseUnusedPins: options.releaseUnusedPins || null,
    discussion: options.discussion || null,
    report: options.report || (() => {}),
    signal: options.signal || null,
    isAssignment,
    editableAssignment: Boolean(isAssignment && !readOnly && doc),
    checkpointDialog
  };
}

export function mountAuthoringQuiz(options = {}) {
  const {
    root, stage, entry, readOnly, isLocked, getItem, updateInstruction,
    releaseUnusedPins, discussion, report, signal,
    isAssignment, editableAssignment, checkpointDialog
  } = resolveAuthoringQuizEnv(options);
  const currentItem = () => (typeof getItem === 'function' ? getItem() : null) || entry || {};
  const state = {quizMode: initialQuizMode(isAssignment, currentItem()), saving: false};
  let bar = null;
  let modeToggle = null;

  const currentQuizPolicy = () => evaluateQuizAuthoringPolicy({
    readOnly, isAssignment, isLocked, discussion, quizMode: state.quizMode
  });

  const syncVisibility = () => syncQuizBarVisibility({
    bar, modeToggle, state,
    policyArgs: {readOnly, isAssignment, isLocked, discussion, quizMode: state.quizMode}
  });

  if (editableAssignment) {
    ({bar, modeToggle} = attachQuizModeControls({
      root, stage, state, discussion, currentItem, updateInstruction, releaseUnusedPins, syncVisibility, report, currentQuizPolicy, signal
    }));
    syncVisibility();
  }

  return {
    checkpointDialog,
    isQuizMode: () => state.quizMode,
    isSaving: () => state.saving,
    isDirty: () => false,
    refresh: syncVisibility,
    syncVisibility
  };
}
