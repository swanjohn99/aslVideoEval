// Only student camera media is saved. The prompt remains a shared R2 asset.
export function timedRecordingManifest(attempt, teacherStartOffsetSeconds) {
  if (!Number.isFinite(teacherStartOffsetSeconds) || teacherStartOffsetSeconds < 0 || teacherStartOffsetSeconds > 30)
    throw new Error('The teacher video could not be synchronized with the recording.');
  return {version: 2, format: 'separate', teacher_asset_id: attempt.teacher_asset_id,
    teacher_duration: attempt.teacher_duration, extra_time_seconds: attempt.extra_time_seconds,
    teacher_start_offset_seconds: Math.round(teacherStartOffsetSeconds * 1000) / 1000};
}

async function supportedRecorder(student) {
  if (!globalThis.MediaRecorder) throw new Error('Timed evaluations require current Chrome or Edge with video recording support.');
  const candidates = [
    ['video/webm;codecs=vp9,opus', 'vp09.00.10.08'],
    ['video/webm;codecs=vp8,opus', 'vp8'],
    ['video/webm', 'vp8'],
    ['video/mp4', 'avc1.420033'],
  ];
  const selected = candidates.find(([mime]) => MediaRecorder.isTypeSupported(mime));
  if (!selected) throw new Error('This browser cannot record a supported video format.');
  const bitrate = Math.max(4_000_000, Math.min(50_000_000, student.width * student.height * (student.frameRate || 30) * .18));
  // MediaRecorder support is authoritative here; WebCodecs is a different
  // encoder API and must not reject otherwise valid direct-camera recordings.
  return {mime:selected[0], bitrate};
}

async function acquireEvaluationStream() {
  const video = {width:{ideal:1920},height:{ideal:1080}};
  try {
    return {stream: await navigator.mediaDevices.getUserMedia({video,audio:true}), videoOnly: false};
  } catch {
    // Allow Deaf/signing students without a microphone to record video-only.
    return {stream: await navigator.mediaDevices.getUserMedia({video,audio:false}), videoOnly: true};
  }
}

