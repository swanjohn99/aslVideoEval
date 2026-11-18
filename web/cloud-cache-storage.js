import {cachedThumbnailUrl, localThumbnailUrl} from './local-thumbnails.js';

export class CloudCacheStorage {
  constructor() {
    this.mode = 'cloudflare';
    this.mediaUrls = new Map();
    this.mediaDownloads = new Map();
    this.mediaCacheName = 'still-cloud-media-v1-signed-out';
    this.storagePersistence = null;
  }
  mediaUrl(id) {return this.mediaUrls.get(id) || '';}
  async mediaCache() {
    if (!('caches' in globalThis)) throw new Error('Chrome local video storage is unavailable.');
    if (!this.storagePersistence) this.storagePersistence = Promise.resolve().then(() => navigator.storage?.persist?.()).catch(() => false);
    await this.storagePersistence;
    return caches.open(this.mediaCacheName);
  }
  async cacheUploadedMedia(id, blob) {
    const store = this.mediaSession?.store;
    if (store?.saveLocal) {
      // PR2's IndexedDB store is the primary durable browser cache.
      const record = this.records?.get(id);
      const sourceKey = String(record?.sourceKey || record?.source_key ||
        record?.object_key || record?.version || record?.etag || id);
      await store.saveLocal({id, blob, owner:this.user?.id, kind:'download',
        disposable:true, metadata:{sourceKey}});
    } else {
      const request = new Request(new URL(`/media/${id}`, location.origin));
      const cache = await this.mediaCache();
      await cache.put(request, new Response(blob, {headers: {'Content-Type': blob.type || 'application/octet-stream'}}));
    }
    const prior = this.mediaUrls.get(id);
    if (prior) URL.revokeObjectURL(prior);
    const url = URL.createObjectURL(blob);
    this.mediaUrls.set(id, url);
    void localThumbnailUrl(id, blob).catch(error => console.warn(`Could not create local thumbnail ${id}:`, error));
    return url;
  }
  thumbnailUrl(id) { return cachedThumbnailUrl(id); }
  async ensureThumbnail(id) {
    const existing = cachedThumbnailUrl(id);
    if (existing) return existing;
    await this.cacheTeacherMedia([id]);
    const mediaUrl = this.mediaUrl(id);
    if (!mediaUrl) return localThumbnailUrl(id);
    const response = await fetch(mediaUrl);
    return localThumbnailUrl(id, await response.blob());
  }
  dispose() { for (const url of this.mediaUrls.values()) URL.revokeObjectURL(url); this.mediaUrls.clear(); }
}
