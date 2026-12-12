import {cachedThumbnailUrl, localThumbnailUrl} from './local-thumbnails.js';

export class CloudCacheStorage {
  constructor() {
    this.mode = 'cloudflare';
    this.mediaUrls = new Map();
    this.mediaDownloads = new Map();
  }
  mediaUrl(id) {return this.mediaUrls.get(id) || '';}
  async cacheUploadedMedia(id, blob) {
    const session=this.mediaSession,owner=this.user?.id;
    await session?.ready;
    const store=session?.store;
    if(!owner||session!==this.mediaSession||!store)throw new Error('Persistent local media storage is unavailable.');
    const alias=await store.getAssetAlias(id,owner);
    const retained=alias?.mediaId?await store.readBlob(alias.mediaId,owner):null;
    if(!retained){
      const record=this.records?.get(id);
      const sourceKey=String(record?.sourceKey||record?.source_key||record?.version||record?.etag||id);
      if(!await store.getMedia(id,owner))
        await store.saveLocal({id,blob,owner,kind:'download',disposable:true,metadata:{assetId:id,sourceKey}});
      await store.fingerprintMedia(id,owner);
      blob=await store.readBlob(id,owner);
      if(!blob)throw new Error('Cached media is unavailable.');
    }else blob=retained;
    if(session!==this.mediaSession||owner!==this.user?.id)throw new Error('Account changed.');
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
