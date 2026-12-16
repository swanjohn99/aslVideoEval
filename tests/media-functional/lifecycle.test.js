import test from 'node:test';
import assert from 'node:assert/strict';
import {createCameraRecorder} from '../../web/camera-recorder.js';
import {createPlaybackManager} from '../../web/playback-manager.js';
import {createCachedPlayer} from '../../web/cached-player.js';

function fakeCapture(t) {
  const original = globalThis.MediaRecorder;
  const instances = [];
  class Recorder {
    static isTypeSupported() {return true;}
    constructor(stream) {this.stream = stream; this.state = 'inactive'; this.mimeType = 'video/webm'; instances.push(this);}
    start() {this.state = 'recording';}
    stop() {this.state = 'inactive';}
  }
  globalThis.MediaRecorder = Recorder;
  t.after(() => {if (original === undefined) delete globalThis.MediaRecorder; else globalThis.MediaRecorder = original;});
  return instances;
}

class Video extends EventTarget {
  constructor() {super(); this.attrs = new Map(); this.errors = new Set(); this.paused = true;}
  addEventListener(type, callback, options) {if (type === 'error') this.errors.add(callback); super.addEventListener(type, callback, options);}
  removeEventListener(type, callback, options) {if (type === 'error') this.errors.delete(callback); super.removeEventListener(type, callback, options);}
  set src(value) {this.attrs.set('src', value);}
  get src() {return this.attrs.get('src') || '';}
  removeAttribute(name) {this.attrs.delete(name);}
  pause() {this.paused = true;}
  load() {}
  async play() {this.paused = false;}
}
const asset = {id: 'clip', version: 'v1', size: 5};
const deferred = () => {let resolve; const promise = new Promise(yes => {resolve = yes;}); return {promise, resolve};};

// The recorder borrows a stream: the dialog, not this primitive, owns tracks.
test('recorder disposal detaches pending callbacks and permits a fresh take without stopping borrowed tracks', t => {
  const instances = fakeCapture(t), completed = [], errors = [];
  let trackStops = 0;
  const stream = {getTracks: () => [{stop() {trackStops++;}}]};
  const recorder = createCameraRecorder({onComplete: blob => completed.push(blob), onError: error => errors.push(error)});
  recorder.start(stream);
  const old = instances[0], staleStop = old.onstop;
  recorder.dispose();
  assert.equal(old.state, 'inactive');
  assert.equal(old.onstop, null);
  assert.equal(old.onerror, null);
  assert.equal(old.ondataavailable, null);
  recorder.start(stream);
  staleStop();
  assert.equal(recorder.state, 'recording', 'late completion from disposed take cannot complete the new take');
  const current = instances[1];
  current.ondataavailable({data: new Blob(['new take'])});
  recorder.stop(); current.onstop();
  assert.equal(completed.length, 1);
  assert.equal(completed[0].size, 8);
  assert.deepEqual(errors, []);
  recorder.dispose(); recorder.dispose();
  assert.equal(trackStops, 0, 'borrowed tracks remain the caller’s responsibility');
});

test('an empty capture reports failure and disposal allows a successful later recording', t => {
  const instances = fakeCapture(t), completed = [], errors = [];
  const recorder = createCameraRecorder({onComplete: blob => completed.push(blob), onError: error => errors.push(error.message)});
  recorder.start({}); recorder.stop(); instances[0].onstop();
  assert.deepEqual(errors, ['No video was captured.']);
  assert.deepEqual(completed, []);
  recorder.dispose();
  recorder.start({}); instances[1].ondataavailable({data: new Blob(['valid'])});
  recorder.stop(); instances[1].onstop();
  assert.equal(completed[0].size, 5);
  assert.equal(errors.length, 1);
  recorder.dispose();
});

test('repeated player and manager disposal releases URL leases, grant timers and owned subscriptions exactly once', async () => {
  const now = 1_900_000_000_000;
  for (let cycle = 0; cycle < 3; cycle++) {
    const timers = new Map(), revoked = [], video = new Video();
    let unsubscribed = 0, serial = 0, invalidationSubscriptions = 0, playerErrors = 0;
    const manager = createPlaybackManager({
      store: {readBlob: async () => new Blob(['video']), saveLocal: async () => assert.fail('already cached')},
      getAccountId: () => 'student', authorize: async () => assert.fail('offline'), download: async () => assert.fail('offline'),
      isOffline: () => true, now: () => now, verifyOfflineGrant: async () => true,
      loadGrant: async () => ({accountId: 'student', assetId: 'clip', version: 'v1', issuedAt: now, expiresAt: now + 60000}),
      createObjectURL: () => 'blob:owned-' + cycle, revokeObjectURL: url => revoked.push(url),
      setTimeoutFn: callback => {const id = ++serial; timers.set(id, callback); return id;}, clearTimeoutFn: id => timers.delete(id),
      subscribeRevocations: () => () => {unsubscribed++;}, subscribeAccountChanges: () => () => {unsubscribed++;}
    });
    const subscribe = manager.onInvalidate;
    manager.onInvalidate = callback => {invalidationSubscriptions++; const remove = subscribe(callback); return () => {invalidationSubscriptions--; remove();};};
    const player = createCachedPlayer({video, playbackManager: manager, onError: () => {playerErrors++;}});
    await player.load(asset, {autoplay: true});
    assert.equal(video.paused, false);
    assert.equal(video.errors.size, 1);
    assert.equal(timers.size, 1);
    player.destroy(); player.destroy();
    manager.destroy(); manager.destroy();
    assert.equal(video.src, '');
    assert.equal(video.paused, true);
    assert.equal(video.errors.size, 0);
    assert.equal(invalidationSubscriptions, 0);
    assert.equal(unsubscribed, 2);
    assert.equal(timers.size, 0);
    assert.deepEqual(revoked, ['blob:owned-' + cycle]);
    video.dispatchEvent(new Event('error'));
    assert.equal(playerErrors, 0, 'disposed error handler is detached');
    await assert.rejects(player.load(asset), /destroyed/);
    await assert.rejects(manager.resolveBlob(asset), {code: 'DESTROYED'});
  }
});

test('destroying a player during a download aborts its consumer and a late result cannot install or save media', async () => {
  const started = deferred(), download = deferred(), video = new Video(), saved = [], urls = [];
  const manager = createPlaybackManager({
    store: {readBlob: async () => null, saveLocal: async value => saved.push(value)},
    getAccountId: () => 'student', authorize: async () => true,
    download: (_asset, {signal}) => {started.resolve(signal); return download.promise;},
    createObjectURL: () => {urls.push('created'); return 'blob:late';}, revokeObjectURL: () => assert.fail('no URL should exist')
  });
  const player = createCachedPlayer({video, playbackManager: manager});
  const loading = player.load(asset);
  const signal = await started.promise;
  player.destroy(); manager.destroy();
  assert.equal(signal.aborted, true);
  download.resolve(new Blob(['video']));
  assert.equal(await loading, null);
  assert.deepEqual(saved, []);
  assert.deepEqual(urls, []);
  assert.equal(video.src, '');
  assert.equal(video.errors.size, 0);
});
