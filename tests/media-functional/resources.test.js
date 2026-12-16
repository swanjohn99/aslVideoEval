import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaBrowser} from './browser-fixture.mjs';

// Keep both DOM targets and the event sources alive across mounts. Navigating
// the browser to a fresh document between cycles would hide resource leaks.
async function installPlayback() {
  const {createCachedPlayer} = await import('/cached-player.js');
  const {createPlaybackManager} = await import('/playback-manager.js');
  const probe = window.mediaProbe;
  const subscriptions = new Set(), timers = new Set(), errors = new Set();
  const subscribe = callback => {
    subscriptions.add(callback);
    return () => subscriptions.delete(callback);
  };
  const videos = ['primary', 'secondary'].map(id => {
    const host = document.createElement('div');
    const video = document.createElement('video');
    video.id = id;
    video.muted = true;
    video.loop = true; // Keep playback active through navigation even on a busy runner.
    host.append(video);
    document.body.append(host);
    const add = video.addEventListener.bind(video), remove = video.removeEventListener.bind(video);
    video.addEventListener = (type, listener, ...args) => {
      if (type === 'error') errors.add(listener);
      return add(type, listener, ...args);
    };
    video.removeEventListener = (type, listener, ...args) => {
      if (type === 'error') errors.delete(listener);
      return remove(type, listener, ...args);
    };
    return video;
  });
  probe.snapshot = () => ({
    urls: probe.urls.size, timers: timers.size, subscriptions: subscriptions.size, listeners: errors.size,
    statuses: document.querySelectorAll('.cached-player-status').length,
    sources: videos.map(video => video.getAttribute('src')),
    paused: videos.map(video => video.paused)
  });
  probe.mount = async cycle => {
    const asset = {id: 'recording-' + cycle, version: 'v1'};
    const unexpected = () => {throw Error('Expected only offline cached playback');};
    const now = 1800000000000;
    const manager = createPlaybackManager({
      store: {readBlob: async () => probe.clip, saveLocal: unexpected},
      getAccountId: () => 'student', authorize: unexpected, download: unexpected,
      isOffline: () => true, now: () => now,
      loadGrant: async ({assetId, accountId, version}) => ({assetId, accountId, version, issuedAt: now, expiresAt: now + 600000}),
      verifyOfflineGrant: async () => true,
      subscribeRevocations: subscribe, subscribeAccountChanges: subscribe,
      setTimeoutFn(callback, delay) {
        const id = setTimeout(callback, delay);
        timers.add(id);
        return id;
      },
      clearTimeoutFn(id) {timers.delete(id); clearTimeout(id);}
    });
    const players = videos.map(video => createCachedPlayer({
      video, playbackManager: manager, onError: error => probe.errors.push(error.message)
    }));
    await Promise.all(players.map(player => player.load(asset, {autoplay: true})));
    const playing = probe.snapshot();
    players[0].clear();
    players[0].destroy();
    const remaining = probe.snapshot();
    players[1].destroy();
    const beforeManager = probe.snapshot();
    manager.destroy();
    return {playing, remaining, beforeManager, afterManager: probe.snapshot()};
  };
}

async function record(page, cycle) {
  await page.evaluate(async () => {
    const {recordCameraVideo} = await import('/unified-recorder.js');
    const probe = window.mediaProbe;
    probe.clip = null;
    await recordCameraVideo({
      countdownSeconds: 0, defaultNoAudio: true,
      onSubmit: file => {probe.clip = file;},
      onClose: () => {probe.closed++;},
      onError: error => probe.errors.push(error.message)
    });
  });
  const button = name => page.getByRole('button', {name, exact: true});
  await button('Record').click();
  await page.waitForFunction(() => window.mediaProbe.recorders.at(-1)?.fixtureChunks > 0);
  const active = await page.evaluate(() => {
    const probe = window.mediaProbe;
    return [probe.streams.at(-1).getVideoTracks()[0].readyState, probe.intervals.size, probe.unload.size];
  });
  assert.deepEqual(active, ['live', 1, 1]);
  await button('Stop').click();
  await page.getByRole('status').filter({hasText: 'Recording ready'}).waitFor();
  assert.equal(await page.evaluate(() => window.mediaProbe.urls.size), 1);
  await button('Save').click();
  await page.locator('dialog.unified-record-dialog').waitFor({state: 'detached'});
  const closed = await page.evaluate(() => {
    const probe = window.mediaProbe;
    return {
      saved: probe.clip?.size > 0, closed: probe.closed, streams: probe.streams.length, recorders: probe.recorders.length,
      ended: probe.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')),
      detached: probe.recorders.every(r => r.state === 'inactive' && !r.onstop && !r.onerror && !r.ondataavailable),
      intervals: probe.intervals.size, unload: probe.unload.size, urls: probe.urls.size
    };
  });
  assert.deepEqual(closed, {
    saved: true, closed: cycle, streams: cycle, recorders: cycle,
    ended: true, detached: true, intervals: 0, unload: 0, urls: 0
  });
}

test('record, share offline playback, navigate away and dispose without accumulating resources', {timeout: 120000}, async t => {
  const {page, pageErrors} = await mediaBrowser(t);
  await page.evaluate(installPlayback);
  const idle = {
    urls: 0, timers: 0, subscriptions: 0, listeners: 0, statuses: 0,
    sources: [null, null], paused: [true, true]
  };
  for (let cycle = 1; cycle <= 3; cycle++) {
    await record(page, cycle);
    const {playing, remaining, beforeManager, afterManager} = await page.evaluate(cycle => window.mediaProbe.mount(cycle), cycle);
    const url = playing.sources[0];
    assert.match(url, /^blob:/);
    assert.deepEqual(playing, {
      urls: 1, timers: 1, subscriptions: 2, listeners: 2, statuses: 2,
      sources: [url, url], paused: [false, false]
    });
    assert.deepEqual(remaining, {
      urls: 1, timers: 1, subscriptions: 2, listeners: 1, statuses: 1,
      sources: [null, url], paused: [true, false]
    });
    assert.deepEqual(beforeManager, {...idle, timers: 1, subscriptions: 2});
    assert.deepEqual(afterManager, idle);
    const {created, revoked, errors} = await page.evaluate(() => {
      const {created, revoked, errors} = window.mediaProbe;
      return {created, revoked, errors};
    });
    assert.equal(created.length, 2 * cycle, 'one preview and one shared playback URL per cycle');
    assert.deepEqual(revoked, created, 'every URL revoked exactly once in acquisition order');
    assert.deepEqual(errors, []);
    assert.deepEqual(pageErrors, []);
  }
});
