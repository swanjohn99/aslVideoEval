import {composerModeLabels} from './studio-composer-labels.js';
import {createCommentEditor, ensureCommentAttachmentsReady, renderCommentRichText} from './studio-comment-rich-text.js';
import {authoringInstructionRows, authoringItemInstructions} from './studio-authoring-instructions.js';
import {
  buildAddInstructionPatch,
  buildDeleteInstructionPatch,
  buildEditInstructionPatch,
  canDeleteInstruction,
  canEditInstruction,
  canReplaceInstructionVideo,
  finalizeAuthoringVideoJob,
  formatAuthoringTimestamp,
  isAuthoringVideoFile
} from './studio-authoring-mutations.js';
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
  };
  const currentInstructions = () => authoringItemInstructions(currentItem);
  const currentInstruction = id => currentInstructions().find(entry => entry.id === id) || null;
  const currentRows = () => authoringInstructionRows(currentInstructions());

  function updateListHighlight() {
    if (!list?.querySelectorAll) return;
    for (const button of list.querySelectorAll('[data-authoring-select]')) {
      const isSelected = Boolean(selectedId && button.dataset.authoringId === selectedId);
      button.setAttribute('aria-current', isSelected ? 'true' : 'false');
      button.closest?.('li')?.classList?.toggle('is-selected', isSelected);
    }
  }

  function bindSelectedPlayer(instruction) {
    if (!instruction.asset_id || !player) {
      clearPlayer();
      return;
    }
    player.hidden = false;
    if (!media?.bindPlayer) return;
    const expectedId = instruction.id;
    const reportPlaybackError = error => {
      if (!signal.aborted && active() && selectedId === expectedId) showError(error.message);
    };
    void media.bindPlayer(player, instruction.asset_id, {
      userInitiated: true,
      onError: reportPlaybackError
    }).catch(reportPlaybackError);
  }

  function renderSelectedViewer() {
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
      const formatted = formatAuthoringTimestamp(instruction.timestamp);
      viewerTimestamp.textContent = formatted ? `At ${formatted}` : '';
      viewerTimestamp.hidden = !formatted;
    }
    if (viewerBody && (editor.renderRichText || typeof document !== 'undefined')) {
      renderRichText(viewerBody, instruction, {storage: media, onError: showError});
    }
    if (editBtn) editBtn.hidden = !canEditInstruction(instruction);
    if (replaceVideoBtn) replaceVideoBtn.hidden = !canReplaceInstructionVideo(instruction);
    if (deleteBtn) deleteBtn.hidden = !canDeleteInstruction(instruction, {canDelete: canDelete()});
    bindSelectedPlayer(instruction);
    updateListHighlight();
  }

  function refreshFromItem(nextItem, {selectId = selectedId} = {}) {
    currentItem = nextItem || getItem();
    const rows = currentRows();
    renderList(rows);
    selectedId = selectId && currentInstruction(selectId) ? selectId : null;
    renderSelectedViewer();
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
    if (editorBox) editorBox.hidden = true;
    if (retryBtn) retryBtn.hidden = true;
    showError('');
  }

  function openAddTextEditor() {
    if (!active() || saving) return;
    showError('');
    const selected = selectedId ? currentInstruction(selectedId) : null;
    const {timestamp, parentCommentId} = capturePlayerTimestamp(player, selected);
    const labels = composerModeLabels({isStudyMaterial: true, hasVideo: timestamp != null});
    editorMode = {kind: 'add', commentId: newId(), timestamp, parentCommentId};
    if (editorHeading) editorHeading.textContent = labels.heading;
    syncEditorTimestampUi();
    const ce = ensureCommentEditor();
    ce?.set?.({});
    dirty = false;
    if (retryBtn) retryBtn.hidden = true;
    if (editorBox) editorBox.hidden = false;
    ce?.editor?.focus?.();
  }

  function openEditTextEditor() {
    if (!active() || saving || !selectedId) return;
    const instruction = currentInstruction(selectedId);
    if (!canEditInstruction(instruction)) return;
    showError('');
    editorMode = {kind: 'edit', targetId: instruction.id, timestamp: instruction.timestamp ?? null};
    if (editorHeading) editorHeading.textContent = 'Edit instruction';
    if (editorTimestamp) editorTimestamp.hidden = true;
    if (clearTimestampBtn) clearTimestampBtn.hidden = true;
    const ce = ensureCommentEditor();
    ce?.set?.(instruction);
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
    if (media?.mediaSession) await ensureCommentAttachmentsReady(media, value.rich_text);
    if (signal.aborted || !active()) return null;
    const latest = getItem();
    const built = buildDraftPatch(mode, latest, value);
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
    if (!canDeleteInstruction(instruction, {canDelete: canDelete()})) return;
    showError('');
    setEditorBusy(true);
    setStatus('Deleting instruction…');
    try {
      const built = buildDeleteInstructionPatch(getItem(), targetId, {canDelete: canDelete()});
      const updated = (await editor.savePatch(built.patch, {signal, active})) || getItem();
      if (signal.aborted || !active()) return;
      if (editorMode?.targetId === targetId) closeEditor();
      refreshFromItem(updated, {selectId: null});
      setStatus('Instruction deleted.');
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
    closeEditor();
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
      for (const dialog of document.querySelectorAll('dialog.unified-record-dialog[open]')) dialog.close();
    }
    recording = false;
    saving = false;
  }

  bindEvents();

  return {
    pendingWork: () => ({
      recording,
      saving,
      dirty: Boolean(dirty || previewDialog?.open || commentEditor?.hasPending?.())
    }),
    actions: {
      text: openAddTextEditor,
      record: startRecording,
      upload: () => startUpload('add', null),
      select: ({id}) => {
        if (!active() || signal.aborted) return;
        selectedId = id;
        showError('');
        renderSelectedViewer();
      }
    }
  };
}
