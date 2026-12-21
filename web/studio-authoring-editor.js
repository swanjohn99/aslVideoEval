import {appendStudioMarkers} from './studio-transport.js';
import {studentTimedCommentVideo} from './studio-discussion-order.js';
import {composerModeLabels} from './studio-composer-labels.js';
import {createCommentEditor, ensureCommentAttachmentsReady, renderCommentRichText} from './studio-comment-rich-text.js';
import {authoringInstructionRows, authoringItemInstructions} from './studio-authoring-instructions.js';
import {
  buildAddCheckpointPatch,
  buildAddInstructionPatch,
  buildDeleteCheckpointPatch,
  buildDeleteInstructionPatch,
  buildEditCheckpointPatch,
  buildEditInstructionPatch,
  canAuthorVideoCheckpoint,
  canDeleteInstruction,
  canDeleteQuizCheckpoint,
  canEditInstruction,
  canEditQuizCheckpoint,
  canReplaceInstructionVideo,
  finalizeAuthoringVideoJob,
  formatAuthoringTimestamp,
  isAuthoringVideoFile
} from './studio-authoring-mutations.js';
import {bindAssessmentQuizPanel, bindQuestionCheckpointControls} from './studio-question-controls.js';
import {openVideoPopup, recordStudentSubmission} from './student-recorder.js';

function newId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function capturePlayerTimestamp(player, selected) {
  if (!selected?.asset_id || !player || player.hidden) return {timestamp: null, parentCommentId: null};
  const seconds = Number(player.currentTime);
  if (!Number.isFinite(seconds) || seconds <= 0) return {timestamp: null, parentCommentId: null};
  return {
    timestamp: Math.floor(seconds),
    parentCommentId: selected.is_prompt ? null : selected.id
  };
}

function collectStageElements(root) {
  const field = name => root.querySelector('[data-authoring-' + name + ']');
  return {
    list: field('list'),
    statusEl: field('status'),
    errorEl: field('error'),
    player: field('player'),
    viewer: field('viewer'),
    viewerHeading: field('viewer-heading'),
    viewerTimestamp: field('viewer-timestamp'),
    viewerBody: field('viewer-body'),
    editBtn: field('edit'),
    replaceVideoBtn: field('replace-video'),
    deleteBtn: field('delete'),
    editorBox: field('editor'),
    editorHeading: field('editor-heading'),
    editorTimestamp: field('editor-timestamp'),
    clearTimestampBtn: field('clear-timestamp'),
    editorHost: field('editor-host'),
    saveBtn: field('save'),
    cancelBtn: field('cancel'),
    retryBtn: field('retry'),
    fileInput: field('file'),
    pendingSection: field('pending'),
    pendingList: field('pending-list'),
    pendingTemplate: field('pending-row')
  };
}

function appendCheckpointChoices(viewerBody, instruction) {
  const choices = instruction.comment_kind === 'question' ? instruction.question?.choices : null;
  if (!Array.isArray(choices) || !choices.length || typeof document === 'undefined') return;
  const listEl = document.createElement('ol');
  choices.forEach((choice, idx) => {
    const li = document.createElement('li');
    li.textContent = instruction.question.correct_choice === idx ? `${choice} (Correct)` : choice;
    listEl.append(li);
  });
  viewerBody.append(listEl);
}

function buildDraftPatch(mode, latest, value) {
  if (mode.kind === 'add') {
    return buildAddInstructionPatch(latest, {
      id: mode.commentId,
      body: value.body,
      rich_text: value.rich_text,
      timestamp: mode.timestamp,
      parent_comment_id: mode.parentCommentId
    });
  }
  return buildEditInstructionPatch(latest, mode.targetId, value);
}

