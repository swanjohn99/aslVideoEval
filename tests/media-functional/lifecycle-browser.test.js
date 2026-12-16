import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaBrowser, syntheticClip} from './browser-fixture.mjs';

async function openRecorder(page, {failSave = false} = {}) {
  await page.evaluate(async failSave => {
    const {recordCameraVideo} = await import('/unified-recorder.js');
    await recordCameraVideo({countdownSeconds: 0, defaultNoAudio: true,
      onSubmit: async file => {window.mediaProbe.submitted.push(file); if (failSave && window.mediaProbe.submitted.length === 1) throw Error('Simulated save failure');},
      onClose: () => {window.mediaProbe.closed++;}, onError: error => window.mediaProbe.errors.push(error.message)});
  }, failSave);
}
async function recordAndStop(page) {
  await page.getByRole('button', {name: 'Record', exact: true}).click();
  await page.evaluate(() => {
    const recorder = window.mediaProbe.recorders.at(-1);
    if (recorder.fixtureChunks) return;
    return new Promise(resolve => {const data = event => {if (event.data.size) {recorder.removeEventListener('dataavailable', data); resolve();}}; recorder.addEventListener('dataavailable', data);});
  });
  assert.equal(await page.evaluate(() => window.mediaProbe.intervals.size), 1, 'the real recorder owns an active elapsed timer');
  await page.getByRole('button', {name: 'Stop', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Recording ready'}).waitFor();
}
async function playAndSeek(page, selector) {
  return page.evaluate(async selector => {
    const video = document.querySelector(selector); video.muted = true;
    await new Promise((resolve, reject) => {
      const cleanup = () => {video.removeEventListener('ended', ended); video.removeEventListener('error', failed);};
      const ended = () => {cleanup(); resolve();};
      const failed = error => {cleanup(); reject(error instanceof Error ? error : Error('Native video decode failed'));};
      video.addEventListener('ended', ended, {once: true}); video.addEventListener('error', failed, {once: true}); void video.play().catch(failed);
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw Error('Native decoder did not determine a positive duration');
    const target = video.duration / 2;
    await new Promise(resolve => {video.addEventListener('seeked', resolve, {once: true}); video.currentTime = target;});
    video.pause();
    return {duration: video.duration, time: video.currentTime, target};
  }, selector);
}
async function resources(page) {
  return page.evaluate(() => ({tracks: window.mediaProbe.streams.flatMap(stream => stream.getTracks().map(track => track.readyState)), urls: window.mediaProbe.urls.size, intervals: window.mediaProbe.intervals.size, unload: window.mediaProbe.unload.size, closed: window.mediaProbe.closed}));
}

test('native recorder preserves a failed-save clip, previews and seeks it, and releases resources across retakes and closes', {timeout: 120000}, async t => {
  const {page, pageErrors} = await mediaBrowser(t);
  await openRecorder(page, {failSave: true});
  assert.deepEqual(await resources(page), {tracks: ['live'], urls: 0, intervals: 0, unload: 1, closed: 0});
  await recordAndStop(page);
  const seek = await playAndSeek(page, 'dialog video');
  assert.ok(Math.abs(seek.time - seek.target) < 0.15);
  let current = await resources(page);
  assert.ok(current.tracks.length && current.tracks.every(state => state === 'ended'));
  assert.equal(current.intervals, 0);
  assert.equal(current.urls, 1);
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Save failed: Simulated save failure'}).waitFor();
  assert.equal((await resources(page)).urls, 1, 'failed save retains the preview bytes');
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await page.locator('dialog.unified-record-dialog').waitFor({state: 'detached'});
  assert.deepEqual(await page.evaluate(() => ({same: window.mediaProbe.submitted[0] === window.mediaProbe.submitted[1], bytes: window.mediaProbe.submitted[1].size > 0})), {same: true, bytes: true});
  assert.deepEqual(await resources(page), {tracks: ['ended'], urls: 0, intervals: 0, unload: 0, closed: 1});
  await openRecorder(page);
  await recordAndStop(page);
  const oldUrl = await page.evaluate(() => [...window.mediaProbe.urls][0]);
  await page.getByRole('button', {name: 'Record again', exact: true}).click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Record' && !button.disabled));
  assert.equal(await page.evaluate(url => window.mediaProbe.revoked.filter(value => value === url).length, oldUrl), 1);
  await recordAndStop(page);
  await page.getByRole('button', {name: 'Close', exact: true}).click();
  await page.locator('dialog.unified-record-dialog').waitFor({state: 'detached'});
  current = await resources(page);
  assert.ok(current.tracks.every(state => state === 'ended'));
  assert.deepEqual({urls: current.urls, intervals: current.intervals, unload: current.unload, closed: current.closed}, {urls: 0, intervals: 0, unload: 0, closed: 2});
  assert.ok(await page.evaluate(() => window.mediaProbe.requests.every(request => request.audio === false)));
  await page.goto(page.url());
  assert.equal(await page.locator('dialog.unified-record-dialog').count(), 0, 'fresh navigation has no stale recorder view');
  assert.deepEqual(pageErrors, []);
});

test('camera denial can recover, and closing during pending permission or active recording stops every owned track', {timeout: 120000}, async t => {
  const denied = await mediaBrowser(t, {failFirstCamera: true});
  await openRecorder(denied.page);
  await denied.page.getByRole('status').filter({hasText: 'Camera unavailable'}).waitFor();
  await denied.page.getByRole('button', {name: 'Record again', exact: true}).click();
  await denied.page.waitForFunction(() => window.mediaProbe.streams.length === 1);
  await denied.page.getByRole('button', {name: 'Record', exact: true}).click();
  await denied.page.getByRole('button', {name: 'Stop', exact: true}).waitFor();
  await denied.page.getByRole('button', {name: 'Close', exact: true}).click();
  await denied.page.locator('dialog.unified-record-dialog').waitFor({state: 'detached'});
  assert.deepEqual(await resources(denied.page), {tracks: ['ended'], urls: 0, intervals: 0, unload: 0, closed: 1});
  const held = await mediaBrowser(t, {holdCamera: true});
  await held.page.evaluate(() => {void import('/unified-recorder.js').then(({recordCameraVideo}) => recordCameraVideo({countdownSeconds: 0, defaultNoAudio: true, onSubmit: () => {throw Error('closed capture must not submit');}, onClose: () => {window.mediaProbe.closed++;}}));});
  await held.page.waitForFunction(() => typeof window.mediaProbe.releaseCamera === 'function');
  await held.page.getByRole('button', {name: 'Close', exact: true}).click();
  await held.page.locator('dialog.unified-record-dialog').waitFor({state: 'detached'});
  await held.page.evaluate(() => window.mediaProbe.releaseCamera());
  await held.page.waitForFunction(() => window.mediaProbe.streams.length === 1 && window.mediaProbe.streams[0].getTracks().every(track => track.readyState === 'ended'));
  assert.deepEqual(await resources(held.page), {tracks: ['ended'], urls: 0, intervals: 0, unload: 0, closed: 1});
  assert.deepEqual(denied.pageErrors, []);
  assert.deepEqual(held.pageErrors, []);
});

test('native cached playback retries, seeks, clears on navigation, recovers from decode errors and disposes every mount', {timeout: 120000}, async t => {
  const {page, pageErrors} = await mediaBrowser(t);
  const generated = await page.evaluate(syntheticClip);
  assert.ok(generated.bytes > 0);
  assert.deepEqual(generated.fixtureTracks, ['ended']);
  await page.evaluate(async () => {
    const {createPlaybackManager} = await import('/playback-manager.js');
    const {createCachedPlayer} = await import('/cached-player.js');
    const host = document.createElement('section'), video = document.createElement('video'); video.id = 'playback'; video.controls = true; host.append(video); document.body.append(host);
    const probe = window.mediaProbe; probe.saved = new Map(); probe.attempts = 0; probe.unsubscribed = 0; probe.videoErrors = new Set();
    const add = video.addEventListener.bind(video), remove = video.removeEventListener.bind(video);
    video.addEventListener = (type, callback, ...args) => {if (type === 'error') probe.videoErrors.add(callback); return add(type, callback, ...args);};
    video.removeEventListener = (type, callback, ...args) => {if (type === 'error') probe.videoErrors.delete(callback); return remove(type, callback, ...args);};
    probe.mount = () => {
      probe.manager = createPlaybackManager({store: {readBlob: async ({assetId}) => probe.saved.get(assetId), saveLocal: async ({assetId, blob}) => probe.saved.set(assetId, blob)}, getAccountId: () => 'synthetic-student', authorize: async () => true,
        download: async asset => {if (++probe.attempts === 1) throw Error('Simulated transport failure'); if (asset.id === 'corrupt') return new Blob(['not a video']); if (asset.id === 'pending') {probe.pendingStarted = true; return new Promise(resolve => {probe.releasePending = () => resolve(probe.clip);});} return probe.clip;},
        subscribeRevocations: () => () => {probe.unsubscribed++;}, subscribeAccountChanges: () => () => {probe.unsubscribed++;}});
      probe.player = createCachedPlayer({video, playbackManager: probe.manager, onError: error => probe.errors.push(error.message)});
    };
    probe.mount();
    await probe.player.load({id: 'valid', version: 'v1', size: probe.clip.size}).catch(() => {});
  });
  await page.getByRole('button', {name: 'Retry', exact: true}).click();
  await page.waitForFunction(() => window.mediaProbe.player.state === 'ready');
  const seek = await playAndSeek(page, '#playback');
  assert.ok(Math.abs(seek.time - seek.target) < 0.15);
  await page.evaluate(() => {window.mediaProbe.player.clear(); window.mediaProbe.loading = window.mediaProbe.player.load({id: 'pending', version: 'v1', size: window.mediaProbe.clip.size});});
  await page.waitForFunction(() => window.mediaProbe.pendingStarted);
  const cleared = await page.evaluate(async () => {const probe = window.mediaProbe; probe.player.clear(); probe.releasePending(); return {result: await probe.loading, source: document.querySelector('video').getAttribute('src'), urls: probe.urls.size, staleSaved: probe.saved.has('pending')};});
  assert.deepEqual(cleared, {result: null, source: null, urls: 0, staleSaved: false});
  await page.evaluate(() => window.mediaProbe.player.load({id: 'corrupt', version: 'v1'}));
  await page.waitForFunction(() => window.mediaProbe.player.state === 'error');
  assert.equal((await resources(page)).urls, 0);
  for (let cycle = 0; cycle < 3; cycle++) {
    await page.evaluate(async cycle => {const probe = window.mediaProbe; await probe.player.load({id: 'valid-' + cycle, version: 'v1', size: probe.clip.size});}, cycle);
    await page.waitForFunction(() => document.querySelector('video').readyState >= 2);
    const disposed = await page.evaluate(() => {const probe = window.mediaProbe; probe.player.destroy(); probe.player.destroy(); probe.manager.destroy(); probe.manager.destroy(); return {urls: probe.urls.size, errors: probe.videoErrors.size, source: document.querySelector('video').getAttribute('src'), subscriptions: probe.unsubscribed};});
    assert.deepEqual(disposed, {urls: 0, errors: 0, source: null, subscriptions: 2 * (cycle + 1)});
    if (cycle < 2) await page.evaluate(() => window.mediaProbe.mount());
  }
  assert.equal((await resources(page)).intervals, 0);
  assert.equal((await resources(page)).unload, 0);
  assert.deepEqual(pageErrors, []);
});
