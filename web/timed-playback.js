// Timed submissions retain the student recording and original teacher prompt as
// independent media. The student recording owns the playback clock.
export function timedFrame(manifest, studentSeconds) {
  const duration = Number(manifest?.teacher_duration) || 0;
  const offset = Number(manifest?.teacher_start_offset_seconds) || 0;
  const student = Math.max(0, Number(studentSeconds) || 0);
  const time = student - offset;
  return {teacherTime: Math.max(0, Math.min(duration, time)),
    teacherVisible: duration > 0 && time < duration};
}

export function separateTimedManifest(value) {
  return !!value && value.version === 2 && value.format === 'separate' &&
    typeof value.teacher_asset_id === 'string' && !!value.teacher_asset_id &&
    Number.isFinite(value.teacher_duration) && value.teacher_duration > 0 &&
    Number.isFinite(value.teacher_start_offset_seconds) && value.teacher_start_offset_seconds >= 0;
}

export function createTimedPlayback({student, teacher, pane, shell, audioButton, onError = () => {}, onLayout = () => {}}) {
  let key = '', manifest = null, loading = false, generation = 0, raf = 0, pendingPlay = false;
  let displayed = false, reportedFailure = false;
  let pendingResolve = null, startOnPlay = false;

  function display(show) {
    if (displayed === show) return;
    displayed = show;
    pane.hidden = !show;
    shell.classList.toggle('timed-split', show);
    onLayout();
  }
  function stopLoop() {if (raf) cancelAnimationFrame(raf); raf = 0;}
  function loop() {
    raf = 0;
    sync();
    if (manifest && !student.paused && !student.ended) raf = requestAnimationFrame(loop);
  }
  function sync() {
    if (!manifest) return;
    const frame = timedFrame(manifest, student.currentTime);
    const teacherStarted = student.currentTime >= manifest.teacher_start_offset_seconds;
    display(frame.teacherVisible);
    if (!frame.teacherVisible || !teacherStarted || loading || student.paused || student.ended || student.seeking || student.readyState < 2) {
      teacher.pause();
    }
    if (!frame.teacherVisible || loading) return;
    if (teacher.readyState < 1 || teacher.seeking) return;
    if (Math.abs(teacher.currentTime - frame.teacherTime) > (student.paused ? .025 : .12)) {
      teacher.currentTime = frame.teacherTime;
    }
    if (teacher.playbackRate !== student.playbackRate) teacher.playbackRate = student.playbackRate;
    if (teacherStarted && !student.paused && !student.ended && !student.seeking && student.readyState >= 2 && teacher.paused && !pendingPlay) {
      pendingPlay = true;
      teacher.play().catch(error => {
        // Never silently play the response without a visible synchronized prompt.
        student.pause();
        if (!reportedFailure) {reportedFailure = true; onError('Teacher video playback failed: ' + error.message);}
      }).finally(() => {pendingPlay = false;});
    }
  }
  function clear() {
    if (!manifest && !key) return;
    generation++;
    key = ''; manifest = null; loading = false; reportedFailure = false;
    pendingResolve = null; startOnPlay = false;
    stopLoop();
    teacher.pause(); teacher.removeAttribute('src'); teacher.load();
    teacher.muted = true;
    audioButton.textContent = 'Unmute teacher audio';
    display(false);
  }
  function beginTeacherLoad() {
    const resolveUrl = pendingResolve;
    if (!resolveUrl) return;
    pendingResolve = null;
    startOnPlay = false;
    const id = generation;
    // The prompt remains in sync with the student's take. Do not let the
    // student video advance while its teacher prompt is downloading.
    void Promise.resolve().then(resolveUrl).then(url => {
      if (id !== generation) return;
      if (!url) throw new Error('The teacher video is not available locally.');
      teacher.src = url;
      teacher.load();
    }).catch(error => {
      if (id !== generation) return;
      reportedFailure = true;
      onError('Teacher video unavailable: ' + error.message);
    });
  }
  function load(nextKey, nextManifest, resolveUrl, {deferUntilPlay = false} = {}) {
    if (!separateTimedManifest(nextManifest)) {clear(); return;}
    if (key === nextKey) {sync(); return;}
    clear();
    key = nextKey; manifest = nextManifest; loading = true;
    pendingResolve = resolveUrl;
    startOnPlay = !!deferUntilPlay;
    if (!startOnPlay) beginTeacherLoad();
    display(timedFrame(manifest, student.currentTime).teacherVisible);
  }
  teacher.addEventListener('loadeddata', () => {
    if (!manifest) return;
    loading = false;
    sync();
  });
  teacher.addEventListener('waiting', () => {
    if (manifest && !student.paused && timedFrame(manifest, student.currentTime).teacherVisible) {
      student.pause();
      onError('The teacher video is buffering. Press Play to continue both videos together.');
    }
  });
  teacher.addEventListener('error', () => {
    if (manifest) {
      student.pause();
      onError('The teacher video could not be decoded. The recording is still available.');
    }
  });
  for (const event of ['play','pause','seeking','seeked','timeupdate','ratechange','waiting','ended','loadedmetadata']) {
    student.addEventListener(event, () => {
      if (event === 'play' && loading) {
        student.pause();
        if (startOnPlay) beginTeacherLoad();
        onError('Loading the teacher video. Press Play again when it is ready.');
      }
      sync();
      if (event === 'play' && !raf) raf = requestAnimationFrame(loop);
      if (event === 'pause' || event === 'ended') stopLoop();
    });
  }
  document.addEventListener('visibilitychange', () => sync());
  audioButton.addEventListener('click', () => {
    teacher.muted = !teacher.muted;
    audioButton.textContent = teacher.muted ? 'Unmute teacher audio' : 'Mute teacher audio';
    sync();
  });
  return {load, clear, sync, isSplit: () => displayed, get activeKey() {return key;}};
}