export async function startTimedEvaluation({assignment, storage, onClaim, onSubmit, onCancel = () => {}, onError = () => {}}) {
  if(assignment?.class_blobs)throw new Error('Timed evaluation requires the Classes attempt service. Any local recording is retained.');
  let stream, recorder, teacherUrl, deadline = 0, ticker = 0, stopTimer = 0, active = false;
  const dialog = document.createElement('dialog'); dialog.className = 'timed-evaluation-dialog';
  dialog.setAttribute('aria-labelledby', 'timed-evaluation-heading');
  const cleanup = () => {
    active = false; clearInterval(ticker); clearTimeout(stopTimer);
    if (recorder?.state !== 'inactive') recorder?.stop();
    stream?.getTracks().forEach(track => track.stop());
    if (teacherUrl) URL.revokeObjectURL(teacherUrl);
    if (dialog.open) dialog.close(); dialog.remove();
  };
  try {
    if (!assignment.video_asset_id) throw new Error('This timed evaluation has no teacher video.');
    const teacherBlob = await storage.videoBlob(assignment.video_asset_id);
    teacherUrl = URL.createObjectURL(teacherBlob);
    const teacher = document.createElement('video'); teacher.src = teacherUrl; teacher.preload = 'auto'; teacher.playsInline = true;
    await wait(teacher, 'loadedmetadata');
    const media = await acquireEvaluationStream();
    stream = media.stream;
    const videoOnly = media.videoOnly;
    const camera = document.createElement('video'); camera.autoplay = true; camera.muted = true; camera.playsInline = true; camera.srcObject = stream;
    await camera.play();
    const settings = stream.getVideoTracks()[0]?.getSettings?.() || {};
    const teacherSize = {width:teacher.videoWidth, height:teacher.videoHeight};
    const studentSize = {width:settings.width || camera.videoWidth, height:settings.height || camera.videoHeight,
      frameRate:settings.frameRate || 30};
    if (!teacherSize.width || !teacherSize.height || !studentSize.width || !studentSize.height) throw new Error('The video dimensions could not be determined.');
    const recorderConfig = await supportedRecorder(studentSize);

    dialog.innerHTML = `<form method="dialog" class="timed-evaluation-content"><h2 id="timed-evaluation-heading">Start evaluation?</h2><p class="timed-warning"></p><div class="timed-live"><section><h3>Teacher video</h3><div class="timed-video-slot teacher-slot"></div></section><section><h3>Your camera</h3><div class="timed-video-slot camera-slot"></div></section></div><p class="timed-status" role="status">${videoOnly ? 'Camera ready (video only — no microphone detected). Assignment video is ready.' : 'Camera and assignment video are ready.'}</p><div class="timed-actions"><button value="no" type="button">No</button><button value="yes" type="button" class="primary">Yes, start evaluation</button><button class="stop-extra danger" type="button" hidden>Stop recording</button></div></form>`;
    dialog.querySelector('.timed-warning').textContent = `Once you click Yes, the assignment video and your recording will start together. Recording ends after the video duration plus ${assignment.extra_time_seconds} extra seconds. Only your camera and microphone are recorded; the teacher video remains separate and is linked for playback. Your recording submits automatically. You may start up to ${Math.max(1, Number(assignment.max_attempts) || 1)} attempt(s). You can stop recording only during the extra time.${assignment.evaluation_attempt ? ' Starting again deletes your previous recording.' : ''}`;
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
        teacher.muted = true; await teacher.play(); teacher.pause(); teacher.currentTime = 0; teacher.muted = false;
        const result = await storage.request(`/api/assignments/${encodeURIComponent(assignment.id)}/evaluation-attempts`, {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({request_id:requestId})});
        attempt = result.attempt; await onClaim?.(attempt, result.removed_asset_ids || []);
        active = true; dialog.classList.add('is-active'); yes.hidden = no.hidden = true;
        const chunks = []; recorder = new MediaRecorder(stream, {mimeType:recorderConfig.mime, videoBitsPerSecond:recorderConfig.bitrate});
        const completed = new Promise((resolve, reject) => {
          recorder.ondataavailable = event => {if (event.data?.size) chunks.push(event.data);};
          recorder.onerror = event => reject(event.error || new Error('Camera recording failed.'));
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
        teacher.currentTime = 0;
        const recordingStartedAt = performance.now();
        recorder.start(1000);
        stopTimer = setTimeout(finishTeacher, teacher.duration * 1000 + 1000);
        await teacher.play();
        const teacherOffsetSeconds = (performance.now() - recordingStartedAt) / 1000;
        deadline = performance.now() + teacher.duration * 1000 + attempt.extra_time_seconds * 1000;
        status.textContent = 'Evaluation in progress';
        ticker = setInterval(() => {status.textContent = `Recording · ${Math.max(0, Math.ceil((deadline - performance.now()) / 1000))} seconds remaining`;}, 200);
        const blob = await completed;
        active = false; clearInterval(ticker); clearTimeout(stopTimer); 
        stream.getTracks().forEach(track => track.stop()); 
        status.textContent = 'Saving your camera recording…'; dialog.querySelector('.stop-extra').hidden = true;
        const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const file = new File([blob], `timed-response.${extension}`, {type:blob.type});
        file.evaluationAttemptId = attempt.id;
        file.timedTakeId = attempt.take_id || null;
        file.evaluationManifest = timedRecordingManifest(attempt, teacherOffsetSeconds);
        try {await onSubmit(file, attempt.id); cleanup();}
        catch (error) {
          status.textContent = `Save failed: ${error.message}. The recording is still open and can be saved again.`;
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'primary'; retry.textContent = 'Save again';
          retry.onclick = async () => {retry.disabled = true; try {await onSubmit(file, attempt.id); cleanup();} catch (retryError) {retry.disabled=false; status.textContent='Save failed: '+retryError.message;}};
          dialog.querySelector('.timed-actions').append(retry); onError(error, true);
        }
      } catch (error) {
        active = false; clearInterval(ticker); clearTimeout(stopTimer); teacher.pause();
        if (recorder?.state !== 'inactive') recorder?.stop();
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
