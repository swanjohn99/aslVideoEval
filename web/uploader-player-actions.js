// Shared, presentation-only uploader toolbar for video players.
//
// Record/Upload/Download are intentionally not wired here. The separate
// lifecycle PR will supply their actions and the closed state. Consumers must
// decide whether the current viewer is the uploader; do not use this toolbar
// as an authorization check.
export const DEFAULT_CLOSED_TOOLTIP = 'Re-recording or re-uploading is no longer allowed.';

export function createUploaderPlayerActions({closedTooltip} = {}) {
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
  closed.title = DEFAULT_CLOSED_TOOLTIP;
  closed.textContent = 'Record/upload closed';
  actions.append(closed);
  updateUploaderPlayerActions(actions, {isUploader: false, closedTooltip});
  return actions;
}

// Pass closedTooltip to override the default for an interface. Omit it to
// preserve the current tooltip; pass null or an empty string to reset to
// the generic default. The closed state itself always comes from the caller.
export function updateUploaderPlayerActions(actions, {
  isUploader = false, closed = false, hasVideo = true, closedTooltip
} = {}) {
  if (!actions) return;
  actions.hidden = !isUploader;
  for (const button of actions.querySelectorAll('[data-uploader-action]')) {
    button.hidden = button.dataset.uploaderAction === 'download' ? !hasVideo : closed;
  }
  const closedLabel = actions.querySelector('[data-uploader-closed]');
  if (closedTooltip !== undefined) {
    closedLabel.title = typeof closedTooltip === 'string' && closedTooltip.trim()
      ? closedTooltip : DEFAULT_CLOSED_TOOLTIP;
  }
  closedLabel.hidden = !closed;
}
