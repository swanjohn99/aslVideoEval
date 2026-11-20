// Shared, presentation-only uploader toolbar for video players.
//
// Record/Upload/Download are intentionally not wired here. The separate
// lifecycle PR will supply their actions and the closed state. Consumers must
// decide whether the current viewer is the uploader; do not use this toolbar
// as an authorization check.
export function createUploaderPlayerActions() {
  const actions = document.createElement('span');
  actions.className = 'video-transfer-actions';
  actions.dataset.uploaderActions = '';
  for (const [action, label] of [['download', 'Download'], ['record', 'Record'], ['upload', 'Upload']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet';
    button.dataset.uploaderAction = action;
    button.textContent = label;
    actions.append(button);
  }
  const closed = document.createElement('span');
  closed.className = 'record-upload-closed';
  closed.dataset.uploaderClosed = '';
  closed.setAttribute('role', 'status');
  closed.title = 'Recording and uploading are closed for this video.';
  closed.textContent = 'Record/upload closed';
  actions.append(closed);
  updateUploaderPlayerActions(actions, {isUploader: false});
  return actions;
}

export function updateUploaderPlayerActions(actions, {isUploader = false, closed = false, hasVideo = true} = {}) {
  if (!actions) return;
  actions.hidden = !isUploader;
  for (const button of actions.querySelectorAll('[data-uploader-action]')) {
    button.hidden = button.dataset.uploaderAction === 'download' ? !hasVideo : closed;
  }
  actions.querySelector('[data-uploader-closed]').hidden = !closed;
}
