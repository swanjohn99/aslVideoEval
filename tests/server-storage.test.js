import test from 'node:test';
import assert from 'node:assert/strict';

import {ServerStorage} from '../web/server-storage.js';

test('server video URLs are exposed only after the media is stored in Cache Storage', async () => {
  const priorLocation = globalThis.location;
  const priorCaches = globalThis.caches;
  const entries = new Map();
  globalThis.location = new URL('http://localhost/');
  globalThis.caches = {
    async open() {
      return {
        async put(request, response) { entries.set(request.url, response.clone()); },
        async match(request) { return entries.get(request.url)?.clone(); },
      };
    },
  };

  const storage = new ServerStorage();
  try {
    assert.equal(storage.mediaUrl('asset-1'), '');
    assert.equal(storage.mediaUrl('asset-1', '/thumb'), '/media/asset-1/thumb');

    const video = new Blob(['cached-video'], {type: 'video/mp4'});
    const url = await storage.cacheUploadedMedia('asset-1', video);
    assert.match(url, /^blob:/);
    assert.equal(storage.mediaUrl('asset-1'), url);
    assert.equal(await entries.get('http://localhost/media/asset-1').text(), 'cached-video');
  } finally {
    storage.dispose();
    if (priorLocation === undefined) delete globalThis.location;
    else globalThis.location = priorLocation;
    if (priorCaches === undefined) delete globalThis.caches;
    else globalThis.caches = priorCaches;
  }
});
