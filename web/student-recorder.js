import {Input, ALL_FORMATS, BlobSource} from './vendor/mediabunny.mjs';

// Camera capture uses the browser's hardware-backed recorder; Mediabunny
// inspects the resulting container before it is accepted for submission.
export async function recordStudentSubmission({onSubmit, onError, title = 'Record assignment video'}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'student-record-dialog';
  dialog.style.cssText = 'max-width:min(92vw,760px);width:100%;border:1px solid #aaa;border-radius:14px;padding:22px;background:var(--surface,#fff);color:var(--text,#222)';
  const heading = document.createElement('h2'); heading.textContent = title;
  const status = document.createElement('p'); status.setAttribute('role','status'); status.textContent = 'Requesting camera access…';
  const preview = document.createElement('video'); preview.autoplay = true; preview.muted = true; preview.playsInline = true;
  preview.style.cssText = 'width:100%;max-height:55vh;background:#111;border-radius:8px';
  const controls = document.createElement('div'); controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
  const makeButton = (label, handler) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.addEventListener('click', handler); controls.append(b); return b;
  };
  let stream = null, recorder = null, chunks = [], url = null, file = null, closed = false, started = 0, timer = null;
  const stopTracks = () => {stream?.getTracks().forEach(track => track.stop()); stream = null; preview.srcObject = null;};
  const cleanup = () => {closed = true; clearInterval(timer); if (recorder?.state === 'recording') recorder.stop(); stopTracks(); if (url) URL.revokeObjectURL(url); dialog.remove();};
  const close = () => {if (recorder?.state === 'recording' && !confirm('Discard the current recording?')) return; dialog.close();};
  dialog.addEventListener('close', cleanup, {once:true});
  dialog.addEventListener('cancel', event => {if (recorder?.state === 'recording' && !confirm('Discard the current recording?')) event.preventDefault();});
  const start = makeButton('Start recording', async () => {
    if (!stream) return;
    const mime = ['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm','video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    try {
      chunks = []; file = null;
      recorder = new MediaRecorder(stream, mime ? {mimeType:mime} : undefined);
      recorder.ondataavailable = e => {if(e.data.size) chunks.push(e.data);};
      recorder.onerror = e => {status.textContent = 'Recording failed. Please try again.'; onError?.(e.error || new Error('Recording failed'));};
      recorder.onstop = async () => {
        clearInterval(timer);
        if (closed) return;
        stopTracks();
        try {
          const blob = new Blob(chunks, {type:recorder.mimeType || 'video/webm'});
          if (!blob.size) throw new Error('No video was captured.');
          const input = new Input({formats:ALL_FORMATS,source:new BlobSource(blob)});
          const track = await input.getPrimaryVideoTrack();
          if (!track || !await track.canDecode()) throw new Error('The recorded video cannot be decoded by this browser.');
          const duration = await input.computeDuration();
          if (!(duration > 0)) throw new Error('The recording is empty.');
          const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
          file = new File([blob], 'asl-submission.' + extension, {type:blob.type});
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(file);
          preview.srcObject = null; preview.src = url; preview.muted = false; preview.controls = true;
          status.textContent = 'Recording ready (' + Math.round(duration) + ' seconds). Review it before submitting.';
          start.hidden = true; stop.hidden = true; retake.hidden = false; submit.hidden = false;
        } catch(e) {status.textContent = e.message; retake.hidden = false; stop.hidden = true; start.hidden = true; onError?.(e);}
      };
      recorder.start(1000); started = performance.now(); start.hidden = true; stop.hidden = false;
      status.textContent = 'Recording… 0:00';
      timer = setInterval(() => {const s = Math.floor((performance.now()-started)/1000);status.textContent = 'Recording… ' + Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');},250);
    } catch(e) {status.textContent = e.message; onError?.(e);}
  });
  const stop = makeButton('Stop recording', () => {if(recorder?.state === 'recording') recorder.stop();});
  const retake = makeButton('Retake', async () => {file = null; if(url) {URL.revokeObjectURL(url);url=null;} preview.removeAttribute('src');preview.load();retake.hidden=true;submit.hidden=true;await openCamera();});
  const submit = makeButton('Submit video', async () => {
    if (!file) return;
    submit.disabled = true; retake.disabled = true; status.textContent = 'Uploading your recording…';
    try {await onSubmit(file); dialog.close();}
    catch(e) {status.textContent = 'Upload failed: ' + e.message;submit.disabled=false;retake.disabled=false;onError?.(e);}
  });
  makeButton('Cancel', close);
  start.disabled = true;
  stop.hidden = retake.hidden = submit.hidden = true;
  dialog.append(heading,status,preview,controls); document.body.append(dialog);dialog.showModal();
  async function openCamera() {
    stopTracks();
    start.disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) throw new Error('Recording requires HTTPS and a browser with camera recording support.');
      stream = await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1280},height:{ideal:720}},audio:true});
      if(closed) {stopTracks();return;}
      preview.controls = false;preview.muted = true;preview.srcObject = stream;await preview.play().catch(()=>{});
      start.hidden=false;start.disabled=false;status.textContent='Position your face and hands in the frame, then start recording.';
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>{if(recorder?.state==='recording') recorder.stop();status.textContent='Camera disconnected.';});
    } catch(e) {status.textContent = 'Camera unavailable: ' + e.message;start.hidden=true;onError?.(e);}
  }
  await openCamera();
}
