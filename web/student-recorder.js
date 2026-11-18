import {clearMediaPlayer} from './media-session.js';
import {createCameraRecorder} from './camera-recorder.js';
import {inspectVideoBlob} from './media-inspection.js';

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
export function openVideoPopup({file, src, assetId, storage, title = 'Video feedback', onUse}) {
  const dialog = createVideoDialog(title);
  const video = document.createElement('video');
  video.controls = true; video.playsInline = true; video.preload = 'metadata';
  video.style.cssText = 'width:100%;max-height:55vh;background:#111;border-radius:8px';
  const localUrl = file ? URL.createObjectURL(file) : null;
  if (localUrl || src) video.src = localUrl || src;
  else if (assetId && storage?.bindPlayer) {
    void storage.bindPlayer(video, assetId, {onError:error => {
      video.insertAdjacentText('afterend', 'Video unavailable: ' + error.message);
    }});
  }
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
  dialog.append(video, controls);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// Camera capture uses the browser's hardware-backed recorder; Mediabunny
// inspects the resulting container before it is accepted for submission.
export async function recordStudentSubmission({onSubmit, onError, title = 'Record assignment video', continuousRecordingOnly = false}) {
  const dialog = createVideoDialog(title);
  const status = document.createElement('p'); status.setAttribute('role','status'); status.textContent = 'Requesting camera access…';
  const preview = document.createElement('video'); preview.autoplay = true; preview.muted = true; preview.playsInline = true;
  preview.style.cssText = 'width:100%;max-height:55vh;background:#111;border-radius:8px';
  const controls = document.createElement('div'); controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
  const makeButton = (label, handler) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.addEventListener('click', handler); controls.append(b); return b;
  };
  let stream = null, url = null, file = null, closed = false, timer = null;
  const stopTracks = () => {stream?.getTracks().forEach(track => track.stop()); stream = null; preview.srcObject = null;};
  const capture = createCameraRecorder({
    onStateChange: state => {
      if (closed) return;
      const active = state === 'recording' || state === 'paused';
      start.textContent = active ? 'Stop' : 'Record';
      start.hidden = !['idle', 'recording', 'paused'].includes(state);
      pause.hidden = !active;
      pause.textContent = continuousRecordingOnly ? 'Pause disabled' : state === 'paused' ? 'Resume' : 'Pause';
      pause.disabled = continuousRecordingOnly || !active;
      if (active) updateStatus();
    },
    onComplete: async blob => {
      clearInterval(timer); timer = null;
      if (closed) return;
      stopTracks();
      try {
        const duration = await inspectVideoBlob(blob, async ({input, track}) => {
          if (!track || !await track.canDecode()) throw new Error('The recorded video cannot be decoded by this browser.');
          const value = await input.computeDuration();
          if (!(value > 0)) throw new Error('The recording is empty.');
          return value;
        });
        const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
        file = new File([blob], 'asl-submission.' + extension, {type:blob.type});
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(file);
        preview.srcObject = null; preview.src = url; preview.muted = false; preview.controls = true;
        status.textContent = 'Recording ready (' + Math.round(duration) + ' seconds). Review it before submitting.';
        start.hidden = pause.hidden = true; retake.hidden = false; submit.hidden = false;
      } catch(e) {status.textContent = e.message; retake.hidden = false; start.hidden = pause.hidden = true; onError?.(e);}
    },
    onError: error => {
      clearInterval(timer); timer = null;
      status.textContent = 'Recording failed: ' + error.message;
      start.hidden = pause.hidden = true; retake.hidden = false;
      onError?.(error);
    },
  });
  function updateStatus() {
    const seconds = Math.floor(capture.elapsed);
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    status.textContent = (capture.state === 'paused' ? 'Paused' : 'Rec') + ' · ' + time;
  }
  const cleanup = () => {closed = true; clearInterval(timer); capture.dispose(); stopTracks(); if (url) URL.revokeObjectURL(url); dialog.remove();};
  const close = () => {if (['recording', 'paused'].includes(capture.state) && !confirm('Discard the current recording?')) return; dialog.close();};
  dialog.addEventListener('close', cleanup, {once:true});
  dialog.addEventListener('cancel', event => {if (['recording', 'paused'].includes(capture.state) && !confirm('Discard the current recording?')) event.preventDefault();});
  const start = makeButton('Record', () => {
    if (['recording', 'paused'].includes(capture.state)) {capture.stop(); return;}
    if (!stream || capture.state !== 'idle') return;
    try {
      capture.start(stream);
      timer = setInterval(updateStatus, 250);
    } catch(e) {status.textContent = e.message;onError?.(e);}
  });
  const pause = makeButton(continuousRecordingOnly ? 'Pause disabled' : 'Pause', () => {
    if (continuousRecordingOnly) return;
    if (capture.state === 'recording') capture.pause();
    else if (capture.state === 'paused') capture.resume();
  });
  const retake = makeButton('Retake', async () => {capture.dispose(); file = null; if(url) {URL.revokeObjectURL(url);url=null;} preview.removeAttribute('src');preview.load();retake.hidden=true;submit.hidden=true;await openCamera();});
  const submit = makeButton('Submit video', async () => {
    if (!file) return;
    submit.disabled = true; retake.disabled = true; status.textContent = 'Saving your recording locally and synchronizing…';
    try {await onSubmit(file); dialog.close();}
    catch(e) {status.textContent = 'Upload failed: ' + e.message;submit.disabled=false;retake.disabled=false;onError?.(e);}
  });
  makeButton('Cancel', close);
  start.disabled = true;
  pause.hidden = retake.hidden = submit.hidden = true;
  dialog.append(status,preview,controls); document.body.append(dialog);dialog.showModal();
  async function openCamera() {
    stopTracks();
    start.disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) throw new Error('Recording requires HTTPS and a browser with camera recording support.');
      stream = await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1280},height:{ideal:720}},audio:true});
      if(closed) {stopTracks();return;}
      preview.controls = false;preview.muted = true;preview.srcObject = stream;await preview.play().catch(()=>{});
      start.hidden=false;start.disabled=false;start.textContent='Record';pause.hidden=true;status.textContent='Position your face and hands in the frame, then start recording.';
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>{if(['recording', 'paused'].includes(capture.state)) capture.stop();status.textContent='Camera disconnected.';});
    } catch(e) {status.textContent = 'Camera unavailable: ' + e.message;start.hidden=true;onError?.(e);}
  }
  await openCamera();
}
