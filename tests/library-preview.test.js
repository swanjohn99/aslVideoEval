import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryPreviewPlayer} from '../web/library-preview.js';
import {createMediaSession, bindMediaPlayer} from '../web/media-session.js';
import {createPlaybackManager} from '../web/playback-manager.js';
import {CloudflareStorage} from '../web/cloudflare-storage.js';
import {readFileSync} from 'node:fs';

class Video {
  constructor() {
    this.dataset = {}; this.attributes = new Map(); this.plays = 0;
    this.classList = {add() {}, remove() {}};
  }
  set src(value) {this.attributes.set('src', value);}
  get src() {return this.getAttribute('src') || '';}
  getAttribute(name) {return this.attributes.get(name) || null;}
  setAttribute(name, value) {this.attributes.set(name, value);}
  removeAttribute(name) {this.attributes.delete(name);}
  pause() {}
  load() {}
  async play() {this.plays++;}
}
const flush = async () => {for (let i = 0; i < 12; i++) await Promise.resolve();};
const future = () => {
  let resolve;
  const promise = new Promise(yes => {resolve = yes;});
  return {promise, resolve};
};

test('opening or rendering a library does not download any video; Preview initiates loading', async () => {
  const video = new Video(), pending = future(), requests = [], errors = [];
  const storage = {mode:'cloudflare', mediaUrl:() => '',
    bindPlayer:async (element, id) => {
      requests.push(id);
      await pending.promise;
      element.src = 'blob:cached-' + id;
    }};
  const preview = createLibraryPreviewPlayer({video, storage, onError:error=>errors.push(error)});
  assert.deepEqual(requests, []);
  preview.preview('clip-1');
  await flush();
  assert.deepEqual(requests, ['clip-1']);
  assert.equal(video.src, '');
  pending.resolve(); await flush();
  assert.equal(video.src, 'blob:cached-clip-1');
  assert.equal(video.plays, 1);
  assert.deepEqual(errors, []);
  preview.clear();
  assert.equal(video.src, '');
});

test('closing a preview prevents a late download from resuming playback', async () => {
  const video = new Video(), pending = future();
  const preview = createLibraryPreviewPlayer({video, storage:{
    mode:'cloudflare', mediaUrl:()=>'', bindPlayer:async element => {
      await pending.promise;
      // A real bindMediaPlayer cancels this stale write.
      return element;
    },
  }});
  preview.preview('clip-old');
  await flush();
  preview.clear();
  pending.resolve(); await flush();
  assert.equal(video.plays, 0);
  assert.equal(video.src, '');
});

test('Library Preview and attached feedback share one in-flight download and cached media', async () => {
  const pending = future();
  let downloads = 0;
  const blobs = new Map(), revoked = [];
  const player = createPlaybackManager({
    store: {
      readBlob:async ({assetId,version}) => blobs.get(assetId + ':' + version) || null,
      saveLocal:async ({assetId,version,blob}) => {blobs.set(assetId + ':' + version,blob);}
    },
    getAccountId:()=> 'teacher-library-test',
    authorize:async () => true,
    download:async () => {downloads++; return pending.promise;},
    createObjectURL:()=> 'blob:shared-library',
    revokeObjectURL:url => revoked.push(url)
  });
  const session = createMediaSession({userId:'teacher-library-test', playbackManager:player,
    uploadManager:{}, storage:{records:new Map([['shared-clip',{sourceKey:'v1'}]])}});
  const storage = {mode:'cloudflare',mediaUrl:()=>'',bindPlayer:(element,id,options)=>bindMediaPlayer(element,id,{session,...options})};
  const popup = new Video(), feedback = new Video();
  const preview = createLibraryPreviewPlayer({video:popup,storage});
  try {
    preview.preview('shared-clip');
    const attached = bindMediaPlayer(feedback,'shared-clip',{session});
    await flush();
    assert.equal(downloads, 1);
    assert.equal(popup.src, '');
    pending.resolve(new Blob(['local video']));
    await attached; await flush();
    assert.equal(feedback.src, 'blob:shared-library');
    assert.equal(popup.src, 'blob:shared-library');
    assert.equal(popup.plays, 1);
    preview.clear();
    assert.equal(popup.src, '');
    assert.equal(feedback.src, 'blob:shared-library');
    // Further preview requests reuse stored bytes without any new download.
    preview.preview('shared-clip'); await flush();
    assert.equal(downloads, 1);
    assert.equal(popup.src, 'blob:shared-library');
  } finally {
    preview.clear();
    session.dispose();
    player.destroy();
  }
  assert.ok(revoked.length > 0);
});

