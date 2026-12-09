import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CloudflareStorage} from '../web/cloudflare-storage.js';
import {handleLms, HttpError} from '../cloudflare/lms.js';
import {createPlaybackManager} from '../web/playback-manager.js';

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
  const files = ['web/app.js', 'web/quiz-student.js', 'web/lesson-content-editor.js', 'web/cloud-portal.js'];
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


test('committed recording authorizes through the actual Worker route and reuses local bytes', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  const user = {id:'teacher-1'};
  const assetId = 'recording-1', version = 'recording-version';
  let signingRow = null, requests = 0, evictions = 0;
  storage.evictMedia = async () => {evictions++;};
  const env = {
    DB: {
      prepare(sql) {
        let args = [];
        return {
          bind(...values) {args = values; return this;},
          async first() {
            if (sql.includes('SELECT v.* FROM assets')) {
              assert.equal(args[0], assetId);
              assert.equal(args[1], user.id);
              return {id:assetId, owner_id:user.id, object_key:'recording-object'};
            }
            if (sql.includes('FROM media_workflows')) {
              assert.equal(args[0], assetId);
              return null;
            }
            if (sql.includes('SELECT private_jwk,public_jwk')) return signingRow;
            assert.fail('Unexpected SQL: ' + sql);
          },
          async run() {
            assert.match(sql, /INSERT OR IGNORE INTO offline_media_signing_keys/);
            signingRow = {private_jwk:args[0], public_jwk:args[1]};
            return {meta:{changes:1}};
          }
        };
      }
    },
    VIDEOS: {async head(key) {assert.equal(key, 'recording-object'); return {size:5};}}
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests++;
    const url = new URL(path, 'https://studio.test');
    assert.equal(url.searchParams.get('version'), version);
    const req = new Request(url, options);
    try {return await handleLms(req, env, user, url.pathname);}
    catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return Response.json({error:error.message}, {status:error.status});
    }
  });
  const cached = new Blob(['video']);
  const manager = createPlaybackManager({
    store:{readBlob:async () => cached, saveLocal:async () => assert.fail('Should not rewrite local bytes')},
    getAccountId:() => user.id,
    authorize:asset => storage.authorizeMedia(asset.id, {version:asset.version}),
    download:async () => assert.fail('Should not download the just-recorded video')
  });
  try {
    assert.equal(await manager.resolveBlob({id:assetId, version, size:cached.size}), cached);
    assert.equal(requests, 1);
    assert.equal(evictions, 0);
  } finally {manager.destroy();}
});

test('missing media permission route fails closed without falsely revoking the recording', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  let evictions = 0;
  storage.evictMedia = async () => {evictions++;};
  let status = 404;
  t.mock.method(globalThis, 'fetch', async () => status === 200
    ? Response.json({allowed:true, download_available:true}) : new Response(null, {status}));
  await assert.rejects(storage.authorizeMedia('recording-1'), {status:404});
  assert.equal(evictions, 0);
  // A valid response after the route becomes available must not need cache recovery.
  status = 200;
  assert.equal((await storage.authorizeMedia('recording-1')).allowed, true);
});

test('explicit media authorization denials still evict the cache', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  const evicted = [];
  storage.evictMedia = async id => {evicted.push(id);};
  let status = 401;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {status}));
  await assert.rejects(storage.authorizeMedia('recording-1'), {status:401});
  status = 403;
  await assert.rejects(storage.authorizeMedia('recording-2'), {status:403});
  assert.deepEqual(evicted, ['recording-1', 'recording-2']);
});
