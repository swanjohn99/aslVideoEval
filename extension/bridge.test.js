import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./bridge.js', import.meta.url), 'utf8');
function loadBridge(address, { sendError = null, rejectMessage = false, keyCommandResponse = null, platform = 'Win32' } = {}) {
  const listeners = new Map();
  const runtimeListeners = [];
  const timers = new Map();
  const requests = [];
  const posts = [];
  let notice = null;
  let nextTimer = 1;
  const window = {
    addEventListener(name, listener) { listeners.set(name, [...(listeners.get(name) ?? []), listener]); },
    postMessage(message, origin) { posts.push({ message, origin }); },
  };
  const document = {
    documentElement: { append(element) { notice = element; } },
    querySelector(selector) { return selector === '[data-recorder-key-notice]' ? notice : null; },
    createElement() {
      return { dataset: {}, style: {}, remove() { notice = null; } };
    },
  };
  const chrome = {
    runtime: {
      id: 'test-extension',
      lastError: null,
      sendMessage(message, callback) {
        requests.push(message);
        if (sendError) throw sendError;
        if (rejectMessage) return Promise.reject(new Error('Extension context invalidated.'));
        if (message.type === 'recorder-register') callback({ ok: true, value: { sessionId: message.sessionId } });
        else if (message.type === 'recorder-keyboard-enabled') callback({ ok: true, value: true });
        else if (message.type === 'recorder-key-command') callback(keyCommandResponse ?? { ok: true, value: { commandId: message.commandId, status: 'succeeded' } });
        else callback({ ok: true, value: { status: 'arranged' } });
      },
      onMessage: { addListener(listener) { runtimeListeners.push(listener); } },
    },
    storage: { onChanged: { addListener() {} } },
  };
  const location = new URL(address);
  const setTimeout = (callback) => { const id = nextTimer++; timers.set(id, callback); return id; };
  const clearTimeout = (id) => timers.delete(id);
  runInNewContext(source, { window, document, chrome, location, navigator: { platform }, setTimeout, clearTimeout, Error });
  const dispatch = (data, origin = location.origin, eventSource = window) => {
    for (const listener of listeners.get('message') ?? []) listener({ source: eventSource, origin, data });
  };
  const send = (origin = location.origin, eventSource = window) => dispatch({
    channel: 'slide-camera-recorder', direction: 'request', requestId: 'one', action: 'arrange', payload: { slideTabId: 11 },
  }, origin, eventSource);
  const runtimeMessage = (message) => new Promise((resolve) => {
    const keepOpen = runtimeListeners[0]?.(message, { id: 'test-extension' }, resolve);
    if (keepOpen !== true) resolve(undefined);
  });
  const fireTimers = () => { for (const callback of [...timers.values()]) callback(); };
  const pagehide = () => { for (const listener of listeners.get('pagehide') ?? []) listener(); };
  const press = (overrides = {}) => {
    let prevented = 0;
    let stopped = 0;
    const event = {
      key: '#', code: 'Digit3', keyCode: 51, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
      defaultPrevented: false, repeat: false, isComposing: false, composedPath: () => [],
      preventDefault() { prevented += 1; },
      stopImmediatePropagation() { stopped += 1; },
      ...overrides,
    };
    for (const listener of listeners.get('keydown') ?? []) listener(event);
    return { prevented, stopped };
  };
  return { listeners, requests, posts, send, dispatch, runtimeMessage, fireTimers, pagehide, press, getNotice: () => notice?.textContent ?? null };
}

test('local recorder ports and deployed recorder pages can reach the extension', () => {
  for (const address of ['http://127.0.0.1:4173/', 'http://127.0.0.1:53921/', 'https://www.hudsongetaways.com/sliderecorder', 'https://www.hudsongetaways.com/sliderecorder/subpage']) {
    const bridge = loadBridge(address);
    bridge.send();
    const pageRequests = bridge.requests.filter(({ type }) => type === 'recorder-bridge');
    assert.equal(pageRequests.length, 1, address);
    assert.equal(pageRequests[0].payload.slideTabId, 11);
    assert.equal(bridge.posts[0].origin, new URL(address).origin);
    assert.equal(bridge.posts[0].message.ok, true);
  }
});

test('other hosts, the old alias, and other deployed paths cannot install the bridge', () => {
  for (const address of ['http://localhost:4173/', 'https://127.0.0.1:4173/', 'https://swanjohn99.github.io/sliderecorder/', 'https://www.hudsongetaways.com/', 'https://www.hudsongetaways.com/sliderecorder-other/', 'https://example.com/sliderecorder/']) {
    const bridge = loadBridge(address);
    assert.equal(bridge.listeners.size, 0, address);
    bridge.send();
    assert.equal(bridge.requests.length, 0);
  }
});

