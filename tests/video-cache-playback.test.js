import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CloudflareStorage} from '../web/cloudflare-storage.js';

test('uploads wait for module initialization rather than selecting legacy transport', async () => {
  const storage = Object.create(CloudflareStorage.prototype);
  let finish, enqueued = false;
  storage.mediaSession = {ready:new Promise(resolve => {finish = resolve;}), queueAvailable:false,
    enqueue:async () => {enqueued = true; return {pending:true,job_id:'local-job'};}};
  storage.lifecycle = {stageStudent:async () => {enqueued = true; return {pending:true,job_id:'local-job'};}};
  const request = storage.request('/api/student/submit', {body:new Blob(['video']),
    headers:{'X-Assignment-Id':'assignment'}});
  await Promise.resolve();
  assert.equal(enqueued, false);
  storage.mediaSession.queueAvailable = true;
  finish();
  assert.deepEqual(await request, {pending:true,job_id:'local-job'});
});

test('account changes during media initialization abort the upload', async () => {
  const storage = Object.create(CloudflareStorage.prototype);
  let finish;
  storage.mediaSession = {ready:new Promise(resolve => {finish = resolve;})};
  const pending = storage.waitForMediaQueue();
  storage.mediaSession = null;
  finish();
  await assert.rejects(pending, /account changed/);
});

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
