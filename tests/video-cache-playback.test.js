import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CloudflareStorage} from '../web/cloudflare-storage.js';

test('all user-facing video players avoid direct /media streaming URLs', () => {
  const files = ['web/app.js', 'web/quiz-student.js', 'web/quiz-editor.js', 'web/cloud-portal.js'];
  for (const file of files) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:video|player|lessonVideo)\.src\s*=\s*['"`]\/media\//,
      file + ' should use a local blob URL instead of streaming media');
  }
});

test('concurrent playback requests share a single local download', async () => {
  const store = new CloudflareStorage();
  let downloads = 0;
  store.videoBlob = async () => { downloads++; return new Blob(['cached-video'], {type: 'video/mp4'}); };
  store.cacheUploadedMedia = async (id, blob) => {
    assert.equal(await blob.text(), 'cached-video');
    const url = 'blob:local-video';
    store.mediaUrls.set(id, url);
    return url;
  };
  try {
    const urls = await Promise.all([store.cachedPlaybackUrl('asset-1'), store.cachedPlaybackUrl('asset-1')]);
    assert.deepEqual(urls, ['blob:local-video', 'blob:local-video']);
    assert.equal(downloads, 1);
  } finally {
    // Mock URLs in this test are not real object URLs.
    store.mediaUrls.clear();
    store.dispose();
  }
});