test('page-to-extension requests reject messages from other origins and frames', () => {
  const bridge = loadBridge('https://www.hudsongetaways.com/sliderecorder/');
  bridge.send('https://example.com');
  bridge.send('http://127.0.0.1:4173');
  bridge.send('https://www.hudsongetaways.com', {});
  assert.equal(bridge.requests.filter(({ type }) => type === 'recorder-bridge').length, 0);
});

test('extension requests make a complete page round trip exactly once', async () => {
  const bridge = loadBridge('https://www.hudsongetaways.com/sliderecorder/');
  let responses = 0;
  const result = bridge.runtimeMessage({ type: 'recorder-page-request', requestId: 'geometry-1', action: 'get-geometry' }).then((value) => {
    responses += 1;
    return value;
  });
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.posts.at(-1))), {
    message: { channel: 'slide-camera-recorder', direction: 'extension-request', requestId: 'geometry-1', action: 'get-geometry' },
    origin: 'https://www.hudsongetaways.com',
  });
  bridge.dispatch({ channel: 'slide-camera-recorder', direction: 'extension-response', requestId: 'geometry-1', ok: true, value: { width: 1200 } }, 'https://example.com');
  bridge.dispatch({ channel: 'slide-camera-recorder', direction: 'extension-response', requestId: 'geometry-1', ok: true, value: { width: 1200 } });
  assert.deepEqual(JSON.parse(JSON.stringify(await result)), { ok: true, value: { width: 1200 } });
  bridge.dispatch({ channel: 'slide-camera-recorder', direction: 'extension-response', requestId: 'geometry-1', ok: false, error: 'late' });
  assert.equal(responses, 1);
});

test('recorder commands preserve their payload on the exact page origin', async () => {
  const bridge = loadBridge('https://www.hudsongetaways.com/sliderecorder/');
  const response = await bridge.runtimeMessage({ type: 'recorder-page-command', action: 'select-layout', payload: { position: 2 } });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true });
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.posts.at(-1))), {
    message: { channel: 'slide-camera-recorder', direction: 'command', action: 'select-layout', payload: { position: 2 } },
    origin: 'https://www.hudsongetaways.com',
  });
});

test('acknowledges a command once and deduplicates the same command ID in the recorder bridge', async () => {
  const bridge = loadBridge('https://www.hudsongetaways.com/sliderecorder/');
  const sessionId = bridge.requests.find(({ type }) => type === 'recorder-register').sessionId;
  const message = { type: 'recorder-page-command', targetSessionId: sessionId, commandId: 'dedupe-command-1', action: 'PAUSE' };
  const first = bridge.runtimeMessage(message);
  const duplicate = bridge.runtimeMessage(message);
  assert.equal(bridge.posts.filter(({ message: item }) => item.direction === 'command' && item.commandId === 'dedupe-command-1').length, 1);
  bridge.dispatch({
    channel: 'slide-camera-recorder', direction: 'command-response', commandId: 'dedupe-command-1',
    status: 'succeeded', operation: 'PAUSE', state: 'paused', message: 'Recording paused.',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await first)), JSON.parse(JSON.stringify(await duplicate)));
  const cached = await bridge.runtimeMessage(message);
  assert.equal(cached.status, 'succeeded');
  assert.equal(bridge.posts.filter(({ message: item }) => item.direction === 'command' && item.commandId === 'dedupe-command-1').length, 1);
});

