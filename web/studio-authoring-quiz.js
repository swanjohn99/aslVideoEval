import {hasLegacyAssessment} from '../shared/classes-data/instructional-content.js';
import {
  bindAssessmentQuizPanel,
  buildAssignmentTypeSwitchPatch,
  isQuizAssignment,
  quizSwitchBlocker,
  resolveQuizVideoSelection
} from './studio-question-controls.js';
import {createTimedMarkerPlayback} from './studio-timed-markers.js';

function showViewerChoices(container, item) {
  const questions = item?.assessment?.questions || [];
  container.querySelectorAll('[data-authoring-quiz-row-meta]').forEach((meta, index) => {
    const choices = questions[index]?.choices;
    if (choices?.length) {
      meta.append(' · ' + choices.map((text, i) => String(i + 1) + '. ' + text).join(' · '));
    }
  });
}

function confirmQuizSwitch(dialog, signal, {videoCandidates = []} = {}) {
  return new Promise(resolve => {
    let settled = false;
    const picker = dialog.querySelector('[data-quiz-video-picker]');
    const select = dialog.querySelector('[data-quiz-video-select]');
    const confirmBtn = dialog.querySelector('[data-quiz-switch-confirm]');
    const cancelBtn = dialog.querySelector('[data-quiz-switch-cancel]');
    const needsSelection = videoCandidates.length > 1 && Boolean(picker && select);
    const syncConfirm = () => {
      if (confirmBtn) confirmBtn.disabled = needsSelection && !select.value;
    };
    if (picker && select) {
      select.replaceChildren();
      picker.hidden = !needsSelection;
      if (needsSelection) {
        const doc = dialog.ownerDocument;
        const placeholder = doc.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Select a quiz video…';
        select.append(placeholder);
        videoCandidates.forEach((candidate, index) => {
          const opt = doc.createElement('option');
          opt.value = candidate.asset_id;
          opt.textContent = `${index + 1}. ${candidate.label}`;
          select.append(opt);
        });
        select.value = '';
      }
    }
    syncConfirm();
    const finish = result => {
      if (settled) return;
      settled = true;
      if (picker) picker.hidden = true;
      if (confirmBtn) confirmBtn.disabled = false;
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const ac = new AbortController();
    const onAbort = () => { ac.abort(); finish({confirmed: false, selectedVideoAssetId: null}); };
    signal?.addEventListener('abort', onAbort, {once: true});
    const done = confirmed => {
      const selectedVideoAssetId = confirmed && needsSelection ? (select.value || null) : null;
      ac.abort();
      signal?.removeEventListener('abort', onAbort);
      finish({confirmed, selectedVideoAssetId});
    };
    select?.addEventListener('change', syncConfirm, {signal: ac.signal});
    cancelBtn?.addEventListener('click', () => done(false), {signal: ac.signal});
    confirmBtn?.addEventListener('click', () => {
      if (confirmBtn.disabled) return;
      done(true);
    }, {signal: ac.signal});
    dialog.addEventListener('cancel', event => { event.preventDefault(); done(false); }, {signal: ac.signal});
    dialog.showModal();
    (needsSelection ? select : cancelBtn)?.focus();
  });
}

function createQuizModeBar(doc, {readOnly, signal}) {
  const bar = doc.createElement('div');
  bar.className = 'studio-quiz-mode-bar';
  bar.dataset.quizModeBar = '1';
  bar.hidden = true;

  let toggleInput = null;
  if (!readOnly) {
    const label = doc.createElement('label');
    label.className = 'studio-quiz-mode-toggle';
    toggleInput = doc.createElement('input');
    toggleInput.type = 'checkbox';
    toggleInput.dataset.quizModeToggle = '1';
    toggleInput.setAttribute('data-testid', 'quiz-mode-toggle');
    const text = doc.createElement('span');
    text.textContent = 'Quiz mode';
    label.append(toggleInput, text);
    bar.append(label);
  }

  const openBtn = doc.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'secondary small';
  openBtn.dataset.openQuizQuestions = '1';
  openBtn.setAttribute('data-testid', 'open-quiz-questions');
  openBtn.textContent = 'Questions';
  openBtn.hidden = true;
  bar.append(openBtn);

  let quickAddBtn = null;
  if (!readOnly) {
    quickAddBtn = doc.createElement('button');
    quickAddBtn.type = 'button';
    quickAddBtn.className = 'primary small';
    quickAddBtn.dataset.quizQuickAdd = '1';
    quickAddBtn.setAttribute('data-testid', 'quiz-quick-add');
    quickAddBtn.textContent = 'Add Quick Question';
    quickAddBtn.hidden = true;
    bar.append(quickAddBtn);
  }

  const notice = doc.createElement('p');
  notice.className = 'studio-quiz-mode-notice';
  notice.dataset.quizModeNotice = '1';
  notice.setAttribute('role', 'alert');
  notice.hidden = true;
  bar.append(notice);

  signal?.addEventListener('abort', () => bar.remove(), {once: true});
  return {bar, toggleInput, openBtn, quickAddBtn, notice};
}

export function mountAuthoringQuiz({
  root,
  stage,
  discussion,
  player,
  entry,
  getItem,
  canWrite,
  readOnly,
  isLocked,
  isBusy,
  hasPendingVideo = () => false,
  active,
  signal,
  onSavePatch,
  onEntryCommentsChanged,
  report
}) {
  const evalPanel = discussion.evaluationPanel;
  if (!evalPanel?.panel) {
    throw Error('Shared Studio feedback panel is unavailable.');
  }
  const doc = root.ownerDocument;
  const template = root.querySelector('[data-quiz-panel]');
  const fragment = template.content.cloneNode(true);
  const quizHost = fragment.querySelector('[data-quiz-panel-host]');
  const stagedBanner = quizHost.querySelector('[data-quiz-staged-banner]');
  const cancelStagedBtn = quizHost.querySelector('[data-quiz-cancel-staged]');
  const switchDialog = fragment.querySelector('[data-quiz-switch-dialog]');
  const checkpointDialog = fragment.querySelector('[data-checkpoint-editor]');

  evalPanel.panel.append(quizHost);
  stage.append(switchDialog, checkpointDialog);
  signal?.addEventListener('abort', () => {
    quizHost.remove();
    switchDialog.remove();
    checkpointDialog.remove();
  }, {once: true});

  let stagedQuiz = null;
  let switching = false;
  const locked = () => Boolean(entry.locked || isLocked?.());
  const isQuizMode = () => Boolean(entry.is_assignment && (isQuizAssignment(getItem()) || stagedQuiz));
  const effectiveItem = () => {
    const current = getItem();
    if (!stagedQuiz || current?.assessment?.type === 'quiz') return current;
    return {...current, assessment: {type: 'quiz', written_response_enabled: false, questions: []}};
  };

  const controls = createQuizModeBar(doc, {readOnly, signal});
  const stageHeading = stage.querySelector('.unit-stage-heading');
  if (stageHeading) stageHeading.after(controls.bar);
  else stage.querySelector('.unit-watch')?.prepend(controls.bar);

  const markerList = stage.querySelector('[data-evaluation-markers]');
  const setNotice = message => {
    const text = String(message || '').trim();
    controls.notice.textContent = text;
    controls.notice.hidden = !text;
  };
  const seekQuestion = seconds => {
    player.pause();
    discussion.seekTo(seconds);
  };

  function closeQuestionsPanel(force = false) {
    if (!force && !quiz.cancelForm()) return false;
    if (force) quiz.closeForm();
    quizHost.hidden = true;
    if (evalPanel.panel.dataset.panelMode === 'questions') {
      evalPanel.closeCustomPanel();
    }
    return true;
  }

  function openQuestionsPanel() {
    if (!isQuizMode()) return;
    quizHost.hidden = false;
    evalPanel.openCustomPanel('questions', {
      label: 'Questions',
      onClose: () => {
        if (!quiz.cancelForm()) return false;
        quizHost.hidden = true;
        return true;
      }
    });
    refreshQuizContent();
  }

  function openAddQuickQuestion() {
    if (readOnly || !canWrite() || locked() || !isQuizMode()) return;
    setNotice('');
    player.pause();
    const seconds = Math.max(0, Number(player.currentTime) || 0);
    openQuestionsPanel();
    quiz.openNewAt(seconds);
  }

  const playback = createTimedMarkerPlayback({
    player,
    markerList,
    getEntries: () => (effectiveItem()?.assessment?.questions || []).map(q => ({
      id: q.id,
      start: (q.timestamp_ms || 0) / 1000,
      end: (q.timestamp_ms || 0) / 1000,
      note: q.question
    })),
    isActive: isQuizMode,
    isBusy: () => quiz.isDirty() || quiz.isSaving(),
    onMarkerSelect: marker => {
      seekQuestion(marker.start);
      openQuestionsPanel();
    },
    onHit: hit => {
      discussion.seekTo(hit.start);
      openQuestionsPanel();
      return true;
    },
    signal
  });

  function syncQuestionMarkers() {
    if (!markerList) return;
    if (!isQuizMode()) {
      if (markerList.dataset.markerMode === 'quiz') {
        delete markerList.dataset.markerMode;
        markerList.replaceChildren();
        markerList.hidden = true;
      }
      return;
    }
    markerList.dataset.markerMode = 'quiz';
    playback.renderMarkers();
  }

  function syncReadOnlyControls() {
    if (!readOnly) return;
    const addBtn = quizHost.querySelector('[data-authoring-quiz-add]');
    const writtenLabel = quizHost.querySelector('[data-authoring-quiz-written]')?.closest('label');
    if (addBtn) addBtn.hidden = true;
    if (writtenLabel) writtenLabel.hidden = true;
    for (const btn of quizHost.querySelectorAll('[data-authoring-quiz-row-edit], [data-authoring-quiz-row-delete]')) {
      btn.hidden = true;
    }
  }

  function refreshQuizContent() {
    const current = effectiveItem();
    if (stagedBanner) stagedBanner.hidden = !stagedQuiz;
    quiz.refresh(current);
    syncReadOnlyControls();
    if (readOnly) showViewerChoices(quizHost, current);
    syncQuestionMarkers();
  }

  function syncBar() {
    const current = getItem();
    const eligible = Boolean(entry.is_assignment && !hasLegacyAssessment(current));
    const quizOn = isQuizMode();
    const unitControls = stage.querySelector('.unit-controls');
    const hasVisibleVideoToolbar = Boolean(unitControls && !unitControls.hidden);
    controls.bar.hidden = !eligible || (readOnly && !quizOn);
    if (controls.toggleInput) {
      controls.toggleInput.checked = quizOn;
      controls.toggleInput.disabled = switching || locked() || !canWrite();
      controls.toggleInput.title = locked()
        ? 'Assignment type cannot be changed after a student has started.'
        : 'Switch between regular assignment and quiz assignment';
    }
    const count = (effectiveItem()?.assessment?.questions || []).length;
    controls.openBtn.hidden = !quizOn;
    controls.openBtn.textContent = count ? `Questions (${count})` : 'Questions';
    if (controls.quickAddBtn) {
      controls.quickAddBtn.hidden = !quizOn || hasVisibleVideoToolbar;
      controls.quickAddBtn.disabled = switching || locked() || !canWrite();
    }
    if (stagedBanner) stagedBanner.hidden = !stagedQuiz;
    syncQuestionMarkers();
  }

  function cancelStagedSwitch() {
    if (!stagedQuiz || switching || quiz.isSaving()) return;
    stagedQuiz = null;
    closeQuestionsPanel(true);
    setNotice('');
    syncBar();
    discussion.syncQuizMode();
    report('Cancelled switch to Quiz mode. Regular assignment preserved.');
  }

  const quiz = bindAssessmentQuizPanel(quizHost, {
    getItem: effectiveItem,
    getPlayerSeconds: () => player.currentTime || 0,
    canEdit: () => !readOnly && canWrite() && !locked() && isQuizMode(),
    active,
    signal,
    onSavePatch: async patch => {
      const wasStaged = Boolean(stagedQuiz);
      const fullPatch = stagedQuiz
        ? {
            ...patch,
            comments: stagedQuiz.comments,
            ...(stagedQuiz.asset_id ? {asset_id: stagedQuiz.asset_id} : {})
          }
        : patch;
      const updated = await onSavePatch(fullPatch);
      if (wasStaged && updated?.assessment?.type === 'quiz') {
        stagedQuiz = null;
        setNotice('');
        onEntryCommentsChanged(updated);
      }
      return updated;
    },
    onRefreshItem: () => {
      refreshQuizContent();
      syncBar();
      discussion.syncQuizMode();
    },
    onBeforeOpenNew: () => player.pause(),
    onSeek: sec => seekQuestion(sec),
    onError: message => {
      setNotice(message);
      report(message);
    },
    onStatus: report
  });

  function preflightSwitchBlocker(targetType, {selectedVideoAssetId = null, allowDeferredSelection = false} = {}) {
    if (targetType === 'quiz' && hasPendingVideo()) {
      return 'Wait for the pending instruction video upload to finish before switching to Quiz mode.';
    }
    if (isBusy()) return 'Finish the current edit or save before changing assignment type.';
    if (targetType === 'submission' && stagedQuiz) return '';
    return quizSwitchBlocker(getItem(), targetType, {
      locked: locked(),
      hasPendingVideo: hasPendingVideo(),
      selectedVideoAssetId,
      allowDeferredSelection
    });
  }

  async function applyConfirmedSwitch(wantQuiz, targetType, selectedVideoAssetId = null) {
    if (!wantQuiz && stagedQuiz) {
      cancelStagedSwitch();
      return;
    }
    const built = buildAssignmentTypeSwitchPatch(getItem(), targetType, {
      locked: locked(),
      hasPendingVideo: hasPendingVideo(),
      selectedVideoAssetId
    });
    if (built.staged) {
      closeQuestionsPanel(true);
      stagedQuiz = {comments: built.comments, asset_id: built.asset_id || null};
      setNotice('');
      syncBar();
      discussion.syncQuizMode();
      openQuestionsPanel();
      report('Quiz mode staged. Add at least one question to switch this published assignment.');
      return;
    }
    if (built.patch) {
      const updated = await onSavePatch(built.patch);
      if (signal?.aborted || !active()) return;
      onEntryCommentsChanged(updated);
    }
    closeQuestionsPanel(true);
    stagedQuiz = null;
    setNotice('');
    syncBar();
    discussion.syncQuizMode();
    if (wantQuiz) {
      openQuestionsPanel();
      report('Switched to Quiz mode. Previous assignment settings and timed instructions were discarded.');
    } else {
      report('Switched to regular assignment. Quiz questions and settings were discarded.');
    }
  }

  async function handleToggleChange() {
    const toggle = controls.toggleInput;
    if (!toggle) return;
    const wantQuiz = Boolean(toggle.checked);
    const currentQuiz = isQuizMode();
    if (wantQuiz === currentQuiz) return;
    if (switching) {
      toggle.checked = currentQuiz;
      return;
    }
    const targetType = wantQuiz ? 'quiz' : 'submission';
    const blocker = preflightSwitchBlocker(targetType, {allowDeferredSelection: true});
    if (blocker) {
      toggle.checked = currentQuiz;
      setNotice(blocker);
      report(blocker);
      return;
    }
    const selection = wantQuiz
      ? resolveQuizVideoSelection(getItem(), {hasPendingVideo: hasPendingVideo()})
      : null;
    const videoCandidates = selection?.status === 'selection_required' ? selection.candidates : [];
    setNotice('');
    switching = true;
    syncBar();
    try {
      const {confirmed, selectedVideoAssetId} = await confirmQuizSwitch(switchDialog, signal, {videoCandidates});
      if (signal?.aborted || !active()) return;
      if (!confirmed) {
        toggle.checked = currentQuiz;
        return;
      }
      const rechecked = preflightSwitchBlocker(targetType, {selectedVideoAssetId});
      if (rechecked) {
        toggle.checked = currentQuiz;
        setNotice(rechecked);
        report(rechecked);
        return;
      }
      await applyConfirmedSwitch(wantQuiz, targetType, selectedVideoAssetId);
    } catch (error) {
      if (!signal?.aborted) {
        toggle.checked = isQuizMode();
        const message = error.message || 'Could not change assignment type.';
        setNotice(message);
        report(message);
      }
    } finally {
      switching = false;
      if (!signal?.aborted) syncBar();
    }
  }

  controls.toggleInput?.addEventListener('change', () => { void handleToggleChange(); }, {signal});
  controls.openBtn.addEventListener('click', () => openQuestionsPanel(), {signal});
  controls.quickAddBtn?.addEventListener('click', () => openAddQuickQuestion(), {signal});
  cancelStagedBtn?.addEventListener('click', () => cancelStagedSwitch(), {signal});
  const syncFormTime = () => {
    if (isQuizMode()) quiz.syncPlayerTime(player.currentTime || 0);
  };
  player.addEventListener('timeupdate', syncFormTime, {signal});
  player.addEventListener('seeking', syncFormTime, {signal});
  player.addEventListener('pause', syncFormTime, {signal});
  quizHost.querySelector('[data-quiz-preview]')?.addEventListener('click', () => {
    const questions = effectiveItem()?.assessment?.questions || [];
    if (!questions.length) return report('Add a quiz question first.');
    discussion.previewQuiz(questions.map(q => ({
      prompt: q.question, choices: q.choices || [], at_seconds: q.timestamp_ms / 1000
    })));
  }, {signal});

  syncBar();
  if (isQuizMode()) refreshQuizContent();

  return {
    isQuizMode,
    openAddQuickQuestion,
    openQuestionsPanel,
    closeQuestionsPanel,
    refresh() {
      syncBar();
      if (isQuizMode()) refreshQuizContent();
    },
    isDirty: () => quiz.isDirty() || switchDialog.open || Boolean(stagedQuiz),
    isSaving: () => quiz.isSaving() || switching,
    checkpointDialog
  };
}
