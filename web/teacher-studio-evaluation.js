// Shared sliding evaluation/timed-instruction panel over canonical Annotation records.
// Preserves the approved #feedback-panel markup, studio-evaluation-* IDs, and playback handoff.
// Teacher Feedback Library integration is explicitly deferred (controls preserved and disabled).
import {uid, DEFAULT_KEYS} from './core.js';
import {clearMediaPlayer} from './media-session.js';
import {createFeedbackHandoff} from './feedback-handoff.js';
import {recordStudentSubmission} from './student-recorder.js';
import {
  commentDisplayText,
  convertMsToSeconds,
  convertSecondsToMs,
  createRichTextParagraph,
  hasMeaningfulAnnotation,
  hasPublicAnnotationContent
} from '../shared/classes-data/studio-records.js';
import {createTimedMarkerPlayback, renderTimedMarkers} from './studio-timed-markers.js';

export {renderTimedMarkers as renderEvaluationMarkers};

import {FEEDBACK_LIBRARY_DEFERRED_REASON} from './studio-workspace-responses.js';

function makeDraftAnnotation({owner, authorId, purpose, videoInstanceId, timestampMs}) {
  const now = Date.now();
  return {
    id: uid(),
    owner: structuredClone(owner),
    authorId: authorId || 'teacher',
    authorRole: 'teacher',
    purpose,
    videoInstanceId,
    timestampMs,
    content: {richText: [], videos: []},
    status: 'draft',
    createdAt: now,
    updatedAt: now
  };
}