export function bindAuthoringEditor(root, {
  item: initialItem,
  editor,
  active,
  signal,
  renderList
}) {
  const {
    list, statusEl, errorEl, player, viewer, viewerHeading, viewerTimestamp, viewerBody,
    editBtn, replaceVideoBtn, deleteBtn, editorBox, editorHeading, editorTimestamp,
    clearTimestampBtn, editorHost, saveBtn, cancelBtn, retryBtn, fileInput,
    pendingSection, pendingList, pendingTemplate
  } = collectStageElements(root);

  const media = editor.media || null;
  const recordVideo = editor.recordVideo || recordStudentSubmission;
  const openVideoPreview = editor.openVideoPreview || openVideoPopup;
  const makeCommentEditor = editor.createEditor || createCommentEditor;
  const renderRichText = editor.renderRichText || renderCommentRichText;
  const canDelete = typeof editor.canDelete === 'function' ? editor.canDelete : () => true;
  const isLocked = typeof editor.isLocked === 'function' ? editor.isLocked : () => false;
  const getItem = () => {
    try { return editor.getItem?.() || currentItem; }
    catch { return currentItem; }
  };

  let currentItem = initialItem || editor.getItem?.() || null;
  let selectedId = null;
  let editorMode = null;
  let commentEditor = null;
  let dirty = false;
  let recording = false;
  let saving = false;
  let previewDialog = null;
  let pendingFileMode = null;
  const pendingJobs = new Map();
  const questionControls = bindQuestionCheckpointControls(root, {
    onChange: () => {
      if (!editorMode || signal.aborted) return;
      dirty = true;
      if (retryBtn) retryBtn.hidden = true;
    },
    signal
  });
  const assessmentQuiz = bindAssessmentQuizPanel(root, {
    getItem,
    getPlayerSeconds: () => (player && !player.hidden && Number.isFinite(Number(player.currentTime)) ? Number(player.currentTime) : 0),
    canEdit: () => active(),
    active,
    signal,
    onSavePatch: patch => editor.savePatch(patch, {signal, active}),
    onRefreshItem: updated => refreshFromItem(updated),
    onError: message => { if (!signal.aborted && active()) showError(message); },
    onStatus: message => { if (!signal.aborted && active()) setStatus(message); }
  });

  const setStatus = message => {
    if (statusEl) statusEl.textContent = message || '';
  };
  const showError = message => {
    if (!errorEl) return;
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  };
  const clearPlayer = () => {
    if (!player) return;
    media?.clearPlayer?.(player);
    player.pause?.();
    player.removeAttribute?.('src');
    player.load?.();
    player.hidden = true;
    if (player.dataset) delete player.dataset.mediaAssetId;
  };
  const currentInstructions = () => authoringItemInstructions(currentItem);
  const currentInstruction = id => currentInstructions().find(entry => entry.id === id) || null;
  const currentRows = () => authoringInstructionRows(currentInstructions());

  function updateListHighlight() {
    if (!list?.querySelectorAll) return;
    for (const button of list.querySelectorAll('[data-authoring-select]')) {
      const isSelected = Boolean(selectedId && button.dataset.authoringId === selectedId);
      button.setAttribute('aria-current', isSelected ? 'true' : 'false');
      button.closest?.('.unit-comment')?.classList?.toggle('selected', isSelected);
    }
  }

  function refreshMarkers() {
    const markers = root.querySelector('.unit-markers');
    if (!markers?.replaceChildren) return;
    markers.replaceChildren();
    const selected = currentInstruction(selectedId);
    if (!selected?.asset_id || !Number.isFinite(player?.duration) || !player.duration) return;
    const items = currentInstructions().filter(entry => {
      if (!('timestamp' in entry) || entry.timestamp == null) return false;
      const target = studentTimedCommentVideo(entry, currentItem.comments || [], currentItem);
      return selected.is_prompt ? target === null : target?.id === selected.id;
    });
    appendStudioMarkers(markers, items, player.duration, seconds => {
      if (active()) player.currentTime = seconds;
    });
  }

  function bindSelectedPlayer(instruction, initial) {
    if (!instruction.asset_id || !player) {
      clearPlayer();
      return;
    }
    player.hidden = false;
    refreshMarkers();
    if (!media?.bindPlayer) return;
    const expectedId = instruction.id;
    const reportPlaybackError = error => {
      if (!signal.aborted && active() && selectedId === expectedId) showError(error.message);
    };
    void media.bindPlayer(player, instruction.asset_id, {
      userInitiated: !initial,
      deferDownload: Boolean(initial),
      onError: reportPlaybackError
    }).catch(reportPlaybackError);
  }

  function renderSelectedViewer(initial = false) {
    const instruction = selectedId ? currentInstruction(selectedId) : null;
    if (!instruction) {
      if (viewer) viewer.hidden = true;
      viewerBody?.replaceChildren?.();
      clearPlayer();
      updateListHighlight();
      return;
    }
    const row = currentRows().find(entry => entry.id === instruction.id);
    if (viewer) viewer.hidden = false;
    if (viewerHeading) viewerHeading.textContent = row?.label || 'Instruction';
    if (viewerTimestamp) {
      const formatted = formatAuthoringTimestamp('timestamp' in instruction ? instruction.timestamp : null);
      viewerTimestamp.textContent = formatted ? `At ${formatted}` : '';
      viewerTimestamp.hidden = !formatted;
    }
    if (viewerBody && (editor.renderRichText || typeof document !== 'undefined')) {
      renderRichText(viewerBody, instruction, {storage: media, onError: showError});
      appendCheckpointChoices(viewerBody, instruction);
    }
    const locked = isLocked();
    if (editBtn) editBtn.hidden = !(canEditInstruction(instruction) || canEditQuizCheckpoint(instruction, {locked}));
    if (replaceVideoBtn) replaceVideoBtn.hidden = !canReplaceInstructionVideo(instruction);
    if (deleteBtn) deleteBtn.hidden = !(canDeleteInstruction(instruction, {canDelete: canDelete()}) || canDeleteQuizCheckpoint(instruction, {canDelete: canDelete(), locked}));
    bindSelectedPlayer(instruction, initial);
    updateListHighlight();
  }

  function refreshFromItem(nextItem, {selectId = selectedId} = {}) {
    currentItem = nextItem || getItem();
    const rows = currentRows();
    renderList(rows);
    selectedId = selectId && currentInstruction(selectId) ? selectId : null;
    renderSelectedViewer();
    assessmentQuiz.refresh(currentItem);
  }

  function syncEditorTimestampUi() {
    if (!editorTimestamp || !clearTimestampBtn) return;
    const formatted = formatAuthoringTimestamp(editorMode?.timestamp);
    editorTimestamp.textContent = formatted ? `Timestamp ${formatted}` : '';
    editorTimestamp.hidden = !formatted;
    clearTimestampBtn.hidden = !formatted;
  }

  function setEditorBusy(busy) {
    saving = busy;
    commentEditor?.setDisabled?.(busy);
    questionControls.setDisabled(busy);
    assessmentQuiz.setDisabled(busy);
    if (saveBtn) saveBtn.disabled = busy;
    if (cancelBtn) cancelBtn.disabled = busy;
    if (retryBtn) retryBtn.disabled = busy;
    if (deleteBtn) deleteBtn.disabled = busy;
    if (editBtn) editBtn.disabled = busy;
    if (replaceVideoBtn) replaceVideoBtn.disabled = busy;
  }

  function ensureCommentEditor() {
    if (commentEditor || (!editor.createEditor && typeof document === 'undefined') || !editorHost?.replaceChildren) return commentEditor;
    commentEditor = makeCommentEditor({
      storage: media,
      canAttach: () => !questionControls.isChecked(),
      onChange: () => {
        if (!editorMode || signal.aborted) return;
        dirty = true;
        if (retryBtn) retryBtn.hidden = true;
      },
      onError: message => {
        if (!signal.aborted && active()) showError(message);
      }
    });
    editorHost.replaceChildren(commentEditor.element);
    return commentEditor;
  }

  function closeEditor() {
    editorMode = null;
    dirty = false;
    commentEditor?.set?.({});
    questionControls.reset();
    questionControls.setVisible(false);
    if (editorBox) editorBox.hidden = true;
    if (retryBtn) retryBtn.hidden = true;
    showError('');
  }

  function openAddTextEditor() {
    if (!active() || saving || editorMode) return;
    showError('');
    const selected = selectedId ? currentInstruction(selectedId) : null;
    const {timestamp, parentCommentId} = capturePlayerTimestamp(player, selected);
    const checkpointTimestamp = timestamp ?? (selected?.asset_id && player && !player.hidden ? 0 : null);
    const canCheckpoint = canAuthorVideoCheckpoint(currentItem, {
      selected,
      timestamp: checkpointTimestamp,
      isReply: false,
      locked: isLocked()
    });
    const labels = composerModeLabels({isStudyMaterial: true, hasVideo: timestamp != null});
    editorMode = {
      kind: 'add',
      commentId: newId(),
      timestamp,
      checkpointTimestamp,
      parentCommentId: selected?.asset_id ? (selected.is_prompt ? null : selected.id) : parentCommentId
    };
    if (editorHeading) editorHeading.textContent = labels.heading;
    syncEditorTimestampUi();
    questionControls.reset();
    questionControls.setVisible(canCheckpoint);
    const ce = ensureCommentEditor();
    ce?.set?.({});
    dirty = false;
    if (retryBtn) retryBtn.hidden = true;
    if (editorBox) editorBox.hidden = false;
    ce?.editor?.focus?.();
  }

  function prepareEditControls(instruction, editingCheckpoint) {
    if (editorHeading) editorHeading.textContent = editingCheckpoint ? 'Edit quiz checkpoint' : 'Edit instruction';
    if (editorTimestamp) editorTimestamp.hidden = true;
    if (clearTimestampBtn) clearTimestampBtn.hidden = true;
    if (editingCheckpoint) {
      questionControls.setVisible(true);
      questionControls.setValue({
        checked: true,
        choices: instruction.question?.choices || [],
        correctChoice: instruction.question?.correct_choice ?? null
      });
      if (questionControls.toggle) questionControls.toggle.disabled = true;
    } else {
      questionControls.reset();
      questionControls.setVisible(false);
    }
  }

  function openEditTextEditor() {
    if (!active() || saving || !selectedId) return;
    const instruction = currentInstruction(selectedId);
    const editingCheckpoint = canEditQuizCheckpoint(instruction, {locked: isLocked()});
    if (!editingCheckpoint && !canEditInstruction(instruction)) return;
    showError('');
    editorMode = {
      kind: editingCheckpoint ? 'edit-checkpoint' : 'edit',
      targetId: instruction.id,
      timestamp: 'timestamp' in instruction ? instruction.timestamp ?? null : null
    };
    prepareEditControls(instruction, editingCheckpoint);
    const ce = ensureCommentEditor();
    ce?.set?.(editingCheckpoint && 'question' in instruction ? {body: instruction.question?.prompt || instruction.body || ''} : instruction);
    dirty = false;
    if (retryBtn) retryBtn.hidden = true;
    if (editorBox) editorBox.hidden = false;
    ce?.editor?.focus?.();
  }

  function readValidatedEditor() {
    if (!commentEditor?.isValid()) throw new Error('Finish inserting files or correct the formatting first.');
    return commentEditor.read();
  }

  async function commitEditorPatch(mode, value) {
    const isCheckpoint = mode.kind === 'edit-checkpoint' || (mode.kind === 'add' && questionControls.isChecked());
    if (!isCheckpoint && media?.mediaSession) await ensureCommentAttachmentsReady(media, value.rich_text);
    if (signal.aborted || !active()) return null;
    const latest = getItem();
    let built;
    if (mode.kind === 'add' && questionControls.isChecked()) {
      const payload = questionControls.readPayload({
        prompt: value.body,
        hasAttachments: false,
        isReply: false,
        canAuthor: true
      });
      built = buildAddCheckpointPatch(latest, {
        id: mode.commentId,
        prompt: payload.prompt,
        choices: payload.choices,
        correct_choice: payload.correct_choice,
        rich_text: value.rich_text,
        timestamp: mode.timestamp ?? mode.checkpointTimestamp,
        parent_comment_id: mode.parentCommentId
      }, {locked: isLocked()});
    } else if (mode.kind === 'edit-checkpoint') {
      const payload = questionControls.readPayload({
        prompt: value.body,
        hasAttachments: false,
        isReply: false,
        canAuthor: true
      });
      built = buildEditCheckpointPatch(latest, mode.targetId, {
        prompt: payload.prompt,
        choices: payload.choices,
        correct_choice: payload.correct_choice,
        rich_text: value.rich_text
      }, {locked: isLocked()});
    } else {
      built = buildDraftPatch(mode, latest, value);
    }
    if (built.unchanged || !built.patch) return latest;
    return (await editor.savePatch(built.patch, {signal, active})) || getItem();
  }

  async function saveEditorDraft() {
    if (!active() || signal.aborted || saving || !editorMode) return;
    const mode = editorMode;
    showError('');
    let value;
    try { value = readValidatedEditor(); }
    catch (error) { showError(error.message); return; }
    setEditorBusy(true);
    setStatus('Saving instructions…');
    try {
      const updated = await commitEditorPatch(mode, value);
      if (!updated || signal.aborted || !active()) return;
      closeEditor();
      refreshFromItem(updated, {selectId: mode.kind === 'add' ? mode.commentId : mode.targetId});
      setStatus('Instructions saved.');
    } catch (error) {
      if (signal.aborted || !active()) return;
      dirty = true;
      showError(error.message || 'Could not save instructions.');
      setStatus('');
      if (retryBtn) retryBtn.hidden = false;
    } finally {
      if (!signal.aborted) setEditorBusy(false);
    }
  }

  async function deleteSelectedInstruction() {
    if (!active() || signal.aborted || saving || !selectedId) return;
    const targetId = selectedId;
    const instruction = currentInstruction(targetId);
    const deletingCheckpoint = canDeleteQuizCheckpoint(instruction, {canDelete: canDelete(), locked: isLocked()});
    if (!deletingCheckpoint && !canDeleteInstruction(instruction, {canDelete: canDelete()})) return;
    showError('');
    setEditorBusy(true);
    setStatus(deletingCheckpoint ? 'Deleting quiz checkpoint…' : 'Deleting instruction…');
    try {
      const built = deletingCheckpoint
        ? buildDeleteCheckpointPatch(getItem(), targetId, {canDelete: canDelete(), locked: isLocked()})
        : buildDeleteInstructionPatch(getItem(), targetId, {canDelete: canDelete()});
      const updated = (await editor.savePatch(built.patch, {signal, active})) || getItem();
      if (signal.aborted || !active()) return;
      if (editorMode?.targetId === targetId) closeEditor();
      refreshFromItem(updated, {selectId: null});
      setStatus(deletingCheckpoint ? 'Quiz checkpoint deleted.' : 'Instruction deleted.');
    } catch (error) {
      if (signal.aborted || !active()) return;
      showError(error.message || 'Could not delete instruction.');
      setStatus('');
    } finally {
      if (!signal.aborted) setEditorBusy(false);
    }
  }

  function renderPendingUploads() {
    if (!pendingSection || !pendingList || !pendingTemplate?.content) return;
    pendingList.replaceChildren();
    pendingSection.hidden = pendingJobs.size === 0;
    for (const job of pendingJobs.values()) {
      const row = pendingTemplate.content.cloneNode(true);
      row.querySelector('[data-authoring-pending-label]').textContent = job.filename;
      row.querySelector('[data-authoring-pending-status]').textContent = job.status === 'failed'
        ? `Upload failed: ${job.error || 'Retry when connected.'}`
        : 'Uploading video…';
      const retry = row.querySelector('[data-authoring-pending-retry]');
      const cancel = row.querySelector('[data-authoring-pending-cancel]');
      retry.hidden = job.status !== 'failed';
      cancel.hidden = false;
      retry.addEventListener('click', () => { void retryPendingJob(job); }, {signal});
      cancel.addEventListener('click', () => { void cancelPendingJob(job); }, {signal});
      pendingList.append(row);
    }
  }

  async function finalizeJob(job) {
    job.status = 'uploading';
    job.error = null;
    renderPendingUploads();
    try {
      const result = await finalizeAuthoringVideoJob(job, {
        media,
        getItem,
        savePatch: editor.savePatch,
        active,
        signal
      });
      if (result.aborted || signal.aborted || !active()) return;
      pendingJobs.delete(job.jobId);
      renderPendingUploads();
      const nextSelected = job.mode === 'replace' ? job.targetId : job.commentId;
      refreshFromItem(result.item, {selectId: nextSelected});
      setStatus(job.mode === 'replace' ? 'Instruction video replaced.' : 'Instruction video saved.');
    } catch (error) {
      if (signal.aborted || !active()) return;
      job.status = 'failed';
      job.error = error.message || 'Upload failed.';
      renderPendingUploads();
      showError(job.error);
    }
  }

  async function retryPendingJob(job) {
    if (!active() || signal.aborted) return;
    showError('');
    try {
      await media?.retryVideo?.(job.jobId);
      await finalizeJob(job);
    } catch (error) {
      if (signal.aborted || !active()) return;
      job.status = 'failed';
      job.error = error.message || 'Retry failed.';
      renderPendingUploads();
      showError(job.error);
    }
  }

  async function cancelPendingJob(job) {
    if (!active() || signal.aborted) return;
    pendingJobs.delete(job.jobId);
    renderPendingUploads();
    try {
      await media?.discardVideo?.(job.jobId);
      if (!signal.aborted && active()) setStatus('Video upload canceled.');
    } catch (error) {
      if (!signal.aborted && active()) showError(error.message);
    }
  }

  async function stageAndCommitVideo(file, {mode = 'add', targetId = null, timestamp = null, parentCommentId = null} = {}) {
    if (!active() || signal.aborted) return false;
    if (!media?.saveVideo) throw new Error('Video upload storage is unavailable.');
    showError('');
    setStatus('Saving video locally…');
    const saved = await media.saveVideo(file, {
      kind: 'reference',
      filename: file.name || 'instruction-video.webm'
    });
    if (signal.aborted || !active()) return false;
    const job = {
      jobId: saved.job_id,
      localAssetId: saved.id,
      commentId: newId(),
      mode,
      targetId,
      filename: file.name || 'Instruction video',
      timestamp,
      parentCommentId,
      status: 'uploading',
      error: null
    };
    pendingJobs.set(job.jobId, job);
    renderPendingUploads();
    setStatus('Video saved locally. Uploading in background…');
    void finalizeJob(job);
    return true;
  }

  function startRecording() {
    if (!active() || signal.aborted || recording || saving) return;
    showError('');
    const selected = selectedId ? currentInstruction(selectedId) : null;
    const {timestamp, parentCommentId} = capturePlayerTimestamp(player, selected);
    const labels = composerModeLabels({isStudyMaterial: true, hasVideo: timestamp != null});
    recording = true;
    void Promise.resolve(recordVideo({
      title: labels.recordTitle,
      onSubmit: file => stageAndCommitVideo(file, {mode: 'add', timestamp, parentCommentId}),
      onError: error => {
        if (!signal.aborted && active()) showError(error?.message || String(error));
      },
      onClose: () => {
        recording = false;
      }
    })).catch(error => {
      recording = false;
      if (!signal.aborted && active()) showError(error?.message || String(error));
    });
  }

  function startUpload(mode = 'add', targetId = null) {
    if (!active() || signal.aborted || saving || !fileInput) return;
    showError('');
    const selected = selectedId ? currentInstruction(selectedId) : null;
    const {timestamp, parentCommentId} = mode === 'add'
      ? capturePlayerTimestamp(player, selected)
      : {timestamp: null, parentCommentId: null};
    pendingFileMode = {mode, targetId, timestamp, parentCommentId};
    fileInput.click?.();
  }

  function bindEvents() {
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      const modeInfo = pendingFileMode || {mode: 'add'};
      pendingFileMode = null;
      if (!file || signal.aborted || !active()) return;
      if (!isAuthoringVideoFile(file)) {
        showError('Choose a video file.');
        return;
      }
      const labels = composerModeLabels({isStudyMaterial: true, hasVideo: modeInfo.timestamp != null});
      previewDialog = openVideoPreview({
        file,
        title: modeInfo.mode === 'replace' ? 'Replace instruction video' : labels.previewTitle,
        onUse: () => stageAndCommitVideo(file, modeInfo),
        isUploader: true
      });
      previewDialog?.addEventListener?.('close', () => { previewDialog = null; }, {once: true});
    }, {signal});
    editBtn?.addEventListener?.('click', openEditTextEditor, {signal});
    replaceVideoBtn?.addEventListener?.('click', () => { if (selectedId) startUpload('replace', selectedId); }, {signal});
    deleteBtn?.addEventListener?.('click', () => { void deleteSelectedInstruction(); }, {signal});
    saveBtn?.addEventListener?.('click', () => { void saveEditorDraft(); }, {signal});
    retryBtn?.addEventListener?.('click', () => { void saveEditorDraft(); }, {signal});
    cancelBtn?.addEventListener?.('click', closeEditor, {signal});
    clearTimestampBtn?.addEventListener?.('click', () => {
      if (!editorMode) return;
      editorMode.timestamp = null;
      editorMode.parentCommentId = null;
      syncEditorTimestampUi();
    }, {signal});
    signal.addEventListener('abort', handleAbort, {once: true});
  }

  function handleAbort() {
    root.querySelector('.unit-markers')?.replaceChildren?.();
    closeEditor();
    assessmentQuiz.reset();
    clearPlayer();
    if (viewer) viewer.hidden = true;
    viewerBody?.replaceChildren?.();
    if (pendingSection) pendingSection.hidden = true;
    pendingList?.replaceChildren?.();
    // Preserve queued uploads in mediaSession on exit; clear only view-local references.
    pendingJobs.clear();
    previewDialog?.close?.();
    previewDialog = null;
    if (recording && typeof document !== 'undefined') {
      for (const dialog of document.querySelectorAll('dialog.unified-record-dialog[open]')) if (dialog instanceof HTMLDialogElement) dialog.close();
    }
    recording = false;
    saving = false;
  }

  player?.addEventListener?.('durationchange', refreshMarkers, {signal});
  bindEvents();
  if (player) player.hidden = true;
  assessmentQuiz.refresh(currentItem);

  return {
    pendingWork: () => ({
      recording,
      saving: Boolean(saving || assessmentQuiz.isSaving()),
      dirty: Boolean(dirty || previewDialog?.open || commentEditor?.hasPending?.() || assessmentQuiz.isDirty())
    }),
    actions: {
      text: openAddTextEditor,
      record: startRecording,
      upload: () => startUpload('add', null),
      select: ({id, initial}) => {
        if (!active() || signal.aborted) return;
        selectedId = id;
        showError('');
        renderSelectedViewer(initial);
      }
    }
  };
}
