// Canonical Teacher Quiz Authoring controller for Classes and Instructional Libraries.
// Authors video and non-video quiz questions as canonical quizQuestion Annotations.
// Reuses the approved Studio sliding feedback panel appearance for video checkpoints.
import {uid} from './core.js';
import {evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';
import {
  isQuizAssignment,
  listQuizQuestions,
  quizKindOf
} from '../shared/classes-data/quiz.js';
import {commentDisplayText} from '../shared/classes-data/studio-records.js';
import {
  buildAssignmentTypeSwitchPatch,
  buildCheckpointQuestionPayload,
  formatMsClock,
  listQuizVideoCandidates,
  parseClockToMs,
  quizSwitchBlocker,
  reorderQuizQuestions,
  requiresModeSwitchConfirmation
} from './studio-question-controls.js';

function createEl(doc, tag, className = '', text = null) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== null) el.textContent = text;
  return el;
}

/** @param {any} [options] */
export function mountAuthoringQuiz({
  root,
  stage,
  entry,
  getItem,
  save,
  discussion = null,
  readOnly = false,
  isLocked = () => false,
  libraryMode = false,
  authorId = 'teacher',
  report = () => {},
  signal = null
} = {}) {
  const doc = root?.ownerDocument || stage?.ownerDocument || document;
  const isAssignment = Boolean(entry?.is_assignment);
  const currentItem = () => (typeof getItem === 'function' ? getItem() : null) || entry || {};

  let saving = false;
  let editingQuestionId = null;
  let dirty = false;

  const headerHost = root?.querySelector?.('[data-authoring-stage-meta]') ||
    root?.querySelector?.('.authoring-header') ||
    stage;

  const bar = createEl(doc, 'div', 'studio-quiz-mode-bar');
  bar.dataset.quizModeBar = '1';
  bar.hidden = !isAssignment;

  const toggleLabel = createEl(doc, 'label', 'studio-quiz-mode-toggle');
  const modeToggle = createEl(doc, 'input');
  modeToggle.type = 'checkbox';
  modeToggle.dataset.quizModeToggle = '1';
  modeToggle.dataset.authoringQuizToggle = '1';
  modeToggle.setAttribute('data-testid', 'quiz-mode-toggle');
  toggleLabel.append(modeToggle, createEl(doc, 'span', '', 'Quiz mode'));
  bar.append(toggleLabel);

  const kindSelect = createEl(doc, 'select', 'studio-quiz-kind-select');
  kindSelect.setAttribute('aria-label', 'Quiz type');
  kindSelect.setAttribute('data-testid', 'quiz-kind-select');
  kindSelect.append(
    Object.assign(createEl(doc, 'option', '', 'Video quiz'), {value: 'video'}),
    Object.assign(createEl(doc, 'option', '', 'Non-video quiz'), {value: 'non_video'})
  );
  kindSelect.hidden = true;
  bar.append(kindSelect);

  const addQuestionBtn = createEl(doc, 'button', 'primary small', '+ Add quiz question');
  addQuestionBtn.type = 'button';
  addQuestionBtn.dataset.quizQuickAdd = '1';
  addQuestionBtn.dataset.addQuizQuestion = '1';
  addQuestionBtn.setAttribute('data-testid', 'quiz-quick-add');
  addQuestionBtn.hidden = true;
  bar.append(addQuestionBtn);

  const notice = createEl(doc, 'span', 'studio-quiz-mode-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  bar.append(notice);

  if (headerHost && isAssignment) {
    headerHost.append(bar);
  }

  // Sliding panel (reuses approved feedback-panel visual styling) for question editing.
  const panelHost = stage?.querySelector?.('.unit-comments') || stage || root;
  const quizPanel = createEl(doc, 'section', 'studio-evaluation-panel feedback-panel studio-quiz-author-panel');
  quizPanel.id = 'studio-quiz-author-panel';
  quizPanel.setAttribute('aria-label', 'Quiz question editor');
  quizPanel.dataset.quizAuthorPanel = '1';
  quizPanel.hidden = true;
  if (panelHost && isAssignment) {
    panelHost.append(quizPanel);
  }

  // Question list rendered in the center/stage area when in quiz mode.
  const listHost = stage?.querySelector?.('.unit-watch') || stage;
  const questionListSection = createEl(doc, 'section', 'studio-quiz-question-list');
  questionListSection.dataset.quizQuestionList = '1';
  questionListSection.hidden = true;
  if (listHost && isAssignment) {
    listHost.append(questionListSection);
  }

  const cleanup = () => {
    bar.remove();
    quizPanel.remove();
    questionListSection.remove();
  };
  signal?.addEventListener?.('abort', cleanup, {once: true});

  function currentPolicy() {
    return evaluateStudioPolicy({
      role: 'teacher',
      mode: readOnly ? 'readonly' : 'authoring',
      itemType: isAssignment ? 'assignment' : 'lesson',
      isOwnerEditable: !readOnly,
      hasActivityLock: Boolean(isLocked?.()),
      readOnly: Boolean(readOnly)
    });
  }

  function closeEditor() {
    editingQuestionId = null;
    dirty = false;
    quizPanel.hidden = true;
    quizPanel.replaceChildren();
  }

  function renderQuestionList() {
    const item = currentItem();
    const quizActive = isQuizAssignment(item);
    questionListSection.hidden = !quizActive;
    if (!quizActive) {
      questionListSection.replaceChildren();
      return;
    }
    const questions = listQuizQuestions(item);
    const kind = quizKindOf(item);
    const policy = currentPolicy();
    const heading = createEl(
      doc,
      'h2',
      '',
      kind === 'non_video' ? 'Quiz questions (non-video)' : 'Video quiz checkpoints'
    );
    questionListSection.replaceChildren(heading);

    if (!questions.length) {
      questionListSection.append(createEl(
        doc,
        'p',
        'muted',
        kind === 'non_video'
          ? 'No questions yet. Add a question to build this quiz.'
          : 'No video checkpoints yet. Pause the instruction video at a timestamp and add a quiz question.'
      ));
      return;
    }

    const listEl = createEl(doc, 'ol', 'studio-quiz-items');
    questions.forEach((q, idx) => {
      const li = createEl(doc, 'li', 'studio-quiz-item');
      li.dataset.quizQuestionId = q.id;
      const meta = createEl(doc, 'div', 'studio-quiz-item-meta');
      const timeBadge = q.timestampMs != null ? `${formatMsClock(q.timestampMs)} · ` : '';
      const fmtBadge = q.question.format === 'multiple_choice' ? 'Multiple choice' : 'Written';
      const prompt = commentDisplayText(q) || '(Untitled question)';
      meta.append(createEl(doc, 'strong', '', `${idx + 1}. ${timeBadge}${prompt}`));
      meta.append(createEl(doc, 'span', 'muted', ` (${fmtBadge} · ${q.question.points || 1} pt${(q.question.points || 1) === 1 ? '' : 's'})`));
      li.append(meta);

      if (q.question.format === 'multiple_choice' && Array.isArray(q.question.options)) {
        const opts = createEl(doc, 'div', 'muted');
        opts.textContent = q.question.options
          .map((opt, i) => `${i + 1}. ${opt.text}${opt.id === q.question.correctOptionId ? ' ✓' : ''}`)
          .join(' · ');
        li.append(opts);
      }

      const actions = createEl(doc, 'div', 'studio-quiz-item-actions');
      if (q.timestampMs != null) {
        const seekBtn = createEl(doc, 'button', 'quiet small', 'Jump to time');
        seekBtn.type = 'button';
        seekBtn.onclick = () => {
          const video = stage?.querySelector?.('video');
          if (video) {
            video.currentTime = q.timestampMs / 1000;
            video.pause();
          }
        };
        actions.append(seekBtn);
      }
      if (policy.can('editQuizQuestion')) {
        const editBtn = createEl(doc, 'button', 'quiet small', 'Edit');
        editBtn.type = 'button';
        editBtn.dataset.quizEdit = q.id;
        editBtn.onclick = () => openQuestionEditor(q);
        actions.append(editBtn);

        if (idx > 0) {
          const upBtn = createEl(doc, 'button', 'quiet small', '↑');
          upBtn.type = 'button';
          upBtn.setAttribute('aria-label', 'Move question up');
          upBtn.onclick = () => moveQuestion(q.id, -1);
          actions.append(upBtn);
        }
        if (idx < questions.length - 1) {
          const downBtn = createEl(doc, 'button', 'quiet small', '↓');
          downBtn.type = 'button';
          downBtn.setAttribute('aria-label', 'Move question down');
          downBtn.onclick = () => moveQuestion(q.id, 1);
          actions.append(downBtn);
        }
      }
      if (policy.can('deleteQuizQuestion')) {
        const delBtn = createEl(doc, 'button', 'quiet small', 'Delete');
        delBtn.type = 'button';
        delBtn.dataset.quizDelete = q.id;
        delBtn.onclick = () => deleteQuestion(q.id);
        actions.append(delBtn);
      }
      li.append(actions);
      listEl.append(li);
    });
    questionListSection.append(listEl);
  }

  async function moveQuestion(questionId, direction) {
    if (saving || !save) return;
    const item = currentItem();
    saving = true;
    try {
      const nextAnnotations = reorderQuizQuestions(item.annotations || [], questionId, direction);
      await save({comments: item.comments || [], annotations: nextAnnotations});
      refresh();
      report('Question order saved.');
    } catch (error) {
      report(error?.message || 'Could not reorder question.');
    } finally {
      saving = false;
    }
  }

  async function deleteQuestion(questionId) {
    if (saving || !save) return;
    if (typeof confirm === 'function' && !confirm('Delete this quiz question?')) return;
    const item = currentItem();
    saving = true;
    try {
      const nextAnnotations = (item.annotations || []).filter(a => a?.id !== questionId);
      await save({comments: item.comments || [], annotations: nextAnnotations});
      if (editingQuestionId === questionId) closeEditor();
      refresh();
      report('Quiz question deleted.');
    } catch (error) {
      report(error?.message || 'Could not delete question.');
    } finally {
      saving = false;
    }
  }

  function openQuestionEditor(existing = null) {
    const item = currentItem();
    if (!isQuizAssignment(item)) {
      report('Enable Quiz mode first.');
      return;
    }
    const kind = quizKindOf(item);
    const candidates = kind === 'video' ? listQuizVideoCandidates(item) : [];
    if (kind === 'video' && !candidates.length) {
      report('Add an instructional video before adding a video quiz checkpoint.');
      return;
    }
    const videoEl = stage?.querySelector?.('video');
    if (videoEl && !videoEl.paused) videoEl.pause();
    const defaultMs = existing?.timestampMs ?? Math.round((videoEl?.currentTime || 0) * 1000);
    editingQuestionId = existing?.id || null;
    dirty = true;

    const form = createEl(doc, 'form', 'studio-quiz-editor-form');
    const headingRow = createEl(doc, 'div', 'feedback-panel-header');
    headingRow.append(createEl(doc, 'h3', '', existing ? 'Edit quiz question' : 'Add quiz question'));
    const closeBtn = createEl(doc, 'button', 'quiet small', 'Close');
    closeBtn.type = 'button';
    closeBtn.onclick = () => closeEditor();
    headingRow.append(closeBtn);
    form.append(headingRow);

    let videoSelect = null;
    let timeInput = null;
    if (kind === 'video') {
      const videoLabel = createEl(doc, 'label', '', 'Instruction video');
      videoSelect = createEl(doc, 'select');
      videoSelect.dataset.quizVideoSelect = '1';
      for (const c of candidates) {
        const opt = createEl(doc, 'option', '', c.label);
        opt.value = c.videoInstanceId;
        videoSelect.append(opt);
      }
      videoSelect.value = existing?.videoInstanceId || candidates[0].videoInstanceId;
      videoLabel.append(videoSelect);
      form.append(videoLabel);

      const timeLabel = createEl(doc, 'label', '', 'Timestamp (mm:ss)');
      timeInput = createEl(doc, 'input');
      timeInput.type = 'text';
      timeInput.value = formatMsClock(defaultMs);
      timeInput.dataset.quizTimestampInput = '1';
      timeLabel.append(timeInput);
      form.append(timeLabel);
    }

    const promptLabel = createEl(doc, 'label', '', 'Question prompt');
    const promptInput = createEl(doc, 'textarea');
    promptInput.rows = 3;
    promptInput.required = true;
    promptInput.value = existing ? commentDisplayText(existing) : '';
    promptInput.dataset.quizPromptInput = '1';
    promptLabel.append(promptInput);
    form.append(promptLabel);

    const formatLabel = createEl(doc, 'label', '', 'Question format');
    const formatSelect = createEl(doc, 'select');
    formatSelect.dataset.quizFormatSelect = '1';
    formatSelect.append(
      Object.assign(createEl(doc, 'option', '', 'Multiple choice'), {value: 'multiple_choice'}),
      Object.assign(createEl(doc, 'option', '', 'Written response'), {value: 'written'})
    );
    formatSelect.value = existing?.question?.format || 'multiple_choice';
    formatLabel.append(formatSelect);
    form.append(formatLabel);

    const optionsBox = createEl(doc, 'div', 'studio-quiz-options-editor');
    let optionRows = existing?.question?.format === 'multiple_choice' && Array.isArray(existing.question.options)
      ? existing.question.options.map(opt => ({id: opt.id, text: opt.text}))
      : [{id: uid(), text: ''}, {id: uid(), text: ''}];
    let correctId = existing?.question?.correctOptionId || optionRows[0]?.id || null;

    const renderOptions = () => {
      optionsBox.replaceChildren();
      optionsBox.hidden = formatSelect.value !== 'multiple_choice';
      if (optionsBox.hidden) return;
      optionsBox.append(createEl(doc, 'strong', '', 'Answer choices (select the correct option)'));
      optionRows.forEach((row, i) => {
        const line = createEl(doc, 'div', 'studio-quiz-option-row');
        const radio = createEl(doc, 'input');
        radio.type = 'radio';
        radio.name = 'quiz-correct-option';
        radio.checked = row.id === correctId;
        radio.onchange = () => { correctId = row.id; };
        const text = createEl(doc, 'input');
        text.type = 'text';
        text.placeholder = `Option ${i + 1}`;
        text.value = row.text;
        text.oninput = () => { row.text = text.value; };
        line.append(radio, text);
        if (optionRows.length > 2) {
          const removeBtn = createEl(doc, 'button', 'quiet small', '×');
          removeBtn.type = 'button';
          removeBtn.setAttribute('aria-label', 'Remove option');
          removeBtn.onclick = () => {
            optionRows = optionRows.filter(o => o.id !== row.id);
            if (correctId === row.id) correctId = optionRows[0]?.id || null;
            renderOptions();
          };
          line.append(removeBtn);
        }
        optionsBox.append(line);
      });
      const addOptBtn = createEl(doc, 'button', 'quiet small', '+ Add option');
      addOptBtn.type = 'button';
      addOptBtn.onclick = () => {
        optionRows.push({id: uid(), text: ''});
        renderOptions();
      };
      optionsBox.append(addOptBtn);
    };
    formatSelect.onchange = renderOptions;
    renderOptions();
    form.append(optionsBox);

    const pointsLabel = createEl(doc, 'label', '', 'Points');
    const pointsInput = createEl(doc, 'input');
    pointsInput.type = 'number';
    pointsInput.min = '1';
    pointsInput.step = '1';
    pointsInput.value = String(existing?.question?.points ?? 1);
    pointsLabel.append(pointsInput);
    form.append(pointsLabel);

    const footer = createEl(doc, 'div', 'studio-quiz-editor-actions');
    const saveBtn = createEl(doc, 'button', 'primary small', 'Save question');
    saveBtn.type = 'submit';
    const cancelBtn = createEl(doc, 'button', 'quiet small', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.onclick = () => closeEditor();
    footer.append(cancelBtn, saveBtn);
    form.append(footer);

    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || !save) return;
      saving = true;
      saveBtn.disabled = true;
      try {
        const latest = currentItem();
        const existingList = listQuizQuestions(latest);
        const order = existing?.question?.order ?? existingList.length;
        const built = buildCheckpointQuestionPayload({
          id: existing?.id || null,
          owner: entry.owner,
          authorId,
          videoInstanceId: kind === 'video' ? videoSelect.value : null,
          timestampMs: kind === 'video' ? parseClockToMs(timeInput.value, defaultMs / 1000) : null,
          promptText: promptInput.value,
          format: formatSelect.value,
          options: optionRows.filter(o => o.text.trim()),
          correctOptionId: formatSelect.value === 'multiple_choice' ? correctId : null,
          points: Number(pointsInput.value) || 1,
          mandatory: true,
          order,
          status: 'published',
          createdAt: existing?.createdAt ?? null
        });
        const nextAnnotations = (latest.annotations || []).filter(a => a?.id !== built.id);
        nextAnnotations.push(built);
        await save({comments: latest.comments || [], annotations: nextAnnotations});
        closeEditor();
        refresh();
        report(existing ? 'Quiz question updated.' : 'Quiz question added.');
      } catch (error) {
        report(error?.message || 'Could not save quiz question.');
      } finally {
        saving = false;
        saveBtn.disabled = false;
      }
    };

    quizPanel.replaceChildren(form);
    quizPanel.hidden = false;
    promptInput.focus();
  }

  function hasActiveInstructionVideo() {
    if (!listQuizVideoCandidates(currentItem()).length) return false;
    return typeof discussion?.hasInstructionVideo === 'function'
      ? Boolean(discussion.hasInstructionVideo())
      : true;
  }

  async function handleModeSwitch({targetType, targetKind}) {
    const item = currentItem();
    const blocker = quizSwitchBlocker(item, {readOnly, isLocked: Boolean(isLocked?.())});
    if (blocker) {
      report(blocker);
      refresh();
      return false;
    }
    const currentlyQuiz = isQuizAssignment(item);
    const switchingQuizToggle = (targetType === 'quiz' && !currentlyQuiz) || (targetType === 'submission' && currentlyQuiz);
    if (switchingQuizToggle || requiresModeSwitchConfirmation(item, targetType, targetKind)) {
      const msg = targetType === 'quiz'
        ? 'Enabling Quiz mode will destroy incompatible submission settings and timed instructions without converting them. Continue?'
        : 'Unchecking Quiz mode will destroy all quiz questions without converting them. Continue?';
      if (typeof confirm === 'function' && !confirm(msg)) {
        refresh();
        return false;
      }
    }
    saving = true;
    modeToggle.disabled = true;
    try {
      const patch = buildAssignmentTypeSwitchPatch(item, {
        targetType,
        quizKind: targetKind,
        libraryMode
      });
      await save(patch);
      closeEditor();
      refresh();
      discussion?.syncQuizMode?.();
      report(targetType === 'quiz' ? 'Quiz mode enabled.' : 'Quiz mode disabled.');
      return true;
    } catch (error) {
      report(error?.message || 'Could not switch assignment mode.');
      refresh();
      return false;
    } finally {
      saving = false;
      refresh();
    }
  }

  modeToggle.onchange = () => {
    const targetType = modeToggle.checked ? 'quiz' : 'submission';
    const targetKind = kindSelect.value || 'video';
    void handleModeSwitch({targetType, targetKind});
  };

  kindSelect.onchange = () => {
    if (!isQuizAssignment(currentItem())) return;
    void handleModeSwitch({targetType: 'quiz', targetKind: kindSelect.value});
  };

  addQuestionBtn.onclick = () => openQuestionEditor(null);

  function refresh() {
    const item = currentItem();
    const policy = currentPolicy();
    const quizActive = isQuizAssignment(item);
    const kind = quizKindOf(item) || 'video';
    const videoOnStage = hasActiveInstructionVideo();
    bar.hidden = !isAssignment || !videoOnStage;
    modeToggle.checked = quizActive;
    modeToggle.disabled = saving || !policy.can('quizMode');
    modeToggle.title = policy.reason('quizMode') ||
      (quizActive
        ? 'Uncheck to turn off Quiz mode (destroys quiz questions)'
        : 'Check to turn on Quiz mode (destroys timed instructions and submission settings)');
    kindSelect.hidden = !quizActive || !videoOnStage;
    kindSelect.value = kind;
    kindSelect.disabled = saving || !policy.can('quizMode');
    addQuestionBtn.hidden = !quizActive || !videoOnStage;
    addQuestionBtn.disabled = saving || !policy.can('addQuizQuestion');
    addQuestionBtn.title = policy.reason('addQuizQuestion');
    renderQuestionList();
  }

  refresh();

  return {
    checkpointDialog: {open: false},
    isQuizMode: () => isQuizAssignment(currentItem()),
    isSaving: () => saving,
    isDirty: () => dirty,
    refresh,
    syncVisibility: refresh,
    openAddQuickQuestion: () => openQuestionEditor(null),
    openEditQuestion: question => openQuestionEditor(question),
    switchMode: handleModeSwitch
  };
}
