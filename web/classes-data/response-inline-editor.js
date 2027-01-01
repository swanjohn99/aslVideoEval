// Inline feedback editor mounted directly inside Feedback Library cards.
// Reuses the shared rich-text editor, video recorder, playback speed controls,
// and local-first video staging without introducing any Studio authoring route.
import {button, el} from './views/controls.js';
import {attachPlaybackSpeedControls} from '../playback-speed.js';
import {probeVideo} from '../cloudflare-storage.js';
import {recordStudentSubmission} from '../student-recorder.js';
import {
  createTeachingDescriptionEditor,
  hasTeachingDescription,
  renderTeachingDescription
} from '../teaching-description.js';
import {stageLibraryVideoLocally} from '../teaching-library-transfer.js';

const MAX_VIDEO_BYTES = 2 * 1024 ** 3;
const FORMAT_CONTROLS = [
  ['bold', 'Bold', 'B', 'strong'],
  ['italic', 'Italic', 'I', 'em'],
  ['underline', 'Underline', 'U', 'u'],
  ['insertUnorderedList', 'Bullet list', '• List', null],
  ['insertOrderedList', 'Numbered list', '1. List', null]
];

function snapshotDraft(draft) {
  return JSON.stringify({
    title: String(draft.title || '').trim(),
    description: Array.isArray(draft.description) ? draft.description : [],
    asset_id: draft.asset_id || null
  });
}

function buildFormattingToolbar() {
  const toolbar = el('div', 'teaching-library-formatting');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Description formatting');
  const formatButtons = [];
  for (const [cmd, title, label, tag] of FORMAT_CONTROLS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.title = title;
    btn.dataset.responseFormat = cmd;
    if (tag) {
      const inner = document.createElement(tag);
      inner.textContent = label;
      btn.append(inner);
    } else {
      btn.textContent = label;
    }
    toolbar.append(btn);
    formatButtons.push(btn);
  }
  const imageBtn = button('Insert image', () => {}, 'secondary');
  const imageInput = el('input');
  imageInput.type = 'file';
  imageInput.accept = 'image/*';
  imageInput.multiple = true;
  imageInput.hidden = true;
  toolbar.append(imageBtn, imageInput);
  return {toolbar, formatButtons, imageBtn, imageInput};
}

async function validateAndStageVideo(storage, file) {
  if (!file || !file.size || file.size > MAX_VIDEO_BYTES) {
    throw new Error('Choose a video up to 2 GB.');
  }
  const media = await probeVideo(file);
  if (!(media.duration > 0 && media.width > 0 && media.height > 0)) {
    throw new Error('The video must contain usable media.');
  }
  return stageLibraryVideoLocally(storage, file);
}

/** @param {any} options */
function buildResponseEditorDom({entry, draft, readOnly}) {
  const panel = el('article', 'teaching-library-preview-panel response-inline-editor');
  panel.setAttribute('aria-label', readOnly ? 'Feedback entry preview' : 'Feedback entry editor');
  panel.dataset.testid = 'response-inline-editor';
  panel.dataset.entryId = entry && entry.id ? entry.id : '__new__';

  const body = el('div', 'library-editor-body');

  const titleWrap = el('div', 'response-editor-title-row');
  const titleLabel = el('label', '', 'Title');
  const titleInput = el('input');
  titleInput.type = 'text';
  titleInput.maxLength = 200;
  titleInput.autocomplete = 'off';
  titleInput.placeholder = 'Enter a feedback title';
  titleInput.value = draft.title;
  titleInput.disabled = readOnly;
  titleInput.dataset.testid = 'response-editor-title';
  titleLabel.append(titleInput);
  titleWrap.append(titleLabel);

  const layout = el('div', 'teaching-library-preview-layout');

  // Description section
  const descSection = el('div', 'teaching-library-description-section');
  const descLabel = el('label', '', 'Feedback text (rich text, inline images)');
  const {toolbar, formatButtons, imageBtn, imageInput} = buildFormattingToolbar();
  const descBox = el('div', 'teaching-library-description-editor');
  descBox.setAttribute('role', 'textbox');
  descBox.setAttribute('aria-multiline', 'true');
  descBox.dataset.placeholder = 'Write feedback text, notes, or add images…';
  descBox.dataset.testid = 'response-editor-description';
  descBox.contentEditable = readOnly ? 'false' : 'true';
  const descNote = el('p', 'form-note teaching-description-note',
    'Optional if there is a video. Supported: formatted text, lists, up to six inline images, and downloadable files (up to 50 MB each).');
  if (readOnly) toolbar.hidden = true;
  descSection.append(descLabel, toolbar, descBox, descNote);

  // Video section
  const playerArea = el('div', 'teaching-library-player-area');
  const videoLabel = el('label', '', 'Feedback video');
  const video = document.createElement('video');
  video.playsInline = true;
  video.controls = true;
  video.preload = 'none';
  attachPlaybackSpeedControls(video);
  const emptyPreview = el('p', 'library-empty-video', 'No video attached');
  const videoActions = el('div', 'library-video-actions');
  const recordBtn = button('Record video', () => {}, 'secondary');
  recordBtn.dataset.testid = 'response-editor-record';
  const uploadBtn = button('Upload video', () => {}, 'secondary');
  uploadBtn.dataset.testid = 'response-editor-upload';
  const uploadInput = el('input');
  uploadInput.type = 'file';
  uploadInput.accept = 'video/*';
  uploadInput.hidden = true;
  const removeVideoBtn = button('Remove video', () => {}, 'secondary');
  removeVideoBtn.dataset.testid = 'response-editor-remove-video';
  if (!readOnly) videoActions.append(recordBtn, uploadBtn, removeVideoBtn, uploadInput);
  playerArea.append(videoLabel, video, emptyPreview, videoActions);

  layout.append(descSection, playerArea);

  const errorEl = el('p', 'teaching-library-error');
  errorEl.setAttribute('role', 'alert');
  errorEl.hidden = true;

  const tools = el('div', 'teaching-library-tools');
  const cancelBtn = button(readOnly ? 'Close' : 'Cancel', () => {}, 'secondary');
  cancelBtn.dataset.testid = 'response-editor-cancel';
  const saveBtn = button('Save', () => {}, 'primary');
  saveBtn.dataset.testid = 'response-editor-save';
  saveBtn.hidden = readOnly;
  tools.append(cancelBtn, saveBtn);

  body.append(titleWrap, layout, errorEl, tools);
  panel.append(body);

  return {
    panel, titleInput, formatButtons, imageBtn, imageInput, descBox,
    video, emptyPreview, recordBtn, uploadBtn, uploadInput, removeVideoBtn,
    errorEl, cancelBtn, saveBtn
  };
}

