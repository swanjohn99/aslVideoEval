import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer} from './media-session.js';
import {videoDialogStyle} from './video-dialog-theme.js';

// Recording and feedback playback share one popup style.
let videoDialogCount = 0;
function createVideoDialog(title) {
  const dialog = document.createElement('dialog');
  dialog.className = 'student-record-dialog';
  dialog.style.cssText = videoDialogStyle;
  const heading = document.createElement('h2');
  heading.id = 'video-popup-heading-' + (++videoDialogCount);
  heading.textContent = title;
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.append(heading);
  return dialog;
}

// Preview an uploaded file locally, or play an authorized comment attachment.
export function openVideoPopup({file, src, assetId, storage, title = 'Video feedback', onUse, isUploader = false}) {
  const dialog = createVideoDialog(title);
  if (onUse) dialog.dataset.pendingWork = '1';
  const video = document.createElement('video');
  video.controls = true; video.playsInline = true; video.preload = 'metadata';
  video.style.cssText = 'width:100%;max-height:55vh;background:#111;border-radius:8px';
  const localUrl = file ? URL.createObjectURL(file) : null;
  if (localUrl || src) video.src = localUrl || src;
  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
  if (onUse) {
    const use = document.createElement('button');
    use.type = 'button'; use.className = 'primary'; use.textContent = 'Use video';
    use.setAttribute('data-testid', 'accept-video-preview');
    use.onclick = async () => {
      use.disabled = true;
      try {await onUse(file); dialog.close();}
      catch (error) {use.disabled = false; use.textContent = error.message || 'Try again';}
    };
    controls.append(use);
  }
  const close = document.createElement('button');
  close.type = 'button'; close.textContent = onUse ? 'Cancel' : 'Close';
  close.setAttribute('data-testid', 'close-video-preview');
  close.onclick = () => dialog.close();
  controls.append(close);
  dialog.addEventListener('close', () => {
    clearMediaPlayer(video);
    video.pause(); video.removeAttribute('src'); video.load();
    if (localUrl) URL.revokeObjectURL(localUrl);
    dialog.remove();
  }, {once: true});
  dialog.append(video, controls);
  attachPlaybackSpeedControls(video);
  document.body.append(dialog);
  if (!localUrl && !src && assetId && storage?.bindPlayer) {
    // The player must be in the DOM before a deferred Play button is added.
    void storage.bindPlayer(video, assetId, {automatic:true,onError:error => {
      if (dialog.isConnected) video.insertAdjacentText('afterend', 'Video unavailable: ' + error.message);
    }});
  }
  dialog.showModal();
  return dialog;
}

// Camera recording is shared across all destinations.
export {recordCameraVideo as recordStudentSubmission} from './unified-recorder.js';