export function mountTeacherEvaluation(root, {
  player,
  storage,
  notify,
  getShortcuts = () => DEFAULT_KEYS,
  allowAuthoring = true
}) {
  const source = root.ownerDocument.getElementById('feedback-panel');
  if (!source) return null;
  const panel = source.cloneNode(true);
  // Navigation temporarily makes the source inert; the mounted panel must not inherit that lock.
  panel.removeAttribute('inert');
  const fields = new Map([...panel.querySelectorAll('[id]')].map(node => [node.id, node]));
  for (const [id, node] of fields) node.id = 'studio-evaluation-' + id;
  for (const label of panel.querySelectorAll('label[for]')) label.htmlFor = 'studio-evaluation-' + label.htmlFor;
  panel.id = 'studio-evaluation-panel';
  panel.className = 'studio-evaluation-panel feedback-panel';
  panel.setAttribute('aria-label', 'Evaluation');
  panel.hidden = true;
  root.querySelector('.unit-comments').append(panel);

  const $ = id => fields.get(id);
  const preview = $('feedback-clip-video');
  $('feedback-resize-handle').remove();
  $('close-feedback').hidden = false;
  $('feedback-start').closest('.feedback-timestamp').classList.add('studio-evaluation-time');
  for (const id of ['feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview']) $(id).hidden = false;
  $('private-note').closest('details').hidden = false;
  for (const id of ['feedback-start', 'feedback-note', 'private-note']) $(id).readOnly = false;
  for (const id of ['editor-record', 'editor-upload', 'remove-feedback', 'done-feedback']) $(id).disabled = false;
  $('attached-clips').replaceChildren();
  $('feedback-note-display').hidden = true;
  $('published-feedback-text').hidden = true;

  // Teacher Feedback Library controls preserved in UI template but disabled (deferred).
  for (const libId of ['editor-library', 'feedback-save-library']) {
    const btn = $(libId);
    if (btn) {
      btn.disabled = true;
      btn.title = FEEDBACK_LIBRARY_DEFERRED_REASON;
    }
  }

  const status = root.ownerDocument.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  $('close-feedback').after(status);
  const report = (message, error = false) => {
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle('error', error);
    notify(message, error);
  };

  const list = root.querySelector('[data-evaluation-markers]');
  const publish = root.ownerDocument.createElement('button');
  publish.type = 'button';
  publish.className = 'primary small';
  publish.textContent = 'Publish';
  publish.setAttribute('data-testid', 'publish-evaluation');
  $('done-feedback').after(publish);

  const file = root.ownerDocument.createElement('input');
  file.type = 'file';
  file.accept = 'video/*,.mov,.mkv,.avi';
  file.hidden = true;
  panel.prepend(file);

  let recording = false;
  let removeClipButton = null;
  let uploadTarget = null;
  let context = null;
  let item = null;
  let busy = false;
  let original = '';
  let destroyed = false;
  let renderedEditable = null;
  const pending = new Map();
  let activeOperation = null;

  const handoff = createFeedbackHandoff({
    main: player,
    feedback: preview,
    resolveSource: id => storage.cachedPlaybackUrl(id),
    onReady: () => {
      preview.hidden = false;
      $('feedback-clip-empty').hidden = true;
    },
    onError: message => report(message, true)
  });

  const canView = () => Boolean(context?.canView());
  const canEdit = () => Boolean(allowAuthoring && canView() && context.canEdit());
  const canMutate = () => !busy && canEdit();
  const snapshot = () => JSON.stringify(item);
  const changed = () => Boolean(canEdit() && item && snapshot() !== original);
  const hasContent = entry => hasMeaningfulAnnotation(entry, {includePrivate: true});
  const entries = () => [
    ...(context?.entries || []).filter(e => !pending.has(e.id)),
    ...pending.values()
  ].sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));

  function stage() {
    if (!changed()) return;
    if (hasContent(item) || context.entries.some(e => e.id === item.id)) {
      pending.set(item.id, structuredClone(item));
    } else {
      pending.delete(item.id);
    }
  }

  function select(entry, automatic = false) {
    item = structuredClone(entry);
    original = snapshot();
    render(automatic);
  }

  function selectMarker(entry) {
    if (!canView()) return;
    stage();
    playback.clearPaused();
    handoff.cancel();
    player.pause();
    const next = pending.get(entry.id) || entry;
    if (!context.seek(convertMsToSeconds(next.timestampMs))) return;
    panel.hidden = false;
    select(next);
  }

  function timelineEntries() {
    const all = entries();
    const unsaved = new Set(pending.keys());
    if (item && changed()) {
      const index = all.findIndex(e => e.id === item.id);
      if (index >= 0) {
        all[index] = item;
        unsaved.add(item.id);
      } else if (hasContent(item)) {
        all.push(item);
        unsaved.add(item.id);
      }
    }
    return {all, unsaved};
  }

  function renderTimeline() {
    if (!canView()) return;
    const {all, unsaved} = timelineEntries();
    renderTimedMarkers(list, all, {selectedId: item?.id, unsavedIds: unsaved, onSelect: selectMarker});
    playback.syncPausedMarker();
  }

  function updateEditorControls() {
    const locked = !canMutate();
    for (const id of ['feedback-start', 'feedback-note', 'private-note']) $(id).readOnly = locked;
    for (const id of ['editor-upload', 'editor-record', 'done-feedback', 'remove-feedback']) $(id).disabled = locked;
    $('editor-library').disabled = true;
    $('feedback-save-library').disabled = true;
    publish.disabled = locked || !hasPublicAnnotationContent(item);
    if (removeClipButton) removeClipButton.disabled = locked;
  }

  function render(automatic = false) {
    renderTimeline();
    const editable = canEdit();
    renderedEditable = editable;
    $('feedback-clip-edit-controls').hidden = !editable;
    $('feedback-text-editor').hidden = !editable;
    $('published-feedback-text').hidden = editable;
    $('private-note').closest('details').hidden = !allowAuthoring;
    removeClipButton = null;
    updateEditorControls();
    $('no-feedback').hidden = Boolean(item);
    $('feedback-editor').hidden = !item;
    if (!item) {
      clearMediaPlayer(preview);
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      preview.dataset.evaluationAsset = '';
      return;
    }
    const displayNote = commentDisplayText(item);
    $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
    $('feedback-note').value = displayNote;
    $('private-note').value = item.privateNote || '';
    $('published-feedback-note').value = displayNote;
    $('done-feedback').hidden = !editable;
    $('done-feedback').textContent = 'Done';
    $('remove-feedback').hidden = !editable;
    publish.hidden = !editable || item.status === 'published';
    $('feedback-save-library').hidden = !editable;

    const clip = item.content?.videos?.[0] || null;
    const attached = $('attached-clips');
    attached.replaceChildren();
    if (clip) {
      const card = root.ownerDocument.createElement('div');
      card.className = 'attached-clip';
      const title = root.ownerDocument.createElement('div');
      title.className = 'attached-clip-title';
      title.textContent = clip.title || 'Signed feedback';
      const actions = root.ownerDocument.createElement('div');
      actions.className = 'row';
      if (editable) {
        const remove = root.ownerDocument.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove clip';
        removeClipButton = remove;
        remove.disabled = busy;
        remove.onclick = () => {
          if (!canMutate() || !item) return;
          handoff.cancel();
          item.content.videos = [];
          item.updatedAt = Date.now();
          render();
        };
        actions.append(remove);
      }
      card.append(title, actions);
      attached.append(card);
    }

    const asset = clip?.assetId || '';
    if (preview.dataset.evaluationAsset !== asset || (!automatic && asset && !preview.getAttribute('src'))) {
      clearMediaPlayer(preview);
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      preview.dataset.evaluationAsset = asset;
      if (asset && !automatic) {
        void storage.bindPlayer(preview, asset, {userInitiated: true, onError: e => report(e.message, true)});
      }
    }
    preview.hidden = !asset;
    $('feedback-clip-empty').hidden = Boolean(asset) || !editable;
  }

  function hasPendingWork() {
    return busy || changed() || pending.size > 0;
  }

  function create() {
    if (busy || !canEdit()) return;
    stage();
    playback.clearPaused();
    handoff.cancel();
    player.pause();
    panel.hidden = false;
    const at = Math.max(0, Math.min(Number.isFinite(player.duration) ? player.duration : Infinity, player.currentTime || 0));
    select(makeDraftAnnotation({
      owner: context.owner,
      authorId: context.authorId,
      purpose: context.purpose || 'timedFeedback',
      videoInstanceId: context.videoInstanceId,
      timestampMs: convertSecondsToMs(at)
    }));
    requestAnimationFrame(() => $('feedback-note').focus());
  }

  function hide() {
    handoff.cancel();
    playback.clearPaused();
    panel.hidden = true;
    item = null;
    original = '';
    clearMediaPlayer(preview);
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    preview.dataset.evaluationAsset = '';
    renderTimeline();
  }

  function close(force = false) {
    if (!context) return true;
    if (!force && hasPendingWork()) {
      if (busy || !confirm('Discard unsaved feedback?')) return false;
    }
    hide();
    context = null;
    pending.clear();
    activeOperation = null;
    busy = false;
    playback.reset(0);
    list.replaceChildren();
    list.hidden = true;
    return true;
  }

  async function resume() {
    hide();
    try {
      await playback.resume();
    } catch (error) {
      report(error.message, true);
    }
  }

  async function run(action) {
    if (!canMutate() || !item) return;
    const operation = {current: context, target: item};
    busy = true;
    activeOperation = operation;
    updateEditorControls();
    try {
      await action(operation);
    } catch (error) {
      if (!destroyed && context === operation.current) report(error.message, true);
    } finally {
      if (activeOperation === operation) {
        busy = false;
        activeOperation = null;
        if (!destroyed) {
          if (item && renderedEditable !== canEdit()) render();
          else updateEditorControls();
        }
      }
    }
  }

  function persistResultMessage(remove, nextStatus, queued) {
    if (remove) return queued ? 'Removal saved on this device.' : 'Removed.';
    if (nextStatus === 'published') return queued ? 'Saved on this device · Publishing…' : 'Published.';
    return queued ? 'Saved on this device.' : 'Saved as draft.';
  }

  async function persist({current, target}, nextStatus, remove = false) {
    if (!remove && nextStatus === 'published' && !hasPublicAnnotationContent(target)) {
      throw Error('Add public text or a video before publishing.');
    }
    if (!remove && !hasContent(target)) {
      throw Error('Add text, a video, or a private note before saving.');
    }
    const entry = {...structuredClone(target), status: nextStatus, updatedAt: Date.now()};
    report(remove ? 'Removing…' : 'Saving…');
    const saveResult = await current.save(entry, remove, current.entries);
    if (destroyed || context !== current || !canView()) return false;
    const savedEntries = Array.isArray(saveResult) ? saveResult : (saveResult?.entries || []);
    const queued = Boolean(!Array.isArray(saveResult) && saveResult?.queued);
    const selectionStayed = item === target;
    pending.delete(entry.id);
    current.entries = savedEntries.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
    if (item?.id !== entry.id) renderTimeline();
    else if (remove) {
      item = null;
      original = '';
      render();
    } else {
      select(entry);
    }
    report(persistResultMessage(remove, nextStatus, queued));
    return selectionStayed;
  }

  async function attachLocalFeedbackVideo({current, target}, chosenFile) {
    if (destroyed || context !== current || !canEdit()) throw Error('The selected video changed or is locked.');
    if (typeof current.acceptVideo !== 'function') throw Error('Video acceptance is unavailable.');
    const result = await current.acceptVideo({file: chosenFile, annotation: structuredClone(target)});
    if (destroyed || context !== current) return;
    const savedAnnotation = result?.annotation;
    if (!savedAnnotation) return;
    pending.delete(savedAnnotation.id);
    if (Array.isArray(result.entries)) {
      current.entries = result.entries.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
    }
    if (item?.id === target.id) {
      select(savedAnnotation);
    } else {
      renderTimeline();
    }
    if (current.purpose === 'timedInstruction') {
      report(globalThis.navigator?.onLine === false
        ? 'Timed instruction video saved on this device.'
        : 'Timed instruction video saved on this device. Synchronizing…');
    } else {
      report(savedAnnotation.status === 'published'
        ? 'Feedback video saved on this device. Synchronizing…'
        : 'Feedback video saved on this device as draft.');
    }
  }

  async function done(operation) {
    if (!canEdit()) throw Error('The selected video changed or is locked.');
    if (!hasContent(item) && !context.entries.some(e => e.id === item.id)) {
      pending.delete(item.id);
      item = null;
      original = '';
    } else if (hasContent(item)) {
      if (changed() || pending.has(item.id) || !context.entries.some(e => e.id === item.id)) {
        const selectionStayed = await persist(operation, item.status === 'published' ? 'published' : 'draft');
        if (!selectionStayed) return;
      }
    } else {
      throw Error('Remove this item to delete its content.');
    }
    if (!destroyed && canEdit()) await resume();
  }

  $('close-feedback').onclick = () => {
    stage();
    hide();
  };

  if (allowAuthoring) {
    $('feedback-start').onchange = () => {
      if (!canMutate() || !item) return;
      const value = Number($('feedback-start').value);
      if (Number.isFinite(value) && value >= 0 && (!Number.isFinite(player.duration) || value <= player.duration)) {
        item.timestampMs = convertSecondsToMs(value);
        item.updatedAt = Date.now();
        renderTimeline();
      } else {
        report('Choose a timestamp within the video.', true);
        $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
      }
    };
    $('feedback-note').oninput = () => {
      if (!canMutate() || !item) return;
      item.content.richText = createRichTextParagraph($('feedback-note').value);
      item.updatedAt = Date.now();
      updateEditorControls();
      renderTimeline();
    };
    $('private-note').oninput = () => {
      if (!canMutate() || !item) return;
      const val = $('private-note').value;
      if (val) item.privateNote = val;
      else delete item.privateNote;
      item.updatedAt = Date.now();
      renderTimeline();
    };
    $('done-feedback').onclick = () => void run(done);
    publish.onclick = () => void run(operation => persist(operation, 'published'));
    $('remove-feedback').onclick = () => {
      if (canMutate() && item && confirm('Remove this item?')) {
        void run(async operation => {
          if (context.entries.some(e => e.id === item.id)) {
            await persist(operation, item.status, true);
          } else {
            pending.delete(item.id);
            item = null;
            original = '';
            render();
          }
        });
      }
    };
    $('editor-upload').onclick = () => {
      if (!canMutate() || !item) return;
      uploadTarget = item;
      file.click();
    };
    file.onchange = () => {
      const chosen = file.files[0];
      const target = uploadTarget;
      file.value = '';
      uploadTarget = null;
      if (chosen && item === target) {
        void run(async operation => {
          report('Preparing feedback video…');
          await attachLocalFeedbackVideo(operation, chosen);
        });
      }
    };
    $('editor-record').onclick = () => {
      void run(async operation => {
        recording = true;
        let recordedLocalFile = null;
        try {
          await new Promise((resolve, reject) => {
            void recordStudentSubmission({
              submitLabel: 'Use video',
              onClose: resolve,
              onSubmit: async recordedFile => {
                recordedFile.recordingSource = 'camera';
                recordedLocalFile = recordedFile;
              }
            }).catch(reject);
          });
        } finally {
          recording = false;
        }
        if (recordedLocalFile) await attachLocalFeedbackVideo(operation, recordedLocalFile);
      });
    };
  }

  const playback = createTimedMarkerPlayback({
    player,
    markerList: list,
    getEntries: () => context?.entries || [],
    getPublishedEntries: () => (context?.entries || []).filter(e => e.status === 'published'),
    isActive: () => canView(),
    isBusy: () => busy || changed() || pending.size > 0,
    onSeekAway: () => handoff.cancel(),
    onHit: hit => {
      const targetSec = convertMsToSeconds(hit.timestampMs);
      if (!context.seek(targetSec)) return false;
      panel.hidden = false;
      select(hit, true);
      const current = context;
      const assetId = hit.content?.videos?.[0]?.assetId || '';
      if (assetId) {
        clearMediaPlayer(preview);
        void handoff.start(assetId, () =>
          context === current && canView() && item?.id === hit.id && player.paused && Math.abs(player.currentTime - targetSec) < 0.15
        );
      } else {
        handoff.cancel();
      }
      return true;
    }
  });

  function shouldIgnoreShortcut(event) {
    return Boolean(
      event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat || !canView() ||
      event.target.closest('input,textarea,select,[contenteditable],dialog') ||
      root.ownerDocument.querySelector('dialog[open]')
    );
  }

  function stepMarker(direction) {
    stage();
    const all = entries();
    if (!all.length) return false;
    const index = all.findIndex(e => e.id === item?.id);
    const entry = all[index < 0 ? (direction < 0 ? all.length - 1 : 0) : (index + direction + all.length) % all.length];
    selectMarker(entry);
    return true;
  }

  function shortcut(event) {
    if (shouldIgnoreShortcut(event)) return;
    const key = event.key.toLowerCase();
    const keys = {...DEFAULT_KEYS, ...getShortcuts()};
    if (canMutate() && key === keys.feedback) {
      event.preventDefault();
      create();
    } else if (canMutate() && !panel.hidden && item && key === keys.record) {
      event.preventDefault();
      $('editor-record').click();
    } else if (key === keys.previous || key === keys.next) {
      if (stepMarker(key === keys.previous ? -1 : 1)) event.preventDefault();
    }
  }

  root.ownerDocument.addEventListener('keydown', shortcut, true);

  if (!allowAuthoring) {
    $('private-note').closest('details').remove();
    $('feedback-clip-edit-controls').remove();
    $('feedback-text-editor').remove();
    $('done-feedback').parentElement.remove();
    file.remove();
  }

  function refreshContext(next) {
    if (!canEdit() && pending.size) {
      pending.clear();
      report('Editing is no longer available.', true);
    }
    const selectedWasSaved = item && context.entries.some(entry => entry.id === item.id);
    Object.assign(context, next);
    if (item && (selectedWasSaved || !canEdit())) {
      const latest = context.entries.find(e => e.id === item.id);
      if (!latest) hide();
      else if (JSON.stringify(latest) !== snapshot()) {
        handoff.cancel();
        select(latest);
      } else if (renderedEditable !== canEdit()) render();
    }
  }

  function activateContext(next) {
    if (context?.key === next.key) {
      if (!canEdit() || (!changed() && !pending.size)) refreshContext(next);
      return true;
    }
    if (!close()) return false;
    context = next;
    playback.syncTime(player.currentTime || 0);
    return true;
  }

  function showEvaluationEntry({createNew, entryId}) {
    stage();
    panel.hidden = false;
    status.textContent = '';
    status.hidden = true;
    if (createNew) {
      if (!canEdit()) return false;
      create();
      return true;
    }
    const all = entries();
    if (all.length) select(all.find(e => e.id === entryId) || all[0]);
    else {
      item = null;
      original = '';
      render();
    }
    return true;
  }

  return {
    panel,
    open(next, {createNew = false, entryId = null, show = true} = {}) {
      if (destroyed || busy || (createNew && (!allowAuthoring || !next.canEdit()))) return false;
      if (!activateContext(next)) return false;
      if (show) return showEvaluationEntry({createNew, entryId});
      renderTimeline();
      return true;
    },
    close,
    hasPendingWork,
    isRecording() { return recording; },
    renderTimeline,
    destroy() {
      destroyed = true;
      close(true);
      handoff.destroy();
      playback.destroy();
      root.ownerDocument.removeEventListener('keydown', shortcut, true);
      panel.remove();
    }
  };
}