function buildValidatedResponsePayload(draft, descEditor, setError) {
  const pending = descEditor && descEditor.hasPending && descEditor.hasPending();
  if (pending || (descEditor && !descEditor.flush())) {
    setError('Files are still being prepared. Finish preparation before saving.');
    return null;
  }
  if (descEditor) {
    try {
      draft.description = descEditor.get();
    } catch (err) {
      setError(err.message);
      return null;
    }
  }
  const cleanTitle = draft.title.trim();
  if (!cleanTitle || cleanTitle.length > 200) {
    setError('Enter a title of at most 200 characters.');
    return null;
  }
  if (!hasTeachingDescription(draft.description) && !draft.asset_id) {
    setError('Add feedback text or a video before saving.');
    return null;
  }
  const payload = {
    title: cleanTitle,
    description: draft.description,
    asset_id: draft.asset_id || null
  };
  if (draft.video_replaced_at !== undefined) payload.video_replaced_at = draft.video_replaced_at;
  return payload;
}

/**
 * @param {{
 *   entry?: any,
 *   storage?: any,
 *   readOnly?: boolean,
 *   isNew?: boolean,
 *   onSave?: ((fields: any) => Promise<void>) | null,
 *   onCancel?: (() => void) | null,
 *   onNotify?: (message: string, isError?: boolean) => void
 * }} options
 */
