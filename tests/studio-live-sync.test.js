import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStudioLiveSync,
  BACKOFF_JITTER_RATIO
} from '../web/studio-live-sync.js';

function createFakeEnvironment({visible = true, focused = true, online = true} = {}) {
  let time = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  const add = (map, evt, fn) => {
    if (!map.has(evt)) map.set(evt, new Set());
    map.get(evt).add(fn);
  };
  const remove = (map, evt, fn) => {
    map.get(evt)?.delete(fn);
  };
  const emit = (map, evt) => {
    for (const fn of [...(map.get(evt) || [])]) fn({});
  };

  const doc = {
    get visibilityState() { return visible ? 'visible' : 'hidden'; },
    hasFocus() { return focused; },
    addEventListener(evt, fn) { add(docListeners, evt, fn); },
    removeEventListener(evt, fn) { remove(docListeners, evt, fn); }
  };
  const win = {
    addEventListener(evt, fn) { add(winListeners, evt, fn); },
    removeEventListener(evt, fn) { remove(winListeners, evt, fn); }
  };
  const nav = {
    get onLine() { return online; }
  };

  return {
    win, doc, nav,
    now: () => time,
    advance(ms) { time += ms; },
    setVisible(v) {
      visible = v;
      emit(docListeners, 'visibilitychange');
    },
    setFocused(f) {
      focused = f;
      emit(winListeners, f ? 'focus' : 'blur');
    },
    setOnline(o) {
      online = o;
      emit(winListeners, o ? 'online' : 'offline');
    },
    activity(evt = 'pointerdown') {
      emit(winListeners, evt);
    },
    setTimeoutImpl(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, {fn, delay: ms});
      return id;
    },
    clearTimeoutImpl(id) {
      timers.delete(id);
    },
    pendingTimers() {
      return [...timers.values()];
    },
    async runNextTimer() {
      const next = [...timers.entries()][0];
      if (!next) return null;
      const [id, entry] = next;
      timers.delete(id);
      time += entry.delay;
      entry.fn();
      await flushAsync();
      return entry.delay;
    }
  };
}

async function flushAsync() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await new Promise(r => setImmediate(r));
  }
}

test('focused-tab gating stops polling on blur/hidden/offline and resumes on focus without calling /api/release', async () => {
  const env = createFakeEnvironment();
  const requests = [];
  const sync = createStudioLiveSync({
    getTarget: () => ({role: 'student', classId: 'c1', itemId: 'l1', mode: 'active', isRecording: false}),
    onSync: async () => ({changed: false}),
    fetchImpl: async url => {
      requests.push(url);
      assert.doesNotMatch(url, /\/api\/release/);
      return new Response(JSON.stringify({classes: [], poll_interval: 30}), {
        status: 200,
        headers: {'ETag': '"v1"', 'X-Poll-Interval': '30'}
      });
    },
    win: env.win, doc: env.doc, nav: env.nav, now: env.now,
    random: () => 0.5,
    setTimeoutImpl: env.setTimeoutImpl,
    clearTimeoutImpl: env.clearTimeoutImpl
  });

  sync.start();
  assert.equal(env.pendingTimers().length, 1);
  assert.equal(env.pendingTimers()[0].delay, 30_000);

  // Blur stops timer completely
  env.setFocused(false);
  assert.equal(env.pendingTimers().length, 0);

  // Focus triggers check + reschedules; immediate visibilitychange within cooldown is deduped
  env.setFocused(true);
  await flushAsync();
  assert.equal(requests.length, 1);
  assert.match(requests[0], /^\/api\/classes-data\/studio\/sync\?/);
  env.setVisible(true);
  await flushAsync();
  assert.equal(requests.length, 1, 'visibilitychange within 5s cooldown must dedup');

  // Hidden stops timer
  env.setVisible(false);
  assert.equal(env.pendingTimers().length, 0);

  // Offline stops timer; reconnect triggers immediate check
  env.setVisible(true);
  env.advance(6000);
  env.setOnline(false);
  assert.equal(env.pendingTimers().length, 0);
  env.setOnline(true);
  await flushAsync();
  assert.equal(requests.length, 2);

  sync.stop();
  assert.equal(env.pendingTimers().length, 0);
});

