// Physically trim in a worker so all playback starts at zero and stays in sync.
export function trimVideo(blob, start, end) {
  if (![start, end].every(Number.isFinite) || start < 0 || end <= start) return Promise.reject(new Error('Invalid trim range.'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./video-trim-worker.js', import.meta.url), {type: 'module'});
    worker.onerror = event => {worker.terminate(); reject(new Error(event.message || 'Video trimming failed.'));};
    worker.onmessage = ({data}) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(new Blob([data.buffer], {type: 'video/mp4'}));
    };
    worker.postMessage({blob, start, end});
  });
}
