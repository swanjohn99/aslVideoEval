const cacheName = 'still-local-thumbnails-v1';
const thumbnailUrls = new Map();
const thumbnailJobs = new Map();

function thumbnailRequest(key) {
  return new Request(new URL(`/browser-thumbnails/${encodeURIComponent(key)}.jpg`, location.origin));
}

function waitFor(target, success, failure = 'error') {
  return new Promise((resolve, reject) => {
    const done = () => {cleanup(); resolve();};
    const failed = () => {cleanup(); reject(new Error('The browser could not read this video for a thumbnail.'));};
    const cleanup = () => {
      target.removeEventListener(success, done);
      target.removeEventListener(failure, failed);
    };
    target.addEventListener(success, done, {once: true});
    target.addEventListener(failure, failed, {once: true});
  });
}

// Decode and seek once, then render both resolutions. Video never leaves
// the browser for thumbnail generation.
async function renderThumbnailSizes(videoBlob, sizes) {
  if (!(videoBlob instanceof Blob) || !videoBlob.size) throw new Error('No video is available for thumbnail generation.');
  const source = URL.createObjectURL(videoBlob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const metadata = waitFor(video, 'loadedmetadata');
    video.src = source;
    await metadata;
    const target = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1, video.duration * .1) : 0;
    if (target > 0) {
      const seeked = waitFor(video, 'seeked');
      video.currentTime = target;
      await seeked;
    } else if (video.readyState < 2) {
      await waitFor(video, 'loadeddata');
    }
    if (!video.videoWidth || !video.videoHeight) throw new Error('The video has no readable picture for a thumbnail.');
    const images = {};
    for (const [name, {width, height, quality}] of Object.entries(sizes)) {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is unavailable for thumbnail generation.');
      context.fillStyle = '#0b1110'; context.fillRect(0, 0, width, height);
      const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
      const drawWidth = video.videoWidth * scale, drawHeight = video.videoHeight * scale;
      context.drawImage(video, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      images[name] = await new Promise((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error('The browser could not create a thumbnail.')), 'image/jpeg', quality));
    }
    return images;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(source);
  }
}

async function renderThumbnail(videoBlob) {
  return (await renderThumbnailSizes(videoBlob, {original:{width:320,height:180,quality:.82}})).original;
}

export function cachedThumbnailUrl(key) {
  return thumbnailUrls.get(String(key)) || '';
}

export async function forgetLocalThumbnail(key) {
  key = String(key);
  const url = thumbnailUrls.get(key);
  if (url) URL.revokeObjectURL(url);
  thumbnailUrls.delete(key);
  thumbnailJobs.delete(key);
  if ('caches' in globalThis) await (await caches.open(cacheName)).delete(thumbnailRequest(key));
}

export async function localThumbnailUrl(key, videoBlob = null) {
  key = String(key);
  const epoch = thumbnailEpoch;
  if (thumbnailUrls.has(key)) return thumbnailUrls.get(key);
  if (!thumbnailJobs.has(key)) {
    const task = (async () => {
      if (!('caches' in globalThis)) throw new Error('Local thumbnail storage is unavailable.');
      const cache = await caches.open(cacheName);
      const request = thumbnailRequest(key);
      let response = await cache.match(request);
      if (!response) {
        if (!videoBlob) return '';
        const thumbnail = await renderThumbnail(videoBlob);
        if (thumbnailJobs.get(key) !== task) return '';
        response = new Response(thumbnail, {headers: {'Content-Type': 'image/jpeg'}});
        await cache.put(request, response.clone());
        if (thumbnailJobs.get(key) !== task) {
          if (!thumbnailJobs.has(key)) await cache.delete(request);
          return '';
        }
      }
      const url = URL.createObjectURL(await response.blob());
      if (epoch !== thumbnailEpoch || thumbnailJobs.get(key) !== task) {URL.revokeObjectURL(url); return '';}
      thumbnailUrls.set(key, url);
      return url;
    })().finally(() => {if(thumbnailJobs.get(key) === task)thumbnailJobs.delete(key);});
    thumbnailJobs.set(key, task);
  }
  return thumbnailJobs.get(key);
}

// Invalidate in-flight reads before releasing account-owned object URLs.
let thumbnailEpoch = 0;
export function releaseLocalThumbnailUrls() {
  thumbnailEpoch++;
  for (const url of thumbnailUrls.values()) URL.revokeObjectURL(url);
  thumbnailUrls.clear();
  thumbnailJobs.clear();
}
