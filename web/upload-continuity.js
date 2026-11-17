// Best-effort, entirely local inspection of uploaded assignment videos.
// Never block submission or claim that a recording was continuous.
const MAX_BYTES = 150 * 1024 * 1024;
const MAX_DURATION = 180;
const MAX_MS = 4500;
const SAMPLE_WIDTH = 96, SAMPLE_HEIGHT = 54;

export async function inspectUploadedContinuity(file) {
  const skipped = {status: 'skipped', suspected_seconds: []};
  if (typeof document === 'undefined' || typeof URL === 'undefined' ||
      document.visibilityState !== 'visible' || file.size > MAX_BYTES ||
      (navigator.deviceMemory && navigator.deviceMemory < 4) ||
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency < 4) ||
      navigator.connection?.saveData ||
      ['slow-2g', '2g', '3g'].includes(navigator.connection?.effectiveType)) return skipped;

  const started = performance.now();
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  if (!context) { URL.revokeObjectURL(objectUrl); return skipped; }

  const deadline = () => performance.now() - started > MAX_MS || document.visibilityState !== 'visible';
  const eventOrTimeout = (type, ms = 650) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {cleanup(); reject(new Error('Video decoding was too slow'));}, ms);
    const done = () => {cleanup(); resolve();};
    const failed = () => {cleanup(); reject(new Error('Video decoding failed'));};
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(type, done);
      video.removeEventListener('error', failed);
    };
    video.addEventListener(type, done, {once: true});
    video.addEventListener('error', failed, {once: true});
  });

  async function frameAt(second) {
    if (deadline()) throw new Error('Analysis time budget exceeded');
    const ready = eventOrTimeout('seeked');
    video.currentTime = second;
    await ready;
    context.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    return context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
  }

  // Ignore moving hands and faces in the middle; compare fixed background corners.
  function backgroundDifference(before, after) {
    let total = 0, changed = 0;
    for (let y = 0; y < SAMPLE_HEIGHT; y += 3) {
      for (let x = 0; x < SAMPLE_WIDTH; x += 3) {
        if (x >= 22 && x <= SAMPLE_WIDTH - 23 && y >= 12 && y <= SAMPLE_HEIGHT - 13) continue;
        const i = (y * SAMPLE_WIDTH + x) * 4;
        const diff = (Math.abs(before[i] - after[i]) + Math.abs(before[i+1] - after[i+1]) +
          Math.abs(before[i+2] - after[i+2])) / 3;
        total++;
        if (diff > 85) changed++;
      }
    }
    return total ? changed / total : 0;
  }

  try {
    if (video.readyState < 1) await eventOrTimeout('loadedmetadata', 900);
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration < 5 || duration > MAX_DURATION) return skipped;
    const count = Math.min(8, Math.max(2, Math.floor(duration / 8)));
    const suspected = [];
    for (let index = 1; index <= count; index++) {
      const at = duration * index / (count + 1);
      const before = await frameAt(at);
      const after = await frameAt(Math.min(at + .14, duration - .05));
      // High threshold: only large, simultaneous background changes are flagged.
      if (backgroundDifference(before, after) > .7) suspected.push(Math.round(at * 10) / 10);
      if (deadline()) return skipped;
      // Let browser input/rendering run between pairs.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return {status: suspected.length ? 'possible_discontinuity' : 'no_obvious_anomaly',
      suspected_seconds: suspected};
  } catch {
    return skipped;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

export function scheduleContinuityInspection(file, saveResult) {
  const start = idleDeadline => {
    const task = idleDeadline && (idleDeadline.didTimeout || idleDeadline.timeRemaining() < 7)
      ? Promise.resolve({status:'skipped', suspected_seconds:[]})
      : inspectUploadedContinuity(file);
    void task.then(saveResult).catch(error => {
      console.warn('Optional local continuity result could not be saved:', error.message);
    });
  };
  // An overloaded browser should store "skipped", not start a heavy decode.
  if (typeof requestIdleCallback === 'function') requestIdleCallback(start, {timeout: 2500});
  else setTimeout(start, 750);
}
