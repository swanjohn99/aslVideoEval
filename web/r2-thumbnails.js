import {createThumbnailPair} from './local-thumbnails.js';

// Private thumbnail API: small JPEGs can be loaded without retrieving videos.
// Every request is authenticated on the Worker; no public R2 URLs are used.
export function thumbnailEndpoint(assetId, size) {
  if (!['small', 'large'].includes(size)) throw new TypeError('Invalid thumbnail size.');
  return `/api/thumbnails/${encodeURIComponent(assetId)}/${size}`;
}

export function createR2ThumbnailManager({
  getAccountId, fetcher = (...args) => fetch(...args),
  generate = createThumbnailPair, onUpdated = () => {},
} = {}) {
  if (typeof getAccountId !== 'function') throw new TypeError('An account getter is required.');
  const jobs = new Map();

  async function checkMissing(id, owner) {
    const missing = [];
    for (const size of ['small', 'large']) {
      const response = await fetcher(thumbnailEndpoint(id, size), {
        method:'HEAD', credentials:'same-origin', cache:'no-store'
      });
      if (String(getAccountId() || '') !== owner) throw new Error('The signed-in account changed.');
      if (response.status === 404 || response.headers?.get('X-Thumbnail-Missing') === '1') missing.push(size);
      else if (!response.ok) throw new Error(`Could not check ${size} thumbnail (HTTP ${response.status}).`);
    }
    return missing;
  }

  function schedule(id, getPair) {
    id = String(id || '');
    const owner = String(getAccountId() || '');
    if (!owner || !id || id.startsWith('local:')) return Promise.resolve({uploaded:[]});
    const key = JSON.stringify([owner,id]);
    if (jobs.has(key)) return jobs.get(key);
    const task = (async () => {
      const missing = await checkMissing(id, owner);
      if (!missing.length) return {uploaded:[]};
      const pair = await getPair();
      const uploaded = [];
      for (const size of missing) {
        if (String(getAccountId() || '') !== owner) throw new Error('The signed-in account changed.');
        const blob = pair?.[size];
        if (!(blob instanceof Blob) || !blob.size || blob.type !== 'image/jpeg')
          throw new Error(`Could not generate ${size} JPEG thumbnail.`);
        const result = await fetcher(thumbnailEndpoint(id,size), {
          method:'PUT', credentials:'same-origin', cache:'no-store',
          headers:{'Content-Type':'image/jpeg'}, body:blob
        });
        if (!result.ok) throw new Error(`Could not upload ${size} thumbnail (HTTP ${result.status}).`);
        uploaded.push(size);
      }
      if (String(getAccountId() || '') === owner && uploaded.length) onUpdated(id,uploaded);
      return {uploaded};
    })();
    jobs.set(key,task);
    void task.finally(() => {if (jobs.get(key) === task) jobs.delete(key);}).catch(() => {});
    return task;
  }

  return {
    url: thumbnailEndpoint,
    uploadFromBlob: (id,blob) => schedule(id, () => generate(blob)),
    // Called only AFTER a Preview player has bound its fully downloaded,
    // persistent local video. We HEAD the images first and read video bytes
    // only if an image is missing; never from ordinary Library rendering.
    backfillAfterPreview: (id,readCachedVideo) => schedule(id,async () => generate(await readCachedVideo())),
    reset: () => jobs.clear(),
  };
}
