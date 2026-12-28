import {attachPlaybackSpeedControls} from './playback-speed.js';
import {createCameraRecorder} from './camera-recorder.js';
import {inspectVideoBlob} from './media-inspection.js';
import {createRecordingCountdown} from './recorder-countdown.js';
import {videoDialogStyle} from './video-dialog-theme.js';

const formatClock = secs => Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');

function parseLimitSeconds(maxDurationSeconds) {
  return Number.isFinite(Number(maxDurationSeconds)) && Number(maxDurationSeconds) > 0
    ? Math.floor(Number(maxDurationSeconds))
    : null;
}

function createRecorderDialog({title, continuousRecordingOnly, limitSeconds, defaultNoAudio}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'student-record-dialog unified-record-dialog';
  dialog.style.cssText = videoDialogStyle;
  const heading = document.createElement('h2');
  heading.id = 'unified-recorder-heading-' + (globalThis.crypto?.randomUUID?.() || Date.now());
  heading.textContent = title;
  heading.style.color = '#000';
  dialog.setAttribute('aria-labelledby', heading.id);
  const status = document.createElement('p');
  status.style.color = '#000';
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
  const previewSpeeds = attachPlaybackSpeedControls(preview);
  previewSpeeds.hidden = true;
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
  if (limitSeconds !== null) {
    const limitHelp = document.createElement('small');
    limitHelp.dataset.testid = 'recorder-time-limit';
    limitHelp.textContent = `Time limit: ${formatClock(limitSeconds)} (stops automatically).`;
    settings.append(limitHelp);
  }
  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
  return {dialog, heading, status, stage, preview, counter, previewSpeeds, settings, noAudio, controls};
}

const RECORDER_DEFAULTS = {
  onError: () => {},
  onClose: () => {},
  title: 'Record video',
  continuousRecordingOnly: false,
  maxDurationSeconds: null,
  countdownSeconds: 3,
  defaultNoAudio: false,
};

// Shared recorder for student submissions, teacher lessons, feedback, and library clips.
// Every destination uses the same preview and Save interaction. Destination
// metadata and attachment remain the caller's responsibility.
/**
 * @param {{onSubmit?: (file: any) => any, onError?: (error: any) => void, onClose?: () => void,
 *   title?: string, submitLabel?: string, continuousRecordingOnly?: boolean,
 *   maxDurationSeconds?: number|null, countdownSeconds?: number, defaultNoAudio?: boolean}} [options]
 */
export async function recordCameraVideo(options = {}) {
  const {
    onSubmit, onError, onClose, title,
    continuousRecordingOnly, maxDurationSeconds, countdownSeconds, defaultNoAudio,
  } = {...RECORDER_DEFAULTS, ...options};
  const limitSeconds = parseLimitSeconds(maxDurationSeconds);
  if (typeof onSubmit !== 'function') throw new TypeError('Recording requires onSubmit.');
  const {dialog, heading, status, stage, preview, counter, previewSpeeds, settings, noAudio, controls} =
    createRecorderDialog({title, continuousRecordingOnly, limitSeconds, defaultNoAudio});
  const button = (label,handler) => {
    const node = document.createElement('button');
    node.type = 'button'; node.textContent = label;
    node.addEventListener('click',handler); controls.append(node); return node;
  };
  let stream = null, url = null, file = null, closed = false;
  let elapsedTimer = null, phase = 'camera', cameraGeneration = 0;
  const historyWindow=globalThis.window;
  const historyId=globalThis.crypto?.randomUUID?.()||String(Date.now());
  const parentState=historyWindow?.history.state;
  const enterHistory=()=>historyWindow?.history.pushState({...parentState,recorder:historyId},'');
  const onHistoryBack=event=>{
    event.stopImmediatePropagation();
    close();
    if(!closed)enterHistory();
  };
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
    previewSpeeds.hidden = !ready && !saving;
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
    counter.style.display = phase === 'countdown' ? 'flex' : 'none';
    if (recording) {
      const seconds = Math.floor(capture.elapsed);
      if (limitSeconds !== null && phase === 'recording' && capture.elapsed >= limitSeconds) {
        capture.stop();
        stopElapsed();
      }
      const clock = limitSeconds !== null
        ? `${formatClock(Math.min(seconds, limitSeconds))} / ${formatClock(limitSeconds)}`
        : formatClock(seconds);
      status.textContent = (phase === 'paused' ? 'Paused' : 'Rec') + ' · ' + clock;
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
    historyWindow?.removeEventListener('popstate',onHistoryBack,true);
    if(historyWindow?.history.state?.recorder===historyId){
      // Consume only the recorder's entry, preserving its parent's Back handler.
      historyWindow.addEventListener('popstate',event=>event.stopImmediatePropagation(),{once:true,capture:true});
      historyWindow.history.back();
    }
    capture.dispose(); stopTracks(); preview.pause();
    preview.removeAttribute('src'); preview.load();
    if (url) URL.revokeObjectURL(url);
    dialog.remove(); onClose();
  };
  const close = () => {
    if (phase === 'saving') {status.textContent='Saving your recording… Please wait before closing.';return;}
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
  start.setAttribute('data-testid','recorder-record');
  const pause=button('Pause',()=>{
    if (continuousRecordingOnly) return;
    if (phase === 'recording') capture.pause();
    else if (phase === 'paused') capture.resume();
  });
  const cancelCountdown=button('Cancel countdown',()=>{
    countdown.cancel(); phase='camera'; counter.textContent='';
    status.textContent='Ready to record.'; render();
  });
  const retake=button('Record again',async()=>{
    if (phase !== 'preview' && phase !== 'error') return;
    capture.dispose(); file=null;
    if (url) {URL.revokeObjectURL(url);url=null;}
    preview.pause(); preview.removeAttribute('src'); preview.load();
    phase='camera'; render(); await openCamera();
  });
  retake.setAttribute('data-testid','recorder-retake');
  const submit=button('Save',async()=>{
    if (!file || phase !== 'preview') return;
    phase='saving';render();status.textContent='Saving your recording…';
    try {
      const result=await onSubmit(file);
      if (result===false) throw new Error('The recording could not be accepted.');
      dialog.close();
    } catch(error) {
      if (closed) return;
      phase='preview';status.textContent='Save failed: '+error.message;
      render();onError(error);
    }
  });
  submit.setAttribute('data-testid','recorder-save');
  const cancelButton=button('Close',close);
  cancelButton.setAttribute('data-testid','close-recorder');
  noAudio.addEventListener('change',()=>{
    if (phase==='camera' && !closed) void openCamera();
  });
  dialog.append(heading,status,stage,settings,controls);
  document.body.append(dialog);dialog.showModal();
  enterHistory();
  historyWindow?.addEventListener('popstate',onHistoryBack,true);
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
      stream=next;preview.controls=false;preview.muted=true;
      preview.defaultPlaybackRate=1;preview.playbackRate=1;preview.srcObject=stream;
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
