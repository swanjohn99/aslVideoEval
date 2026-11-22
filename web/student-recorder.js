import {clearMediaPlayer} from './media-session.js';
import {createUploaderPlayerActions,updateUploaderPlayerActions,checkPlayerReplacementLock} from './uploader-player-actions.js';
import {studioConnectivity} from './studio-connectivity.js';

// Recording and feedback playback share one popup style.
function createVideoDialog(title) {
  const dialog = document.createElement('dialog');
  dialog.className = 'student-record-dialog';
  dialog.style.cssText = 'max-width:min(92vw,760px);width:100%;border:1px solid #aaa;border-radius:14px;padding:22px;background:var(--surface,#fff);color:var(--text,#222)';
  const heading = document.createElement('h2'); heading.textContent = title;
  dialog.append(heading);
  return dialog;
}

// Preview an uploaded file locally, or play an authorized comment attachment.
export function openVideoPopup({file, src, assetId, storage, title = 'Video feedback', onUse, isUploader = false}) {
  const dialog = createVideoDialog(title);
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
    use.onclick = async () => {
      use.disabled = true;
      try {await onUse(file); dialog.close();}
      catch (error) {use.disabled = false; use.textContent = error.message || 'Try again';}
    };
    controls.append(use);
  }
  const close = document.createElement('button');
  close.type = 'button'; close.textContent = onUse ? 'Cancel' : 'Close';
  close.onclick = () => dialog.close();
  controls.append(close);
  dialog.addEventListener('close', () => {
    clearMediaPlayer(video);
    video.pause(); video.removeAttribute('src'); video.load();
    if (localUrl) URL.revokeObjectURL(localUrl);
    dialog.remove();
  }, {once: true});
  const uploaderActions = createUploaderPlayerActions({
    checkReplacementLock: destination => checkPlayerReplacementLock(
      path => storage.request(path,{method:'GET'}),destination),
    isOffline: () => studioConnectivity.isOffline()
  });
  updateUploaderPlayerActions(uploaderActions, {
    isUploader,hasVideo:!!(file || src || assetId),
    destination:storage?.mode === 'cloudflare' && assetId && !String(assetId).startsWith('local:')
      ? {kind:'asset',resourceId:String(assetId)} : null,
  });
  dialog.append(video, uploaderActions, controls);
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
