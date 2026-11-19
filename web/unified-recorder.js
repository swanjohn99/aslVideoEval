import {createCameraRecorder} from './camera-recorder.js';
import {inspectVideoBlob} from './media-inspection.js';
import {createRecordingCountdown} from './recorder-countdown.js';

// Shared recorder for student submissions, teacher lessons, feedback, and library clips.
// Each caller owns destination-specific saving/uploading through onSubmit.
export async function recordCameraVideo({
  onSubmit, onError = () => {}, onClose = () => {}, title = 'Record video',
  continuousRecordingOnly = false, countdownSeconds = 3,
  defaultNoAudio = false, showClipDetails = false, showFeedbackNote = false,
  submitLabel = showClipDetails ? 'Use this clip' : 'Submit video',
} = {}) {
  if (typeof onSubmit !== 'function') throw new TypeError('Recording requires onSubmit.');
  const dialog = document.createElement('dialog');
  dialog.className = 'student-record-dialog unified-record-dialog';
  dialog.style.cssText = 'max-width:min(92vw,760px);width:100%;border:1px solid #aaa;border-radius:14px;padding:22px;background:var(--surface,#fff);color:var(--text,#222)';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const status = document.createElement('p');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  status.textContent = 'Requesting camera access…';
  const stage = document.createElement('div');
  stage.style.cssText = 'position:relative;margin:12px 0';
  const preview = document.createElement('video');
  preview.autoplay = true; preview.muted = true; preview.playsInline = true;
  preview.style.cssText = 'width:100%;max-height:55vh;min-height:200px;background:#111;border-radius:8px;display:block';
  const counter = document.createElement('span');
  counter.setAttribute('aria-label','Recording countdown');
  counter.style.cssText = 'position:absolute;inset:0;display:none;justify-content:center;align-items:center;font-size:clamp(72px,15vw,160px);font-weight:800;color:white;text-shadow:0 3px 14px #000;background:#0007;border-radius:8px';
  stage.append(preview,counter);
  const settings = document.createElement('div');
  settings.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin:12px 0';
  const audioLabel = document.createElement('label');
  audioLabel.style.cssText = 'display:inline-flex;align-items:center;gap:8px;cursor:pointer';
  const noAudio = document.createElement('input');
  noAudio.type = 'checkbox';
  noAudio.checked = !!defaultNoAudio;
  audioLabel.append(noAudio,document.createTextNode('Do not record audio'));
  settings.append(audioLabel);
  if (continuousRecordingOnly) {
    const help = document.createElement('small');
    help.textContent = 'Continuous recording required: Pause is disabled.';
    settings.append(help);
  }
  const details = document.createElement('div');
  details.style.cssText = 'display:grid;gap:10px;margin:12px 0';
  const titleLabel = document.createElement('label');
  titleLabel.textContent = 'Clip title (optional)';
  const clipTitle = document.createElement('input');
  clipTitle.maxLength = 200; clipTitle.placeholder = 'e.g. Question facial markers';
  clipTitle.style.cssText = 'display:block;width:100%';
  titleLabel.append(clipTitle);
  const tagsLabel = document.createElement('label');
  tagsLabel.textContent = 'Tags (optional, comma separated)';
  const tagsInput = document.createElement('input');
  tagsInput.placeholder = 'question, face, practice';
  tagsInput.style.cssText = 'display:block;width:100%';
  tagsLabel.append(tagsInput);
  details.append(titleLabel,tagsLabel);
  const noteLabel = document.createElement('label');
  noteLabel.textContent = 'Feedback note (optional)';
  const noteInput = document.createElement('textarea');
  noteInput.rows = 3; noteInput.style.cssText = 'display:block;width:100%';
  noteLabel.append(noteInput);
  if (showFeedbackNote) details.append(noteLabel);
  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
  const button = (label,handler) => {
    const node = document.createElement('button');
    node.type = 'button'; node.textContent = label;
    node.addEventListener('click',handler); controls.append(node); return node;
  };
  let stream = null, url = null, file = null, closed = false;
  let elapsedTimer = null, phase = 'camera', cameraGeneration = 0;
  const beforeUnload = event => {
    if (['countdown','recording','paused','stopping','processing','preview','saving'].includes(phase)) {
      event.preventDefault(); event.returnValue = '';
    }
  };
  globalThis.addEventListener?.('beforeunload', beforeUnload);
  const countdown = createRecordingCountdown({seconds:countdownSeconds});
  const stopTracks = () => {stream?.getTracks().forEach(track=>track.stop()); stream=null; preview.srcObject=null;};
  const stopElapsed = () => {clearInterval(elapsedTimer); elapsedTimer=null;};
  const render = () => {
    const recording = phase === 'recording' || phase === 'paused';
    const saving = phase === 'saving', ready = phase === 'preview';
    start.hidden = phase !== 'camera' && !recording;
    start.disabled = phase === 'camera' && !stream;
    start.textContent = recording ? 'Stop' : 'Record';
    pause.hidden = !recording;
    pause.disabled = !!continuousRecordingOnly;
    pause.textContent = continuousRecordingOnly ? 'Pause disabled' : phase === 'paused' ? 'Resume' : 'Pause';
    cancelCountdown.hidden = phase !== 'countdown';
    retake.hidden = !ready && phase !== 'error';
    submit.hidden = !ready && !saving;
    submit.disabled = saving; retake.disabled = saving; cancelButton.disabled = saving;
    noAudio.disabled = phase !== 'camera';
    settings.style.display = phase === 'camera' ? 'flex' : 'none';
    details.style.display = showClipDetails && (ready || saving) ? 'grid' : 'none';
    counter.style.display = phase === 'countdown' ? 'flex' : 'none';
    if (recording) {
      const seconds = Math.floor(capture.elapsed);
      status.textContent = (phase === 'paused' ? 'Paused' : 'Rec') + ' · ' +
        Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
    }
  };
  const capture = createCameraRecorder({
    onStateChange: state => {
      if (closed) return;
      if (['recording','paused','stopping'].includes(state)) phase = state;
      render();
    },
    onComplete: async blob => {
      stopElapsed(); phase = 'processing'; stopTracks();
      if (closed) return;
      status.textContent = 'Checking the recording…'; render();
      try {
        const duration = await inspectVideoBlob(blob,async ({input,track}) => {
          if (!track || !await track.canDecode()) throw new Error('The recorded video cannot be decoded.');
          const value = await input.computeDuration();
          if (!(value > 0)) throw new Error('The recording is empty.');
          return value;
        });
        if (closed) return;
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        file = new File([blob],'clipresponse-recording.'+ext,{type:blob.type});
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(file);
        preview.srcObject = null; preview.src = url;
        preview.muted = false; preview.controls = true;
        phase = 'preview';
        status.textContent = 'Recording ready ('+Math.round(duration)+' seconds). Preview or Retake.';
        render();
      } catch (error) {
        if (closed) return;
        phase = 'error'; status.textContent = 'Recording error: '+error.message;
        render(); onError(error);
      }
    },
    onError: error => {
      if (closed) return;
      stopElapsed(); phase = 'error';
      status.textContent = 'Recording failed: '+error.message;
      render(); onError(error);
    },
  });
  const cleanup = () => {
    if (closed) return;
    closed=true; cameraGeneration++; countdown.cancel(); stopElapsed();
    globalThis.removeEventListener?.('beforeunload', beforeUnload);
    capture.dispose(); stopTracks(); preview.pause();
    preview.removeAttribute('src'); preview.load();
    if (url) URL.revokeObjectURL(url);
    dialog.remove(); onClose();
  };
  const close = () => {
    if (phase === 'saving') return;
    if (['countdown','recording','paused','stopping','processing','preview'].includes(phase) &&
        !confirm('Discard this recording?')) return;
    dialog.close();
  };
  dialog.addEventListener('close',cleanup,{once:true});
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  const start = button('Record',()=>{
    if (phase === 'recording' || phase === 'paused') {
      capture.stop(); stopElapsed(); return;
    }
    if (phase !== 'camera' || !stream) return;
    phase='countdown'; render();
    countdown.start({
      onTick: remaining => {
        counter.textContent=String(remaining);
        status.textContent='Recording starts in '+remaining+'…';
      },
      onComplete: () => {
        if (closed || phase !== 'countdown' || !stream) return;
        try {
          phase='recording'; counter.textContent='';
          capture.start(stream); render();
          stopElapsed(); elapsedTimer=setInterval(render,250);
        } catch(error) {
          phase='error'; status.textContent=error.message;
          render(); onError(error);
        }
      },
    });
  });
  const pause=button('Pause',()=>{
    if (continuousRecordingOnly) return;
    if (phase === 'recording') capture.pause();
    else if (phase === 'paused') capture.resume();
  });
  const cancelCountdown=button('Cancel countdown',()=>{
    countdown.cancel(); phase='camera'; counter.textContent='';
    status.textContent='Ready to record.'; render();
  });
  const retake=button('Retake',async()=>{
    if (phase !== 'preview' && phase !== 'error') return;
    capture.dispose(); file=null;
    if (url) {URL.revokeObjectURL(url);url=null;}
    preview.pause(); preview.removeAttribute('src'); preview.load();
    phase='camera'; render(); await openCamera();
  });
  const submit=button(submitLabel,async()=>{
    if (!file || phase !== 'preview') return;
    const tags=[...new Map(tagsInput.value.split(',').map(s=>s.trim()).filter(Boolean)
      .map(s=>[s.toLowerCase(),s])).values()];
    if (tags.length>100 || tags.some(tag=>tag.length>200)) {
      status.textContent='Use up to 100 tags, each 200 characters or fewer.';return;
    }
    const metadata={title:clipTitle.value.trim()||'Signed correction',tags,
      note:showFeedbackNote?noteInput.value.trim():''};
    phase='saving';render();status.textContent='Saving your recording…';
    try {
      const result=await onSubmit(file,metadata);
      if (result===false) throw new Error('The recording could not be accepted.');
      dialog.close();
    } catch(error) {
      if (closed) return;
      phase='preview';status.textContent='Save failed: '+error.message;
      render();onError(error);
    }
  });
  const cancelButton=button('Cancel',close);
  noAudio.addEventListener('change',()=>{
    if (phase==='camera' && !closed) void openCamera();
  });
  dialog.append(heading,status,stage,settings,details,controls);
  document.body.append(dialog);dialog.showModal();
  async function openCamera() {
    const token=++cameraGeneration;
    stopTracks();start.disabled=true;status.textContent='Requesting camera access…';
    try {
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder)
        throw new Error('Recording requires HTTPS and a supported browser.');
      // When audio is disabled we never request a microphone track.
      const next=await navigator.mediaDevices.getUserMedia({
        video:{width:{ideal:1280},height:{ideal:720}},audio:!noAudio.checked,
      });
      if (closed || token!==cameraGeneration) {
        next.getTracks().forEach(track=>track.stop());return;
      }
      stream=next;preview.controls=false;preview.muted=true;preview.srcObject=stream;
      await preview.play().catch(()=>{});
      if (closed || token!==cameraGeneration) return;
      phase='camera';
      status.textContent='Position yourself, then press Record for the '+
        Math.max(0,Math.floor(Number(countdownSeconds)||0))+'-second countdown.';
      render();
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>{
        if (closed) return;
        if (phase==='recording' || phase==='paused') capture.stop();
        else if (phase==='countdown') countdown.cancel();
        if (phase!=='preview' && phase!=='saving' && phase!=='processing') {
          phase='error';status.textContent='Camera disconnected. Retake to reconnect.';render();
        }
      });
    } catch(error) {
      if (closed || token!==cameraGeneration) return;
      phase='error';status.textContent='Camera unavailable: '+error.message;
      render();onError(error);
    }
  }
  render(); await openCamera();
}
