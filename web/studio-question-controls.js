import {canonicalJson} from '../shared/classes-data/contracts.js';
import {defaultAssessment, hasLegacyAssessment, validateAssessment} from '../shared/classes-data/instructional-content.js';

const questionError = (code, message) => Object.assign(new Error(message), {code});
const nonEmpty = value => typeof value === 'string' && value.trim() ? value.trim() : null;
const EXCLUDED_STUDY_KINDS = new Set(['reply', 'submission', 'feedback', 'quiz_answer']);
const isAssignmentItem = item => Boolean(item && ((item.library_type || item.type) === 'assignment' || item.is_assignment));
export const isQuizAssignment = item => Boolean(isAssignmentItem(item) && item?.assessment?.type === 'quiz');

export function listQuizVideoCandidates(item) {
  if (!item || typeof item !== 'object') return [];
  const primaryId = nonEmpty(item.asset_id) || nonEmpty(item.video_asset_id);
  const byAsset = new Map();
  for (const row of Array.isArray(item.comments) ? item.comments : []) {
    if (!row || typeof row !== 'object') continue;
    const isStudy = row.is_teacher !== false && row.is_study_material !== false &&
      !row.target_comment_id && !row.replyStudentId && !row.student_id &&
      !EXCLUDED_STUDY_KINDS.has(row.comment_kind);
    if (!isStudy || Number.isFinite(row.timestamp)) continue;
    const assetId = nonEmpty(row.asset_id) || nonEmpty(row.video_asset_id);
    if (!assetId || byAsset.has(assetId)) continue;
    byAsset.set(assetId, {
      asset_id: assetId,
      commentId: nonEmpty(row.id),
      label: nonEmpty(row.body) || 'Instruction video',
      isPrimary: assetId === primaryId
    });
  }
  if (primaryId && !byAsset.has(primaryId)) {
    return [
      {asset_id: primaryId, commentId: '__prompt__', label: 'Primary assignment video', isPrimary: true},
      ...byAsset.values()
    ];
  }
  return [...byAsset.values()];
}

export function resolveQuizVideoSelection(item, {selectedVideoAssetId = null, hasPendingVideo = false} = {}) {
  const candidates = listQuizVideoCandidates(item);
  const explicit = nonEmpty(selectedVideoAssetId);
  if (explicit) {
    if (candidates.some(c => c.asset_id === explicit)) {
      return {status: 'resolved', assetId: explicit, candidates, reason: ''};
    }
    return {status: 'invalid', assetId: null, candidates, reason: 'Selected quiz video is no longer available on this assignment.'};
  }
  if (candidates.length === 1) {
    return {status: 'resolved', assetId: candidates[0].asset_id, candidates, reason: ''};
  }
  if (candidates.length > 1) {
    return {status: 'selection_required', assetId: null, candidates, reason: 'Select which instruction video to use for this quiz.'};
  }
  if (hasPendingVideo) {
    return {status: 'pending', assetId: null, candidates, reason: 'Wait for the pending instruction video upload to finish before switching to Quiz mode.'};
  }
  return {status: 'missing', assetId: null, candidates, reason: 'Add an instruction video before switching to Quiz mode.'};
}
const formatSeconds = seconds => {
  const value = Math.max(0, Number(seconds) || 0);
  const total = Math.floor(value);
  const tenths = Math.floor((value - total) * 10);
  const base = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return tenths > 0 ? `${base}.${tenths}` : base;
};

