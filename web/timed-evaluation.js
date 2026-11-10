const even = value => Math.max(2, Math.ceil(Number(value) / 2) * 2);
const wait = (target, event) => new Promise((resolve, reject) => {
  const done = () => {cleanup(); resolve();};
  const fail = () => {cleanup(); reject(new Error('The assignment video could not be loaded.'));};
  const cleanup = () => {target.removeEventListener(event, done); target.removeEventListener('error', fail);};
  target.addEventListener(event, done, {once:true}); target.addEventListener('error', fail, {once:true});
});

export function evaluationOutputPlan(teacher, student) {
  const paneWidth = even(Math.max(teacher.width, student.width));
  return {paneWidth, width: paneWidth * 2, height: even(Math.max(teacher.height, student.height)),
    frameRate: Math.max(1, Math.min(60, Math.round(student.frameRate || 30)))};
}

function contain(sourceWidth, sourceHeight, x, y, width, height) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const w = sourceWidth * scale, h = sourceHeight * scale;
  return {x:x + (width - w) / 2, y:y + (height - h) / 2, width:w, height:h};
}

export function evaluationFrameLayout(plan, teacher, student, teacherEnded = false) {
  return teacherEnded
    ? {student:contain(student.width, student.height, 0, 0, plan.width, plan.height), teacher:null}
    : {teacher:contain(teacher.width, teacher.height, 0, 0, plan.paneWidth, plan.height),
      student:contain(student.width, student.height, plan.paneWidth, 0, plan.paneWidth, plan.height)};
}

async function supportedRecorder(plan) {
  if (!HTMLCanvasElement.prototype.captureStream || !globalThis.MediaRecorder) throw new Error('Timed evaluations require current Chrome or Edge with video recording support.');
  const candidates = [
    ['video/webm;codecs=vp9,opus', 'vp09.00.10.08'],
    ['video/webm;codecs=vp8,opus', 'vp8'],
    ['video/webm', 'vp8'],
    ['video/mp4', 'avc1.420033'],
  ];
  const selected = candidates.find(([mime]) => MediaRecorder.isTypeSupported(mime));
  if (!selected) throw new Error('This browser cannot record a supported combined video format.');
  const bitrate = Math.max(4_000_000, Math.min(50_000_000, plan.width * plan.height * plan.frameRate * .18));
  if (globalThis.VideoEncoder?.isConfigSupported) {
    const result = await VideoEncoder.isConfigSupported({codec:selected[1], width:plan.width, height:plan.height,
      bitrate, framerate:plan.frameRate}).catch(() => null);
    if (result && !result.supported) throw new Error(`This browser cannot encode the required ${plan.width}×${plan.height} evaluation without reducing resolution.`);
  }
  return {mime:selected[0], bitrate};
}

