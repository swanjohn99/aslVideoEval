import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryPreviewPlayer} from '../web/library-preview.js';
import {createMediaSession, bindMediaPlayer} from '../web/media-session.js';
import {createPlaybackManager} from '../web/playback-manager.js';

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