export function parseQuestionChoices(rawText) {
  return String(rawText || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

export function syncQuestionChoicesSelect(choicesEl, selectEl, preferredValue = null) {
  if (!selectEl) return [];
  const choices = parseQuestionChoices(choicesEl?.value);
  const previous = preferredValue !== null && preferredValue !== undefined
    ? String(preferredValue)
    : String(selectEl.value ?? '');
  selectEl.replaceChildren();
  const doc = selectEl.ownerDocument || globalThis.document;
  if (!doc?.createElement) return choices;
  if (!choices.length) {
    const opt = doc.createElement('option');
    opt.value = '';
    opt.textContent = 'Open-ended (no auto-graded key)';
    selectEl.append(opt);
    selectEl.disabled = true;
    return choices;
  }
  selectEl.disabled = false;
  choices.forEach((choice, idx) => {
    const opt = doc.createElement('option');
    opt.value = String(idx);
    opt.textContent = `${idx + 1}. ${choice}`;
    selectEl.append(opt);
  });
  if ([...(selectEl.options || [])].some(o => o.value === previous)) {
    selectEl.value = previous;
  }
  return choices;
}

function normalizeChoiceList(choices) {
  return Array.isArray(choices)
    ? choices.map(c => String(c || '').trim()).filter(Boolean)
    : parseQuestionChoices(choices);
}

function parseCorrectChoiceIndex(correctChoice, choiceCount) {
  if (choiceCount === 0 || correctChoice === '' || correctChoice === null || correctChoice === undefined) {
    return null;
  }
  const parsed = Number(correctChoice);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed >= choiceCount) {
    throw questionError('INVALID_REQUEST', 'Choose a valid correct answer choice.');
  }
  return parsed;
}

export function buildCheckpointQuestionPayload({
  prompt = '',
  choices = [],
  correctChoice = null,
  hasAttachments = false,
  isReply = false,
  canAuthor = true
} = {}) {
  if (isReply) throw questionError('INVALID_REQUEST', 'Quiz checkpoints cannot be added as replies.');
  if (!canAuthor) throw questionError('READ_ONLY', 'Quiz checkpoints can only be added to unlocked assignment instruction videos.');
  if (hasAttachments) throw questionError('INVALID_REQUEST', 'Remove attachments before creating a quiz checkpoint.');
  const normalizedChoices = normalizeChoiceList(choices);
  const parsedCorrect = parseCorrectChoiceIndex(correctChoice, normalizedChoices.length);
  return {
    prompt: String(prompt || '').trim() || 'Question',
    choices: normalizedChoices,
    ...(parsedCorrect !== null ? {correct_choice: parsedCorrect} : {})
  };
}

function applyToggleVisibility(els, visible) {
  if (els.box) els.box.hidden = !visible;
  if (!visible) {
    if (els.toggle) els.toggle.checked = false;
    if (els.fields) els.fields.hidden = true;
  }
}

function collectCheckpointElements(root) {
  const pick = selector => root?.querySelector?.(selector) || null;
  return {
    box: pick('[data-question-box]'),
    toggle: pick('[data-question-toggle]'),
    fields: pick('[data-question-fields]'),
    choicesEl: pick('[data-question-choices]'),
    selectEl: pick('[data-question-correct]')
  };
}

export function bindQuestionCheckpointControls(root, {onChange = null, signal = null} = {}) {
  const els = collectCheckpointElements(root);
  const syncChoices = (preferredValue = null) => syncQuestionChoicesSelect(els.choicesEl, els.selectEl, preferredValue);
  const opts = signal ? {signal} : undefined;
  const listen = (el, type, fn) => el?.addEventListener?.(type, fn, opts);
  listen(els.toggle, 'change', () => {
    const checked = Boolean(els.toggle.checked);
    if (els.fields) els.fields.hidden = !checked;
    if (checked) syncChoices();
    onChange?.();
  });
  listen(els.choicesEl, 'input', () => { syncChoices(); onChange?.(); });
  listen(els.selectEl, 'change', () => onChange?.());

  return {
    ...els,
    isChecked: () => Boolean(els.toggle?.checked),
    setVisible: visible => applyToggleVisibility(els, visible),
    setDisabled(disabled) {
      const flag = Boolean(disabled);
      if (els.toggle) els.toggle.disabled = flag;
      if (els.choicesEl) els.choicesEl.disabled = flag;
      if (els.selectEl) els.selectEl.disabled = flag || !parseQuestionChoices(els.choicesEl?.value).length;
    },
    setValue({checked = false, choices = [], correctChoice = null} = {}) {
      if (els.toggle) els.toggle.checked = Boolean(checked);
      if (els.choicesEl) els.choicesEl.value = Array.isArray(choices) ? choices.join('\n') : String(choices || '');
      if (els.fields) els.fields.hidden = !checked;
      syncChoices(correctChoice !== null && correctChoice !== undefined ? String(correctChoice) : '');
    },
    reset() {
      applyToggleVisibility(els, false);
      if (els.choicesEl) els.choicesEl.value = '';
      syncChoices('');
    },
    syncChoices,
    readPayload({prompt = '', hasAttachments = false, isReply = false, canAuthor = true} = {}) {
      return buildCheckpointQuestionPayload({
        prompt,
        choices: parseQuestionChoices(els.choicesEl?.value),
        correctChoice: els.selectEl?.value ?? '',
        hasAttachments,
        isReply,
        canAuthor
      });
    }
  };
}

export function normalizeQuizAssessmentQuestion({
  id,
  timestamp_ms = 0,
  type = 'multiple_choice',
  question = '',
  choices = [],
  correct_choice = null
} = {}) {
  const cleanId = String(id || '').trim();
  const cleanQuestion = String(question || '').trim();
  const ts = Math.max(0, Math.round(Number(timestamp_ms) || 0));
  if (type === 'written_response') {
    return {
      id: cleanId,
      timestamp_ms: ts,
      type: 'written_response',
      question: cleanQuestion
    };
  }
  const normalizedChoices = Array.isArray(choices)
    ? choices.map(c => String(c || '').trim()).filter(Boolean)
    : parseQuestionChoices(choices);
  const parsedCorrect = correct_choice === '' || correct_choice === null || correct_choice === undefined
    ? null
    : Number(correct_choice);
  return {
    id: cleanId,
    timestamp_ms: ts,
    type: 'multiple_choice',
    question: cleanQuestion,
    choices: normalizedChoices,
    ...(parsedCorrect !== null ? {correct_choice: parsedCorrect} : {})
  };
}

export function buildQuizAssessmentPatch(item, {written_response_enabled = false, questions = []} = {}) {
  const kind = item?.library_type || item?.type || null;
  if (kind !== 'assignment' && !item?.is_assignment) {
    throw questionError('INVALID_REQUEST', 'Quizzes can only be authored on assignments.');
  }
  const normalizedQuestions = (Array.isArray(questions) ? questions : [])
    .map(normalizeQuizAssessmentQuestion)
    .sort((a, b) => a.timestamp_ms - b.timestamp_ms || a.id.localeCompare(b.id));
  const assessment = {
    type: 'quiz',
    written_response_enabled: Boolean(written_response_enabled),
    questions: normalizedQuestions
  };
  try {
    validateAssessment(assessment, {published: item?.publication_state === 'published'});
  } catch (error) {
    throw questionError('INVALID_REQUEST', error.message);
  }
  if (item?.assessment && canonicalJson(item.assessment) === canonicalJson(assessment)) {
    return {unchanged: true, assessment, patch: null};
  }
  return {unchanged: false, assessment, patch: {assessment}};
}

export function discardTimedInstructionsForQuiz(comments) {
  if (!Array.isArray(comments)) return [];
  const next = [];
  for (const row of comments) {
    if (!row || typeof row !== 'object') continue;
    const isStudy = row.is_teacher !== false && row.is_study_material !== false &&
      !row.target_comment_id && !row.replyStudentId && !row.student_id;
    if (isStudy && (row.comment_kind === 'question' || Number.isFinite(row.timestamp))) continue;
    const copy = structuredClone(row);
    if (isStudy && Object.hasOwn(copy, 'feedback')) delete copy.feedback;
    next.push(copy);
  }
  return next;
}

export function quizSwitchBlocker(item, targetType, {
  locked = false,
  hasPendingVideo = false,
  selectedVideoAssetId = null,
  allowDeferredSelection = false
} = {}) {
  if (!isAssignmentItem(item)) return 'Assignment type can only be changed on assignments.';
  if (locked || item.locked || item.student_started) return 'Assignment type cannot be changed after a student has started.';
  if (hasLegacyAssessment(item)) return 'Legacy assignments cannot switch assignment type here.';
  if (targetType !== 'quiz' && targetType !== 'submission') return 'Unsupported assignment type.';
  if (targetType === 'quiz') {
    const selection = resolveQuizVideoSelection(item, {selectedVideoAssetId, hasPendingVideo});
    if (selection.status === 'pending') return selection.reason;
    if (selection.status === 'invalid') return selection.reason;
    if (selection.status === 'missing' && item.publication_state === 'published') {
      return 'Add an instruction video (or move this assignment to Draft) before switching a published assignment to Quiz mode.';
    }
    if (selection.status === 'selection_required' && !allowDeferredSelection) {
      return selection.reason;
    }
  }
  return '';
}

export function buildAssignmentTypeSwitchPatch(item, targetType, {
  locked = false,
  hasPendingVideo = false,
  selectedVideoAssetId = null
} = {}) {
  const blocker = quizSwitchBlocker(item, targetType, {
    locked,
    hasPendingVideo,
    selectedVideoAssetId,
    allowDeferredSelection: false
  });
  if (blocker) {
    const code = (locked || item?.locked || item?.student_started) ? 'READ_ONLY' : 'INVALID_REQUEST';
    throw questionError(code, blocker);
  }
  if (targetType === 'quiz') {
    const assessment = defaultAssessment('quiz');
    const comments = discardTimedInstructionsForQuiz(item.comments);
    const selection = resolveQuizVideoSelection(item, {selectedVideoAssetId, hasPendingVideo});
    const quizAssetId = selection.status === 'resolved'
      ? selection.assetId
      : (nonEmpty(item.asset_id) || nonEmpty(item.video_asset_id) || null);
    // Never prematurely save destructive comment wipes on published assignments;
    // stage locally and commit assessment + comments + asset_id atomically with the first valid question.
    if (item.publication_state === 'published') {
      return {staged: true, assessment, comments, asset_id: quizAssetId, patch: null};
    }
    const patch = {
      assessment,
      comments,
      ...(quizAssetId && quizAssetId !== item.asset_id ? {asset_id: quizAssetId} : {})
    };
    return {staged: false, assessment, comments, asset_id: quizAssetId, patch};
  }
  const assessment = defaultAssessment('submission');
  return {staged: false, assessment, patch: {assessment}};
}

function canShowAssessmentQuiz(item) {
  return Boolean(isAssignmentItem(item) && !hasLegacyAssessment(item));
}

function collectAssessmentQuizElements(root) {
  const field = name => root?.querySelector?.('[data-authoring-quiz-' + name + ']') || null;
  return {
    section: root?.querySelector?.('[data-authoring-assessment-quiz]') || null,
    addBtn: field('add'),
    writtenCheckbox: field('written'),
    emptyEl: field('empty'),
    listEl: field('list'),
    rowTemplate: field('row'),
    formEl: field('form'),
    formHeading: field('form-heading'),
    promptEl: field('prompt'),
    secondsEl: field('seconds'),
    captureBtn: field('capture'),
    typeEl: field('type'),
    choiceFieldsEl: field('choice-fields'),
    choicesEl: field('choices'),
    correctEl: field('correct'),
    saveBtn: field('save'),
    cancelBtn: field('cancel')
  };
}

function quizQuestionMeta(q) {
  if (q.type !== 'multiple_choice') return 'Written response';
  const answerSuffix = Number.isInteger(q.correct_choice) ? ` · Answer #${q.correct_choice + 1}` : '';
  return `Multiple choice · ${q.choices.length} choices${answerSuffix}`;
}

function renderQuizRows(els, questions, {locked, onEdit, onDelete, onSeek, signal}) {
  if (!els.listEl || !els.rowTemplate?.content) return;
  els.listEl.replaceChildren();
  const opts = signal ? {signal} : undefined;
  for (const q of questions) {
    const row = els.rowTemplate.content.cloneNode(true);
    row.querySelector('[data-authoring-quiz-row-prompt]').textContent = q.question;
    const timeEl = row.querySelector('[data-authoring-quiz-row-time]');
    const sec = (q.timestamp_ms || 0) / 1000;
    timeEl.textContent = formatSeconds(sec);
    if (typeof onSeek === 'function') {
      timeEl.addEventListener('click', () => onSeek(sec, q), opts);
    }
    row.querySelector('[data-authoring-quiz-row-meta]').textContent = quizQuestionMeta(q);
    const editBtn = row.querySelector('[data-authoring-quiz-row-edit]');
    const delBtn = row.querySelector('[data-authoring-quiz-row-delete]');
    editBtn.disabled = locked;
    delBtn.disabled = locked;
    editBtn.addEventListener('click', () => onEdit(q), opts);
    delBtn.addEventListener('click', () => { void onDelete(q.id); }, opts);
    els.listEl.append(row);
  }
}

function populateQuizForm(els, existing, defaultSec, syncTypeFields, syncChoices) {
  if (els.formHeading) els.formHeading.textContent = existing ? 'Edit question' : 'Add Quick Question';
  if (els.promptEl) els.promptEl.value = existing?.question || '';
  if (els.secondsEl) els.secondsEl.value = String(defaultSec);
  if (els.typeEl) els.typeEl.value = existing?.type || 'multiple_choice';
  if (els.choicesEl) els.choicesEl.value = Array.isArray(existing?.choices) ? existing.choices.join('\n') : '';
  syncTypeFields();
  if (existing?.type === 'multiple_choice' && Number.isInteger(existing.correct_choice)) {
    syncChoices(String(existing.correct_choice));
  }
  if (els.formEl) els.formEl.hidden = false;
  els.promptEl?.focus?.();
}

function wireQuizPanelListeners(els, handlers, signal) {
  const opts = signal ? {signal} : undefined;
  const bindings = [
    [els.addBtn, 'click', () => handlers.onAddClick()],
    [els.cancelBtn, 'click', handlers.cancelForm],
    [els.saveBtn, 'click', () => { void handlers.saveQuestionForm(); }],
    [els.captureBtn, 'click', handlers.captureTime],
    [els.typeEl, 'change', handlers.onTypeChange],
    [els.choicesEl, 'input', handlers.onChoicesInput],
    [els.correctEl, 'change', handlers.markDirty],
    [els.promptEl, 'input', handlers.markDirty],
    [els.secondsEl, 'input', handlers.onSecondsInput],
    [els.writtenCheckbox, 'change', handlers.onWrittenChange]
  ];
  for (const [el, event, fn] of bindings) {
    el?.addEventListener?.(event, fn, opts);
  }
}

export function bindAssessmentQuizPanel(root, {
  getItem = null,
  getPlayerSeconds = () => Number(0),
  canEdit = () => Boolean(true),
  active = () => Boolean(true),
  signal = null,
  onSavePatch = null,
  onRefreshItem = null,
  onBeforeOpenNew = null,
  onSeek = null,
  onError = () => {},
  onStatus = () => {}
} = {}) {
  const els = collectAssessmentQuizElements(root);
  if (!els.section) {
    return {
      refresh() {}, reset() {}, openNewAt() {}, openEditById() {}, syncPlayerTime() {},
      cancelForm: () => true, closeForm() {}, isDirty: () => false, isSaving: () => false, setDisabled() {}
    };
  }

  let editingQuestionId = null;
  let dirty = false;
  let saving = false;
  let disabled = false;
  let manualTimestamp = false;

  const newQuestionId = () => globalThis.crypto?.randomUUID?.() || `q-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const syncChoices = (preferred = null) => syncQuestionChoicesSelect(els.choicesEl, els.correctEl, preferred);
  const syncTypeFields = () => {
    const isMc = (els.typeEl?.value || 'multiple_choice') === 'multiple_choice';
    if (els.choiceFieldsEl) els.choiceFieldsEl.hidden = !isMc;
    if (isMc) syncChoices();
  };

  const setBusy = busy => {
    saving = busy;
    const locked = busy || disabled || !canEdit();
    for (const control of [els.addBtn, els.writtenCheckbox, els.saveBtn, els.captureBtn,
      els.promptEl, els.secondsEl, els.typeEl, els.choicesEl]) {
      if (control) control.disabled = locked;
    }
    if (els.cancelBtn) els.cancelBtn.disabled = busy;
    if (els.correctEl) els.correctEl.disabled = locked || !parseQuestionChoices(els.choicesEl?.value).length;
    for (const btn of els.listEl?.querySelectorAll?.('button') || []) btn.disabled = locked;
  };

  function closeForm() {
    editingQuestionId = null;
    dirty = false;
    manualTimestamp = false;
    if (els.formEl) els.formEl.hidden = true;
    if (els.promptEl) els.promptEl.value = '';
    if (els.secondsEl) els.secondsEl.value = '0';
    if (els.typeEl) els.typeEl.value = 'multiple_choice';
    if (els.choicesEl) els.choicesEl.value = '';
    syncTypeFields();
    onError('');
  }
  function cancelForm(){
    if(saving){onStatus('Saving quiz… Please wait before closing.');return false;}
    if(dirty&&!confirm('Discard unsaved quiz changes?'))return false;
    closeForm();
    return true;
  }
  els.formEl?.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancelForm();}
  },signal?{signal}:undefined);

  function openForm(existing = null, overrideSeconds = null) {
    if (!active() || saving || !canEdit()) return;
    onError('');
    editingQuestionId = existing?.id || null;
    const rawSec = existing
      ? (existing.timestamp_ms || 0) / 1000
      : Math.max(0, Number(overrideSeconds ?? getPlayerSeconds()) || 0);
    const defaultSec = String(Math.round(rawSec * 100) / 100);
    dirty = false;
    manualTimestamp = false;
    populateQuizForm(els, existing, defaultSec, syncTypeFields, syncChoices);
  }

  function tryBuildQuizPatch(nextQuestions, writtenEnabled) {
    try {
      return buildQuizAssessmentPatch(getItem(), {written_response_enabled: Boolean(writtenEnabled), questions: nextQuestions});
    } catch (error) {
      onError(error.message);
      return null;
    }
  }

  const canCommitQuiz = () => Boolean(active() && canEdit() && !signal?.aborted && !saving);

  async function commitQuestions(nextQuestions, writtenEnabled, statusText) {
    if (!canCommitQuiz()) return;
    onError('');
    const built = tryBuildQuizPatch(nextQuestions, writtenEnabled);
    if (!built) return;
    if (built.unchanged || !built.patch) { closeForm(); return; }
    setBusy(true);
    onStatus('Saving quiz… Please wait before closing.');
    try {
      const updated = (await onSavePatch(built.patch)) || getItem();
      if (signal?.aborted || !active()) return;
      closeForm();
      onRefreshItem?.(updated);
      onStatus(statusText);
    } catch (error) {
      if (signal?.aborted || !active()) return;
      dirty = true;
      onError(error.message || 'Could not save quiz.');
      onStatus('');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  async function saveQuestionForm() {
    const item = getItem();
    const existingQuestions = item?.assessment?.type === 'quiz' && Array.isArray(item.assessment.questions) ? item.assessment.questions : [];
    const type = els.typeEl?.value === 'written_response' ? 'written_response' : 'multiple_choice';
    const seconds = Number(els.secondsEl?.value);
    if (!Number.isFinite(seconds) || seconds < 0) {
      onError('Timestamp must be zero or a positive number of seconds.');
      return;
    }
    const nextQuestion = normalizeQuizAssessmentQuestion({
      id: editingQuestionId || newQuestionId(),
      timestamp_ms: Math.round(seconds * 1000),
      type,
      question: els.promptEl?.value || '',
      choices: type === 'multiple_choice' ? parseQuestionChoices(els.choicesEl?.value) : [],
      correct_choice: type === 'multiple_choice' ? els.correctEl?.value : null
    });
    const nextQuestions = editingQuestionId
      ? existingQuestions.map(q => q.id === editingQuestionId ? nextQuestion : structuredClone(q))
      : [...structuredClone(existingQuestions), nextQuestion];
    await commitQuestions(nextQuestions, Boolean(els.writtenCheckbox?.checked), editingQuestionId ? 'Quiz question updated.' : 'Quiz question saved.');
  }

  async function deleteQuestion(questionId) {
    const item = getItem();
    const existingQuestions = item?.assessment?.type === 'quiz' && Array.isArray(item.assessment.questions) ? item.assessment.questions : [];
    const nextQuestions = existingQuestions.filter(q => q.id !== questionId).map(q => structuredClone(q));
    await commitQuestions(nextQuestions, Boolean(els.writtenCheckbox?.checked), 'Quiz question deleted.');
  }

  function refresh(item) {
    const visible = canShowAssessmentQuiz(item);
    els.section.hidden = !visible;
    if (!visible) {
      closeForm();
      els.listEl?.replaceChildren?.();
      if (els.emptyEl) els.emptyEl.hidden = true;
      return;
    }
    const quiz = item?.assessment?.type === 'quiz' ? item.assessment : null;
    const questions = Array.isArray(quiz?.questions) ? quiz.questions : [];
    if (els.writtenCheckbox) els.writtenCheckbox.checked = Boolean(quiz?.written_response_enabled);
    if (els.emptyEl) els.emptyEl.hidden = questions.length > 0;
    renderQuizRows(els, questions, {
      locked: saving || disabled || !canEdit(),
      onEdit: openForm,
      onDelete: deleteQuestion,
      onSeek,
      signal
    });
    setBusy(saving);
  }

  wireQuizPanelListeners(els, {
    onAddClick: () => {
      onBeforeOpenNew?.();
      openForm(null);
    },
    cancelForm,
    saveQuestionForm,
    captureTime: () => {
      if (!els.secondsEl) return;
      els.secondsEl.value = String(Math.round(Math.max(0, Number(getPlayerSeconds()) || 0) * 100) / 100);
      manualTimestamp = false;
      dirty = true;
    },
    onTypeChange: () => { syncTypeFields(); dirty = true; },
    onChoicesInput: () => { syncChoices(); dirty = true; },
    markDirty: () => { dirty = true; },
    onSecondsInput: () => { manualTimestamp = true; dirty = true; },
    onWrittenChange: () => {
      const item = getItem();
      if (item?.assessment?.type === 'quiz') {
        void commitQuestions(item.assessment.questions || [], Boolean(els.writtenCheckbox.checked), 'Quiz settings saved.');
      }
    }
  }, signal);

  return {
    refresh,
    reset() {
      closeForm();
      els.listEl?.replaceChildren?.();
      els.section.hidden = true;
    },
    openNewAt(seconds = null) {
      openForm(null, seconds);
    },
    openEditById(questionId) {
      const item = getItem();
      const target = item?.assessment?.type === 'quiz'
        ? (item.assessment.questions || []).find(q => q.id === questionId)
        : null;
      if (target) openForm(target);
    },
    syncPlayerTime(seconds) {
      if (!els.formEl || els.formEl.hidden || editingQuestionId || manualTimestamp || !els.secondsEl) return;
      const rounded = Math.round(Math.max(0, Number(seconds) || 0) * 100) / 100;
      els.secondsEl.value = String(rounded);
    },
    cancelForm,
    closeForm,
    isDirty: () => dirty,
    isSaving: () => saving,
    setDisabled(flag) {
      disabled = Boolean(flag);
      setBusy(saving);
    }
  };
}