test('Windows Ctrl+Shift+2–3 are relayed while endpoint and unrelated keys are untouched', () => {
  const bridge = loadBridge('http://127.0.0.1:59972/');
  for (const key of ['2', '3']) assert.deepEqual(bridge.press({ key, code: `Digit${key}`, ctrlKey: true, shiftKey: true }), { prevented: 1, stopped: 1 });
  assert.deepEqual(bridge.press({ key: '@', code: 'Digit2', ctrlKey: true, shiftKey: true }), { prevented: 1, stopped: 1 });
  const commands = bridge.requests.filter(({ type }) => type === 'recorder-key-command');
  assert.deepEqual(commands.map(({ key }) => key), ['2', '3', '2']);
  for (const overrides of [{ key: ' ', code: 'Space', ctrlKey: false, shiftKey: false }, { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: false, shiftKey: false }, { key: 'R', code: 'KeyR', ctrlKey: false, shiftKey: false }, { key: 'P', code: 'KeyP', ctrlKey: false, shiftKey: false }, { key: '1', code: 'Digit1', ctrlKey: true, shiftKey: true }, { key: '4', code: 'Digit4', ctrlKey: true, shiftKey: true }, { key: '5', code: 'Digit5', ctrlKey: false, metaKey: true, shiftKey: true }, { key: '6', code: 'Digit6', ctrlKey: false, metaKey: true, shiftKey: true }, { key: '9', code: 'Digit9', ctrlKey: false, metaKey: true, shiftKey: true }, { key: '2', code: 'Digit2', ctrlKey: false, shiftKey: false }, { key: '2', code: 'Digit2', ctrlKey: true, shiftKey: true, altKey: true }, { repeat: true }, { isComposing: true }]) {
    assert.deepEqual(bridge.press(overrides), { prevented: 0, stopped: 0 });
  }
  assert.equal(bridge.requests.filter(({ type }) => type === 'recorder-key-command').length, 3);
});

test('macOS Control+Shift+S/D are relayed and old or endpoint page keys are untouched', () => {
  const bridge = loadBridge('http://127.0.0.1:59972/', { platform: 'MacIntel' });
  for (const key of ['S', 'D']) assert.deepEqual(bridge.press({ key, code: `Key${key}`, ctrlKey: true, shiftKey: true }), { prevented: 1, stopped: 1 });
  for (const overrides of [
    { key: '7', code: 'Digit7', metaKey: true, shiftKey: true, ctrlKey: false },
    { key: '8', code: 'Digit8', metaKey: true, shiftKey: true, ctrlKey: false },
    { key: '2', code: 'Digit2', ctrlKey: true, shiftKey: true },
    { key: '3', code: 'Digit3', ctrlKey: true, shiftKey: true },
    { key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true },
    { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true },
  ]) assert.deepEqual(bridge.press(overrides), { prevented: 0, stopped: 0 });
  assert.deepEqual(bridge.requests.filter(({ type }) => type === 'recorder-key-command').map(({ key }) => key), ['2', '3']);
});

test('a worker error is shown instead of the generic unavailable message', () => {
  const bridge = loadBridge('http://127.0.0.1:59972/', {
    keyCommandResponse: { ok: false, error: 'Tab capture requires a current extension grant.' },
  });
  bridge.press();
  assert.equal(bridge.getNotice(), 'Tab capture requires a current extension grant.');
});

test('extension request errors, timeouts, wrong sources, and page cleanup fail safely', async () => {
  const explicitBridge = loadBridge('http://127.0.0.1:4173/');
  const explicit = explicitBridge.runtimeMessage({ type: 'recorder-page-request', requestId: 'explicit', action: 'prepare-view' });
  explicitBridge.dispatch({ channel: 'slide-camera-recorder', direction: 'extension-response', requestId: 'explicit', ok: false, error: 'Composition missing.' });
  assert.deepEqual(JSON.parse(JSON.stringify(await explicit)), { ok: false, error: 'Composition missing.' });

  const timeoutBridge = loadBridge('http://127.0.0.1:4173/');
  const timeout = timeoutBridge.runtimeMessage({ type: 'recorder-page-request', requestId: 'timeout', action: 'get-geometry' });
  timeoutBridge.dispatch({ channel: 'slide-camera-recorder', direction: 'extension-response', requestId: 'timeout', ok: true, value: {} }, undefined, {});
  timeoutBridge.fireTimers();
  assert.match((await timeout).error, /did not respond/);

  const cleanupBridge = loadBridge('http://127.0.0.1:4173/');
  const cleanup = cleanupBridge.runtimeMessage({ type: 'recorder-page-request', requestId: 'cleanup', action: 'prepare-view' });
  cleanupBridge.pagehide();
  assert.match((await cleanup).error, /closed/);

  const invalidatedBridge = loadBridge('http://127.0.0.1:4173/', { sendError: new Error('Extension context invalidated.') });
  invalidatedBridge.send();
  assert.equal(invalidatedBridge.posts.at(-1).message.ok, false);
  assert.match(invalidatedBridge.posts.at(-1).message.error, /Refresh the recorder and detached page/);
});

test('a rejected bridge message reports a single refresh instruction', async () => {
  const bridge = loadBridge('http://127.0.0.1:4173/', { rejectMessage: true });
  bridge.send();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bridge.posts.length, 1);
  assert.equal(bridge.posts[0].message.ok, false);
  assert.match(bridge.posts[0].message.error, /Refresh the recorder and detached page/);
});