export async function startTimedEvaluation({assignment, storage, onClaim, onSubmit, onCancel = () => {}, onError = () => {}}) {
  let stream, composedStream, recorder, teacherUrl, audioContext, animation = 0, deadline = 0, ticker = 0, stopTimer = 0, active = false;
  const dialog = document.createElement('dialog'); dialog.className = 'timed-evaluation-dialog';
  const cleanup = () => {
    active = false; cancelAnimationFrame(animation); clearInterval(ticker); clearTimeout(stopTimer);
    if (recorder?.state !== 'inactive') recorder?.stop();
    composedStream?.getTracks().forEach(track => track.stop());
    stream?.getTracks().forEach(track => track.stop());
    if (teacherUrl) URL.revokeObjectURL(teacherUrl);
    audioContext?.close().catch(() => {});
    if (dialog.open) dialog.close(); dialog.remove();
  };
  try {
    if (!assignment.video_asset_id) throw new Error('This timed evaluation has no teacher video.');
    const teacherBlob = await storage.videoBlob(assignment.video_asset_id);
    teacherUrl = URL.createObjectURL(teacherBlob);
    const teacher = document.createElement('video'); teacher.src = teacherUrl; teacher.preload = 'auto'; teacher.playsInline = true;
    await wait(teacher, 'loadedmetadata');
    stream = await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1920},height:{ideal:1080}},audio:true});
    const camera = document.createElement('video'); camera.autoplay = true; camera.muted = true; camera.playsInline = true; camera.srcObject = stream;
    await camera.play();
    const settings = stream.getVideoTracks()[0]?.getSettings?.() || {};
    const teacherSize = {width:teacher.videoWidth, height:teacher.videoHeight};
    const studentSize = {width:settings.width || camera.videoWidth, height:settings.height || camera.videoHeight,
      frameRate:settings.frameRate || 30};
    if (!teacherSize.width || !teacherSize.height || !studentSize.width || !studentSize.height) throw new Error('The video dimensions could not be determined.');
    const plan = evaluationOutputPlan(teacherSize, studentSize), recorderConfig = await supportedRecorder(plan);

    dialog.innerHTML = `<form method="dialog" class="timed-evaluation-content"><h2>Start evaluation?</h2><p class="timed-warning"></p><div class="timed-live"><section><h3>Teacher video</h3><div class="timed-video-slot teacher-slot"></div></section><section><h3>Your camera</h3><div class="timed-video-slot camera-slot"></div></section></div><p class="timed-status" role="status">Camera and assignment video are ready.</p><div class="timed-actions"><button value="no" type="button">No</button><button value="yes" type="button" class="primary">Yes, start evaluation</button><button class="stop-extra danger" type="button" hidden>Stop recording</button></div></form>`;
    dialog.querySelector('.timed-warning').textContent = `Once you click Yes, the assignment video and your recording will start together. Recording ends after the video duration plus ${assignment.extra_time_seconds} extra seconds. Your combined video submits automatically. You may start up to ${Math.max(1, Number(assignment.max_attempts) || 1)} attempt(s). You can stop recording only during the extra time.${assignment.evaluation_attempt ? ' Starting again deletes your previous recording.' : ''}`;
    dialog.querySelector('.teacher-slot').append(teacher); dialog.querySelector('.camera-slot').append(camera);
    document.body.append(dialog); dialog.showModal();
    dialog.addEventListener('cancel', event => {if (active) event.preventDefault(); else {cleanup(); onCancel();}});
    dialog.querySelector('[value=no]').onclick = () => {cleanup(); onCancel();};
    const yes = dialog.querySelector('[value=yes]'), no = dialog.querySelector('[value=no]');
    const requestId = crypto.randomUUID();
    yes.onclick = async () => {
      let attempt = null;
      yes.disabled = no.disabled = true;
      const status = dialog.querySelector('.timed-status'); status.textContent = 'Securing your evaluation attempt…';
      try {
        audioContext = new AudioContext(); await audioContext.resume();
        teacher.muted = true; await teacher.play(); teacher.pause(); teacher.currentTime = 0; teacher.muted = false;
        const result = await storage.request(`/api/assignments/${encodeURIComponent(assignment.id)}/evaluation-attempts`, {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({request_id:requestId})});
        attempt = result.attempt; await onClaim?.(attempt, result.removed_asset_ids || []);
        active = true; dialog.classList.add('is-active'); yes.hidden = no.hidden = true;
        const canvas = document.createElement('canvas'); canvas.width = plan.width; canvas.height = plan.height;
        const context = canvas.getContext('2d', {alpha:false});
        const draw = () => {
          context.fillStyle = '#000'; context.fillRect(0, 0, plan.width, plan.height);
          const layout = evaluationFrameLayout(plan, teacherSize, studentSize, teacher.ended);
          if (layout.teacher) context.drawImage(teacher, layout.teacher.x, layout.teacher.y, layout.teacher.width, layout.teacher.height);
          context.drawImage(camera, layout.student.x, layout.student.y, layout.student.width, layout.student.height);
          animation = requestAnimationFrame(draw);
        };
        draw();
        const mix = audioContext.createMediaStreamDestination();
        const teacherAudio = audioContext.createMediaElementSource(teacher); teacherAudio.connect(mix); teacherAudio.connect(audioContext.destination);
        if (stream.getAudioTracks().length) audioContext.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(mix);
        composedStream = canvas.captureStream(plan.frameRate);
        for (const track of mix.stream.getAudioTracks()) composedStream.addTrack(track);
        const chunks = []; recorder = new MediaRecorder(composedStream, {mimeType:recorderConfig.mime, videoBitsPerSecond:recorderConfig.bitrate});
        const completed = new Promise((resolve, reject) => {
          recorder.ondataavailable = event => {if (event.data?.size) chunks.push(event.data);};
          recorder.onerror = event => reject(event.error || new Error('Combined recording failed.'));
          recorder.onstop = () => resolve(new Blob(chunks, {type:recorder.mimeType || recorderConfig.mime}));
        });
        const stopButton = dialog.querySelector('.stop-extra');
        const stop = () => {clearTimeout(stopTimer); stopButton.disabled = true; if (recorder.state !== 'inactive') recorder.stop();};
        stopButton.onclick = stop; stopButton.hidden = false; stopButton.disabled = true;
        let teacherFinished = false;
        const finishTeacher = () => {
          if (teacherFinished) return;
          teacherFinished = true;
          clearTimeout(stopTimer);
          teacher.pause();
          const slot = dialog.querySelector('.teacher-slot'); slot.replaceChildren();
          const end = document.createElement('strong'); end.className = 'timed-end'; end.textContent = 'The End'; slot.append(end);
          stopButton.disabled = attempt.extra_time_seconds <= 0;
          status.textContent = attempt.extra_time_seconds > 0 ? `${attempt.extra_time_seconds} extra seconds remaining` : 'Finishing recording…';
          stopTimer = setTimeout(stop, attempt.extra_time_seconds * 1000);
        };
        teacher.addEventListener('ended', finishTeacher, {once:true});
        teacher.currentTime = 0; recorder.start(1000);
        stopTimer = setTimeout(finishTeacher, teacher.duration * 1000 + 1000);
        await teacher.play();
        deadline = performance.now() + teacher.duration * 1000 + attempt.extra_time_seconds * 1000;
        status.textContent = 'Evaluation in progress';
        ticker = setInterval(() => {status.textContent = `Recording · ${Math.max(0, Math.ceil((deadline - performance.now()) / 1000))} seconds remaining`;}, 200);
        const blob = await completed;
        active = false; clearInterval(ticker); clearTimeout(stopTimer); cancelAnimationFrame(animation); composedStream.getTracks().forEach(track => track.stop()); composedStream = null;
        stream.getTracks().forEach(track => track.stop()); await audioContext.close().catch(() => {}); audioContext = null;
        status.textContent = 'Saving and uploading your combined video…'; dialog.querySelector('.stop-extra').hidden = true;
        const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const file = new File([blob], `timed-evaluation.${extension}`, {type:blob.type});
        file.evaluationAttemptId = attempt.id;
        file.evaluationManifest = {attempt_id:attempt.id, teacher_asset_id:attempt.teacher_asset_id, teacher:teacherSize,
          student:studentSize, output:plan, teacher_duration:attempt.teacher_duration, extra_time_seconds:attempt.extra_time_seconds};
        await storage.savePendingEvaluation(assignment.id, file);
        try {await onSubmit(file, attempt.id); await storage.clearPendingEvaluation(assignment.id); cleanup();}
        catch (error) {
          status.textContent = `Upload failed: ${error.message}. Your combined video is saved in this browser and can be retried.`;
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'primary'; retry.textContent = 'Retry upload';
          retry.onclick = async () => {retry.disabled = true; try {await onSubmit(file, attempt.id); await storage.clearPendingEvaluation(assignment.id); cleanup();} catch (retryError) {retry.disabled=false; status.textContent='Upload failed: '+retryError.message;}};
          dialog.querySelector('.timed-actions').append(retry); onError(error, true);
        }
      } catch (error) {
        active = false; cancelAnimationFrame(animation); clearInterval(ticker); clearTimeout(stopTimer); teacher.pause();
        if (recorder?.state !== 'inactive') recorder?.stop();
        composedStream?.getTracks().forEach(track => track.stop()); composedStream = null;
        await audioContext?.close().catch(() => {}); audioContext = null;
        if (attempt) {
          stream.getTracks().forEach(track => track.stop()); yes.hidden = no.hidden = true;
          const close = document.createElement('button'); close.type='button'; close.textContent='Close'; close.onclick=cleanup;
          dialog.querySelector('.timed-actions').append(close);
          dialog.querySelector('.timed-status').textContent = `${error.message} This attempt has started; ask your teacher to reset it if no saved upload is available.`;
        } else {yes.disabled = no.disabled = false; dialog.querySelector('.timed-status').textContent = error.message;}
        onError(error, !!attempt);
      }
    };
  } catch (error) {cleanup(); onError(error); throw error;}
}