export function createResponseInlineEditor({
  entry = null,
  storage = null,
  readOnly = false,
  isNew = false,
  onSave = null,
  onCancel = null,
  onNotify = (_message, _isError) => { void _message; void _isError; }
}) {
  readOnly = readOnly || !onSave;
  const entryKey = entry && entry.id ? entry.id : 'new-response-' + crypto.randomUUID();
  const draft = responseDraft(entry);
  const initialSnapshot = isNew ? '' : snapshotDraft(draft);
  let saving = false;
  let disposed = false;
  let previewToken = 0;

  const {
    panel, titleInput, formatButtons, imageBtn, imageInput, descBox,
    video, emptyPreview, recordBtn, uploadBtn, uploadInput, removeVideoBtn,
    errorEl, cancelBtn, saveBtn
  } = buildResponseEditorDom({entry, draft, readOnly});

  const setError = msg => {
    errorEl.textContent = msg || '';
    errorEl.hidden = !msg;
  };

  let descEditor = null;
  if (readOnly) {
    renderTeachingDescription(descBox, draft.description, /** @type {any} */ ({fallback: 'No written feedback.', storage, notify: onNotify}));
  } else {
    descEditor = createTeachingDescriptionEditor({
      editor: descBox,
      storage,
      imageInput,
      toolbar: {
        formatButtons,
        commandFor: btn => btn.dataset.responseFormat,
        imageButton: imageBtn,
        canEdit: () => !readOnly && !saving && !disposed
      },
      notify: onNotify,
      onPendingChange: () => updateButtons(),
      onChange: (id, nextDesc) => {
        if (id !== entryKey) return;
        draft.description = nextDesc;
        updateButtons();
      }
    });
    descEditor.select(entryKey, draft.description);
    descBox.addEventListener('input', () => {
      if (saving || descEditor.hasPending()) {
        updateButtons();
        return;
      }
      try {
        draft.description = descEditor.get();
        setError('');
      } catch (err) {
        setError(err.message);
      }
      updateButtons();
    });
  }

  const isDirty = () => !readOnly && snapshotDraft(draft) !== initialSnapshot;

  function updateVideoUi() {
    const hasVideo = Boolean(draft.asset_id);
    video.hidden = !hasVideo;
    emptyPreview.hidden = hasVideo;
    removeVideoBtn.hidden = readOnly || !hasVideo;
    removeVideoBtn.disabled = saving;
    recordBtn.disabled = saving || !storage;
    uploadBtn.disabled = saving || !storage;
  }

  async function loadVideoPreview(assetId) {
    const token = ++previewToken;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (!assetId || !storage?.cachedPlaybackUrl) return;
    try {
      const url = await storage.cachedPlaybackUrl(assetId);
      if (disposed || token !== previewToken) return;
      video.src = url;
      video.load();
    } catch (err) {
      if (!disposed && token === previewToken) {
        onNotify('Video preview unavailable: ' + (err?.message || err), true);
      }
    }
  }

  function updateButtons() {
    const titleOk = Boolean(draft.title.trim()) && draft.title.trim().length <= 200;
    const hasContent = hasTeachingDescription(draft.description) || Boolean(draft.asset_id);
    const pendingPrep = Boolean(descEditor?.hasPending?.());
    titleInput.disabled = readOnly || saving;
    saveBtn.disabled = readOnly || saving || pendingPrep || !titleOk || !hasContent || (!isNew && !isDirty());
    cancelBtn.disabled = saving;
    updateVideoUi();
  }

  async function attachVideoFile(file) {
    if (readOnly || saving || disposed) return;
    saving = true;
    setError('');
    updateButtons();
    try {
      const staged = await validateAndStageVideo(storage, file);
      if (disposed) return;
      draft.asset_id = staged.asset_id;
      draft.video_replaced_at = Date.now();
      await loadVideoPreview(draft.asset_id);
      onNotify('Video attached locally. Save to store in Feedback Library.');
    } catch (err) {
      setError(err?.message || 'Unable to attach video.');
    } finally {
      saving = false;
      if (!disposed) updateButtons();
    }
  }

  titleInput.addEventListener('input', () => {
    draft.title = titleInput.value;
    setError('');
    updateButtons();
  });

  recordBtn.addEventListener('click', () => {
    if (readOnly || saving || !storage) return;
    void recordStudentSubmission({
      title: 'Record a reusable teacher feedback video',
      onSubmit: file => attachVideoFile(file),
      onError: err => setError(err?.message || 'Recording failed.')
    });
  });

  uploadBtn.addEventListener('click', () => {
    if (!readOnly && !saving && storage) uploadInput.click();
  });

  uploadInput.addEventListener('change', () => {
    const file = uploadInput.files?.[0] || null;
    uploadInput.value = '';
    if (file) void attachVideoFile(file);
  });

  removeVideoBtn.addEventListener('click', () => {
    if (readOnly || saving) return;
    draft.asset_id = null;
    draft.video_replaced_at = Date.now();
    previewToken++;
    video.pause();
    video.removeAttribute('src');
    video.load();
    updateButtons();
  });

  cancelBtn.addEventListener('click', () => {
    if (saving) return;
    if (isDirty() && !confirm('Discard unsaved feedback changes?')) return;
    onCancel?.();
  });

  saveBtn.addEventListener('click', async () => {
    if (readOnly || !onSave || saving) return;
    const payload = buildValidatedResponsePayload(draft, descEditor, setError);
    if (!payload) return;
    saving = true;
    setError('');
    updateButtons();
    try {
      await onSave(payload);
    } catch (err) {
      setError((err && err.message) || 'Unable to save feedback entry.');
    } finally {
      saving = false;
      if (!disposed) updateButtons();
    }
  });

  updateButtons();
  if (draft.asset_id) void loadVideoPreview(draft.asset_id);

  return {
    entryId: entry && entry.id ? entry.id : '__new__',
    element: panel,
    isDirty,
    focusTitle: () => titleInput.focus({preventScroll: true}),
    dispose() {
      disposed = true;
      previewToken++;
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  };
}

function responseDraft(entry) {
  const draft = {
    title: String(entry?.title || ''),
    description: Array.isArray(entry?.description) ? structuredClone(entry.description) : [],
    asset_id: entry?.asset_id || null,
    video_replaced_at: entry?.video_replaced_at ?? undefined
  };
  return draft;
}
