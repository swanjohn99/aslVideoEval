// Shared recording lifecycle for student submissions and teacher clips.
// The calling view owns camera permissions, preview, upload and saving.
export function createCameraRecorder({onStateChange = () => {}, onComplete = () => {}, onError = () => {}} = {}) {
  let recorder = null;
  let chunks = [];
  let started = 0;
  let pausedAt = 0;
  let pausedTotal = 0;
  let elapsed = 0;
  let state = 'idle';
  const clock = () => performance.now();
  const duration = () => state === 'recording'
    ? Math.max(0, (clock() - started - pausedTotal) / 1000)
    : state === 'paused' ? Math.max(0, (pausedAt - started - pausedTotal) / 1000) : elapsed;
  const emit = () => onStateChange(state, duration());
  return {
    get state() { return state; },
    get elapsed() { return duration(); },
    start(stream) {
      if (state !== 'idle' || !stream) throw new Error('Camera is not ready.');
      if (!globalThis.MediaRecorder) throw new Error('Video recording is unsupported in this browser.');
      const mime = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']
        .find(type => MediaRecorder.isTypeSupported(type));
      chunks = []; pausedTotal = elapsed = 0;
      // Treat a second take as a fresh lifecycle after the previous one is disposed.
      recorder = new MediaRecorder(stream, mime ? {mimeType: mime} : undefined);
      const current = recorder;
      current.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
      current.onerror = event => onError(event.error || new Error('Recording failed.'));
      current.onstop = () => {
        if (current !== recorder) return;
        state = 'stopped'; emit();
        const blob = new Blob(chunks, {type: current.mimeType || 'video/webm'});
        if (!blob.size) return onError(new Error('No video was captured.'));
        onComplete(blob, elapsed);
      };
      current.start(1000);
      started = clock(); state = 'recording'; emit();
    },
    pause() {
      if (state !== 'recording' || recorder?.state !== 'recording') return;
      recorder.pause(); pausedAt = clock(); state = 'paused'; emit();
    },
    resume() {
      if (state !== 'paused' || recorder?.state !== 'paused') return;
      recorder.resume(); pausedTotal += clock() - pausedAt;
      pausedAt = 0; state = 'recording'; emit();
    },
    stop() {
      if (!['recording', 'paused'].includes(state) || !recorder || recorder.state === 'inactive') return;
      elapsed = duration();
      state = 'stopping'; emit();
      recorder.stop();
    },
    dispose() {
      if (recorder) {
        const old = recorder;
        recorder = null;
        old.onstop = old.onerror = old.ondataavailable = null;
        if (old.state !== 'inactive') old.stop();
      }
      chunks = []; elapsed = 0; state = 'idle'; emit();
    },
  };
}