test('attached feedback, Library Preview and timestamp handoff share the same versioned local media', async () => {
  const owner = 'shared-cache-test-' + crypto.randomUUID();
  const files = new Map(), pending = future();
  let downloads = 0, writes = 0, authorizations = 0;
  const storage = new CloudflareStorage();
  storage.user = {id:owner};
  storage.legacyCacheCleanup = Promise.resolve();
  storage.records.set('library-clip', {sourceKey:'source-v3'});
  storage.authorizeMedia = async () => {authorizations++;};
  const playbackManager = createPlaybackManager({
    store: {
      readBlob:async ({assetId,version}) => files.get(assetId + ':' + version) || null,
      saveLocal:async ({assetId,version,blob}) => {writes++; files.set(assetId + ':' + version,blob);}
    },
    getAccountId:() => owner,
    authorize:async () => {authorizations++; return true;},
    download:async () => {downloads++; return pending.promise;},
    createObjectURL:() => 'blob:single-shared-clip',
    revokeObjectURL:() => {}
  });
  const session = createMediaSession({userId:owner,storage,playbackManager,uploadManager:{}});
  storage.mediaSession = session;
  const popup = new Video(), feedback = new Video();
  const preview = createLibraryPreviewPlayer({video:popup,storage});
  try {
    // Both actions are explicit: neither player fetches merely by existing.
    assert.equal(downloads, 0);
    preview.preview('library-clip');
    const attached = storage.bindPlayer(feedback,'library-clip');
    const cacheOnAttach = storage.cacheMediaOnDemand('library-clip');
    const timestampHandoff = storage.cachedPlaybackUrl('library-clip');
    const exportBlob = storage.videoBlob('library-clip');
    await flush();
    assert.equal(downloads, 1, 'one download for all four consumers');
    assert.equal(popup.src, '', 'video cannot play before it is fully cached');
    pending.resolve(new Blob(['shared library bytes'],{type:'video/webm'}));
    await Promise.all([attached,cacheOnAttach,timestampHandoff,exportBlob]);
    await flush();
    assert.equal(downloads, 1);
    assert.equal(writes, 1);
    assert.ok(files.has('library-clip:source-v3'));
    assert.equal(popup.src,'blob:single-shared-clip');
    assert.equal(feedback.src,'blob:single-shared-clip');
    assert.equal(await storage.cachedPlaybackUrl('library-clip'), 'blob:single-shared-clip');
    assert.equal(storage.mediaUrl('library-clip'), 'blob:single-shared-clip');
    assert.equal((await storage.videoBlob('library-clip')).size, 20);
    assert.equal(downloads, 1);
    assert.ok(authorizations >= 1, 'a cached legacy URL still checks access');
    preview.clear();
    assert.equal(feedback.src, 'blob:single-shared-clip');
  } finally {
    preview.clear();
    storage.dispose();
    session.dispose();
    playbackManager.destroy();
  }
});

test('loading an assignment does not prefetch unrelated Library or feedback clips', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function cacheCurrentTeacherAssignment()');
  const end = app.indexOf('async function boot()',start);
  assert.ok(start > -1 && end > start);
  const cacheRoutine = app.slice(start, end);
  assert.doesNotMatch(cacheRoutine, /state\.library|feedback\.clips|correction\?\.asset_id|libraryAssets/);
  assert.match(cacheRoutine, /submission\(\)\?\.asset_id/);
  assert.match(app, /storage\.cacheMediaOnDemand\(assetId\)/);
});

test('attaching pending Library feedback reuses its local media without requesting R2', async () => {
  const storage = new CloudflareStorage();
  const owner = 'local-library-test-' + crypto.randomUUID();
  const id = 'local:feedback-id';
  const original = new Blob(['recorded feedback'], {type:'video/webm'});
  let localLoads = 0, remoteLoads = 0, reuploads = 0;
  storage.user = {id:owner};
  storage.lifecycle = {
    localBlob: async requested => {assert.equal(requested,id); return original;},
    localUrl: async requested => {
      assert.equal(requested,id);
      localLoads++;
      storage.mediaUrls.set(id,'blob:already-recorded');
      return 'blob:already-recorded';
    }
  };
  storage.mediaSession = {
    ready:Promise.resolve(),
    acquireUrl:async () => {remoteLoads++; throw new Error('R2 must not be consulted');},
    enqueue:async () => {reuploads++; throw new Error('No second upload is allowed');}
  };
  storage.authorizeMedia = async () => {remoteLoads++; throw new Error('No remote authorization for local media');};
  try {
    assert.equal(await storage.videoBlob(id),original);
    await storage.cacheMediaOnDemand(id);
    assert.equal(storage.mediaUrl(id),'blob:already-recorded');
    assert.equal(await storage.cachedPlaybackUrl(id),'blob:already-recorded');
    assert.equal(localLoads,2);
    assert.equal(remoteLoads,0);
    assert.equal(reuploads,0);
  } finally {storage.dispose();}
});
