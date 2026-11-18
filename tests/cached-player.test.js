import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaybackManager} from '../web/playback-manager.js';
import {createCachedPlayer} from '../web/cached-player.js';

class Video extends EventTarget {
  constructor() {super(); this.attrs = new Map(); this.paused = true; this.plays = 0; this.loads = 0;}
  set src(value) {this.attrs.set('src', value);}
  get src() {return this.attrs.get('src') || '';}
  removeAttribute(value) {this.attrs.delete(value);}
  pause() {this.paused = true;}
  load() {this.loads++;}
  async play() {this.paused = false; this.plays++;}
}
const deferred = () => {
  let resolve;
  const promise = new Promise(yes => {resolve = yes;});
  return {promise, resolve};
};
function fixture() {
  let account = 'teacher-a', downloads = 0;
  const pending = deferred(), video = new Video(), events = [], revoked = [];
  const store = {readBlob: async () => null, saveLocal: async () => {}};
  const manager = createPlaybackManager({store, getAccountId: () => account,
    authorize: async () => true,
    download: () => {downloads++; return pending.promise;},
    createObjectURL: () => 'blob:local-' + downloads,
    revokeObjectURL: url => revoked.push(url),
  });
  const player = createCachedPlayer({video, playbackManager: manager, onStateChange: e => events.push(e)});
  return {player, manager, video, events, pending, revoked, setAccount: value => account = value};
}
const asset = {id: 'signed', version: 'v1', size: 5};

test('player waits for the complete local file before assigning a video source', async () => {
  const f = fixture();
  const loading = f.player.load(asset, {autoplay: true});
  assert.equal(f.video.src, '');
  assert.equal(f.player.state, 'loading');
  f.pending.resolve(new Blob(['video']));
  assert.equal(await loading, 'blob:local-1');
  assert.equal(f.video.src, 'blob:local-1');
  assert.equal(f.video.plays, 1);
  assert.ok(f.events.some(e => e.state === 'downloading'));
  f.player.destroy(); f.manager.destroy();
});

test('clearing during a download never installs the stale source', async () => {
  const f = fixture(), loading = f.player.load(asset);
  f.player.clear();
  f.pending.resolve(new Blob(['video']));
  assert.equal(await loading, null);
  assert.equal(f.player.state, 'idle');
  assert.equal(f.video.src, '');
  f.player.destroy(); f.manager.destroy();
});

test('revocation stops playback immediately and prevents a cached URL from lingering', async () => {
  const f = fixture(), pending = f.player.load(asset);
  f.pending.resolve(new Blob(['video']));
  await pending;
  await f.video.play();
  f.manager.invalidateAsset('signed', {reason: 'revoked'});
  assert.equal(f.video.paused, true);
  assert.equal(f.video.src, '');
  assert.equal(f.player.state, 'error');
  assert.deepEqual(f.revoked, ['blob:local-1']);
  f.player.destroy(); f.manager.destroy();
});

test('account switch cancels a playing video and its lease', async () => {
  const f = fixture(), pending = f.player.load(asset);
  f.pending.resolve(new Blob(['video']));
  await pending;
  f.setAccount('teacher-b');
  f.manager.handleAccountChange();
  assert.equal(f.video.src, '');
  assert.equal(f.player.state, 'error');
  assert.deepEqual(f.revoked, ['blob:local-1']);
  f.player.destroy(); f.manager.destroy();
});

test('failed loads can retry without importing upload or Cloudflare modules', async () => {
  const video = new Video(), events = [];
  let attempts = 0;
  const manager = createPlaybackManager({
    store: {readBlob: async () => null, saveLocal: async () => {}}, getAccountId: () => 'x',
    authorize: async () => true,
    download: async () => {if (++attempts === 1) throw new Error('Temporary connection failure'); return new Blob(['video']);},
    createObjectURL: () => 'blob:retry', revokeObjectURL: () => {},
  });
  const player = createCachedPlayer({video, playbackManager: manager, onStateChange: e => events.push(e)});
  await assert.rejects(player.load(asset), /Temporary connection failure/);
  assert.equal(player.state, 'error');
  assert.equal(await player.retry(), 'blob:retry');
  assert.equal(attempts, 2);
  player.clear();
  assert.equal(video.src, '');
  player.destroy(); manager.destroy();
});