test('adaptive exponential backoff (30s->60s->120s->240s), ETag 304, jitter bounds, and reset on change', async () => {
  const env = createFakeEnvironment();
  let etag = '"e1"';
  let nextChanged = false;
  const seenHeaders = [];
  const sync = createStudioLiveSync({
    getTarget: () => ({role: 'teacher', activeOnly: true, classId: 'c1', itemId: 'a1', isPrivate: true, mode: 'active'}),
    onSync: async () => ({changed: nextChanged}),
    fetchImpl: async (_url, opts) => {
      seenHeaders.push(opts.headers);
      if (opts.headers?.['If-None-Match'] === etag) {
        return new Response(null, {status: 304, headers: {'ETag': etag, 'X-Poll-Interval': '30'}});
      }
      return new Response(JSON.stringify({classes: [], poll_interval: 30}), {
        status: 200,
        headers: {'ETag': etag, 'X-Poll-Interval': '30'}
      });
    },
    win: env.win, doc: env.doc, nav: env.nav, now: env.now,
    idleMs: 0,
    random: () => 0.5, // zero jitter for exact exponential steps
    setTimeoutImpl: env.setTimeoutImpl,
    clearTimeoutImpl: env.clearTimeoutImpl
  });

  sync.start();
  // Tick 1: 30s -> 200 (unchanged) -> streak=1 -> next delay 60s
  assert.equal(await env.runNextTimer(), 30_000);
  assert.deepEqual(seenHeaders[0], {});
  assert.equal(env.pendingTimers()[0].delay, 60_000);

  // Tick 2: 60s -> 304 -> streak=2 -> next delay 120s
  assert.equal(await env.runNextTimer(), 60_000);
  assert.equal(seenHeaders[1]['If-None-Match'], '"e1"');
  assert.equal(env.pendingTimers()[0].delay, 120_000);

  // Tick 3: 120s -> 304 -> streak=3 -> next delay 240s (capped)
  assert.equal(await env.runNextTimer(), 120_000);
  assert.equal(env.pendingTimers()[0].delay, 240_000);

  // Tick 4: 240s -> 304 -> still capped at 240s
  assert.equal(await env.runNextTimer(), 240_000);
  assert.equal(env.pendingTimers()[0].delay, 240_000);

  // Change detected -> resets backoff to 30s
  etag = '"e2"';
  nextChanged = true;
  assert.equal(await env.runNextTimer(), 240_000);
  assert.equal(env.pendingTimers()[0].delay, 30_000);
  sync.stop();

  // Verify +/- 15% jitter bounds
  for (const [rand, expected] of [[0, Math.round(30_000 * (1 - BACKOFF_JITTER_RATIO))], [1, Math.round(30_000 * (1 + BACKOFF_JITTER_RATIO))]]) {
    const jEnv = createFakeEnvironment();
    const jSync = createStudioLiveSync({
      getTarget: () => ({role: 'student', mode: 'active'}),
      onSync: async () => ({changed: false}),
      fetchImpl: async () => new Response(null, {status: 304}),
      win: jEnv.win, doc: jEnv.doc, nav: jEnv.nav, now: jEnv.now,
      random: () => rand,
      setTimeoutImpl: jEnv.setTimeoutImpl,
      clearTimeoutImpl: jEnv.clearTimeoutImpl
    });
    jSync.start();
    assert.equal(jEnv.pendingTimers()[0].delay, expected);
    jSync.stop();
  }
});

test('event_only mode, X-Poll-Interval: 0, recording pause, null target, idle pause/wake, and 401 pause', async () => {
  const env = createFakeEnvironment();
  let target = {role: 'student', classId: 'c1', itemId: 'closed-assign', mode: 'event_only', isRecording: false};
  let status = 200;
  let pollInterval = '30';
  let calls = 0;

  const sync = createStudioLiveSync({
    getTarget: () => target,
    onSync: async () => ({changed: false}),
    fetchImpl: async () => {
      calls++;
      return new Response(status === 304 ? null : JSON.stringify({classes: []}), {
        status,
        headers: {'ETag': '"t"', 'X-Poll-Interval': pollInterval}
      });
    },
    win: env.win, doc: env.doc, nav: env.nav, now: env.now,
    idleMs: 120_000,
    setTimeoutImpl: env.setTimeoutImpl,
    clearTimeoutImpl: env.clearTimeoutImpl
  });

  // event_only: no periodic timer, but manual/reexpand/focus still works
  sync.start();
  assert.equal(env.pendingTimers().length, 0);
  await sync.trigger('reexpand');
  assert.equal(calls, 1);
  assert.equal(env.pendingTimers().length, 0);

  // Switch to active mode
  target = {role: 'student', classId: 'c1', itemId: 'open-lesson', mode: 'active', isRecording: false};
  sync.targetChanged();
  assert.equal(env.pendingTimers().length, 1);

  // Recording blocks checks & timer
  target.isRecording = true;
  sync.targetChanged();
  assert.equal(env.pendingTimers().length, 0);
  await sync.trigger('manual');
  assert.equal(calls, 1);

  // Finishing recording + user activity restarts polling
  target.isRecording = false;
  env.activity('pointerdown');
  assert.equal(env.pendingTimers().length, 1);

  // Idle stops timer until user interacts (wake check)
  env.advance(121_000);
  await env.runNextTimer();
  assert.equal(calls, 1, 'timer tick while idle must not fetch');
  assert.equal(env.pendingTimers().length, 0);
  env.activity('keydown');
  await flushAsync();
  assert.equal(calls, 2, 'activity waking from idle must check immediately');

  // X-Poll-Interval: 0 disables periodic timer completely
  pollInterval = '0';
  await env.runNextTimer();
  assert.equal(calls, 3);
  assert.equal(env.pendingTimers().length, 0);

  // 401 pauses checks until explicit user focus/interaction
  pollInterval = '30';
  status = 401;
  await sync.trigger('manual');
  assert.equal(sync.state().authPaused, true);
  assert.equal(env.pendingTimers().length, 0);

  // null target disables checks cleanly
  status = 200;
  target = null;
  env.setFocused(true);
  await flushAsync();
  assert.equal(env.pendingTimers().length, 0);

  sync.stop();
});
