import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

function event() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    async fire(...args) { for (const listener of listeners) await listener(...args); },
  };
}

const stored = {};
const tabs = [
  { id: 11, title: 'Deck', url: 'https://docs.google.com/presentation/d/abc/present?slide=id.one', windowId: 0, index: 0, active: false },
  { id: 12, title: 'Deck editor', url: 'https://docs.google.com/presentation/d/abc/edit', windowId: 0, index: 1, active: false },
  { id: 13, title: '<img src=x onerror=alert(1)> Wikipedia', url: 'https://en.wikipedia.org/wiki/Camera', windowId: 0, index: 2, active: true },
  { id: 14, title: 'Chrome settings', url: 'chrome://settings/', windowId: 0, index: 3, active: false },
  { id: 15, title: 'Discarded article', url: 'https://example.com/discarded', windowId: 0, index: 4, active: false, discarded: true },
  { id: 16, title: 'Extension page', url: 'chrome-extension://abc/popup.html', windowId: 0, index: 5, active: false },
  { id: 17, title: 'Another article', url: 'http://example.com/article', windowId: 0, index: 6, active: false },
  { id: 20, title: 'Recorder', url: 'http://127.0.0.1:4173/', windowId: 0, index: 7, active: false },
];
stored.recorderSessions = {
  selectedSessionId: 'recorder-session-20',
  sessions: { 'recorder-session-20': { tabId: 20, sessionId: 'recorder-session-20', url: 'http://127.0.0.1:4173/' } },
};
const windowCalls = [];
let nextWindowId = 1;
let failNextCreate = false;
const missingWindowIds = new Set();
const boundsEvents = event();
const focusEvents = event();
const recorderGeometry = {
  left: 0, top: 0, width: 1200, height: 675, outerWidth: 1200, outerHeight: 900,
  innerWidth: 1200, innerHeight: 820, devicePixelRatio: 2, recordingView: true, slidesFraction: 0.65,
};
const removed = event();
const updated = event();
const commands = event();
const sentMessages = [];
const geometryRequests = [];
const deferredGeometry = [];
const capturedTabs = [];
let geometryMode = 'success';
let commandDeliveryMode = 'success';
let captureGrantMode = 'success';

globalThis.chrome = {
  tabCapture: {
    async getMediaStreamId(options) {
      if (captureGrantMode === 'missing') throw new Error('Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.');
      globalThis.__lastTabCaptureOptions = options;
      capturedTabs.splice(0, capturedTabs.length, { tabId: options.targetTabId, status: 'pending' });
      return 'tab-stream-id';
    },
    async getCapturedTabs() { return capturedTabs.map((item) => ({ ...item })); },
  },
  system: {
    display: {
      async getInfo() { return [{ bounds: { left: -1920, top: 0, width: 1920, height: 1080 }, deviceScaleFactor: 2 }, { bounds: { left: 0, top: 0, width: 1920, height: 1080 }, deviceScaleFactor: 1 }]; },
    },
  },
  storage: {
    local: {
      async get(key) { return { [key]: stored[key] }; },
      async set(value) { Object.assign(stored, value); },
    },
    session: {
      async get(key) { return { [key]: stored[key] }; },
      async set(value) { Object.assign(stored, value); },
    },
  },
  tabs: {
    async get(id) {
      const tab = tabs.find((item) => item.id === id);
      if (!tab) throw new Error('No tab');
      const win = tab.windowId === 0
        ? { width: 1200, height: 900 }
        : windowCalls.find(({ kind, id: winId }) => kind === 'create' && winId === tab.windowId)?.window;
      return win ? { ...tab, width: win.width, height: Math.max(1, win.height - 80) } : tab;
    },
    async query() { return tabs; },
    async move(tabId, { windowId, index }) { const tab = tabs.find((item) => item.id === tabId); tab.windowId = windowId; tab.index = index; return [tab]; },
    sendMessage(tabId, message, options, callback) {
      sentMessages.push({ tabId, message, options });
      if (message.type === 'recorder-page-request') {
        geometryRequests.push({ tabId, message, options });
        if (geometryMode === 'defer') deferredGeometry.push(callback);
        else queueMicrotask(() => callback(geometryMode === 'error'
          ? { ok: false, error: 'Recorder page refused geometry.' }
          : { ok: true, value: geometryMode === 'invalid'
            ? { ...recorderGeometry, width: Number.NaN }
            : { ...recorderGeometry, recordingView: message.action === 'prepare-view' ? true : recorderGeometry.recordingView } }));
        return undefined;
      }
      if (message.type === 'recorder-page-command' && commandDeliveryMode === 'error') return Promise.reject(new Error('Receiver missing'));
      if (message.type === 'recorder-page-command' && message.commandId) {
        const state = message.action === 'GET_STATUS' ? (globalThis.__recordingState ?? 'idle')
          : message.action === 'PREPARE_CAPTURE' ? 'armed'
            : message.action === 'START' || message.action === 'RESUME' ? 'recording'
              : message.action === 'PAUSE' ? 'paused'
                : message.action === 'STOP' ? 'armed' : (globalThis.__recordingState ?? 'idle');
        if (message.action !== 'GET_STATUS' && message.action !== 'SELECT_LAYOUT') globalThis.__recordingState = state;
        if (message.action === 'PREPARE_CAPTURE') globalThis.__pageCaptureReady = true;
        const response = {
          commandId: message.commandId, status: 'succeeded', operation: message.action, state, message: 'ok',
          ...(message.action === 'GET_STATUS' ? { pageCapture: globalThis.__pageCaptureReady === true } : {}),
        };
        callback?.(response);
        return Promise.resolve(response);
      }
      callback?.({ ok: true });
      return Promise.resolve({ ok: true });
    },
    onRemoved: removed,
    onUpdated: updated,
  },
  windows: {
    onBoundsChanged: boundsEvents,
    onFocusChanged: focusEvents,
    async get(id, options = {}) {
      if (missingWindowIds.has(id)) throw new Error('No window');
      const win = id === 0
        ? { id: 0, left: -120, top: 30, width: 1200, height: 900, state: 'normal' }
        : windowCalls.find(({ kind, id: winId }) => kind === 'create' && winId === id)?.window;
      if (!win) throw new Error('No window');
      return options.populate ? { ...win, tabs: tabs.filter((item) => item.windowId === id) } : win;
    },
    async create(options) {
      if (failNextCreate) { failNextCreate = false; throw new Error('Window creation failed'); }
      const id = nextWindowId++;
      const tab = tabs.find((item) => item.id === options.tabId);
      tab.windowId = id;
      const window = { id, left: options.left, top: options.top, width: options.width, height: options.height, state: 'normal' };
      windowCalls.push({ kind: 'create', id, options, window });
      return window;
    },
    async update(id, options) {
      windowCalls.push({ kind: 'update', id, options });
      const created = windowCalls.find(({ kind, id: winId }) => kind === 'create' && winId === id)?.window;
      if (created) Object.assign(created, options);
      return { id, ...options };
    },
  },
  runtime: {
    id: 'test-extension',
    getURL(path) { return `chrome-extension://test-extension/${path}`; },
    lastError: null,
    onMessage: event(),
  },
  commands: {
    onCommand: commands,
    async getAll() {
      return [
        { name: 'select-layout-1', description: 'Set recorder layout to Page 50%, camera 50%', shortcut: 'Ctrl+Shift+1' },
        { name: 'select-layout-4', description: 'Set recorder layout to Page only', shortcut: 'Ctrl+Shift+4' },
        { name: 'recording-start-stop', description: 'Authorize, start, or stop the recorder', shortcut: 'Ctrl+Shift+Space' },
        { name: 'recording-pause-resume', description: 'Pause or resume the recorder', shortcut: 'Ctrl+Shift+X' },
      ];
    },
  },
};

await import('./background.js');

const popupSender = { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' };
const recorderSender = () => {
  const tab = tabs.find(({ id }) => id === 20);
  return { id: 'test-extension', frameId: 0, url: tab.url, tab };
};

function request(message, sender = popupSender) {
  return new Promise((resolve) => {
    const listener = globalThis.chrome.runtime.onMessage;
    // Invoke the registered message handler with the service worker's normal callback contract.
    listener.fire(message, sender, resolve);
  });
}

const flushEvents = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a recording command from another focused web tab starts arranged capture and the recorder', async () => {
  stored.arrangementState = {
    status: 'arranged', slideTabId: 11, recorderTabId: 20, recorderWindowId: 0,
    popupWindowId: 7, originalWindowId: 0, originalIndex: 0, message: 'Page arranged.',
  };
  capturedTabs.length = 0;
  globalThis.__recordingState = 'idle';
  const sentBefore = sentMessages.length;
  const response = await request({ type: 'recorder-key-command', commandId: 'command-start-0001', key: 'START_STOP' }, { tab: tabs[0] });
  assert.equal(response.value.status, 'succeeded');
  assert.deepEqual(globalThis.__lastTabCaptureOptions, { targetTabId: 11, consumerTabId: 20 });
  assert.deepEqual(sentMessages.slice(sentBefore).map(({ tabId, message }) => [tabId, message.action]), [
    [20, 'GET_STATUS'],
    [20, 'get-geometry'],
    [20, 'PREPARE_CAPTURE'],
    [20, 'START'],
  ]);
  assert.deepEqual(sentMessages.slice(sentBefore).find(({ message }) => message.action === 'START').message.payload, {
    fullViewportWidth: 1200,
    fullViewportHeight: 595,
    captureViewportWidth: 1200,
    captureViewportHeight: 820,
  });
  assert.deepEqual(sentMessages.slice(sentBefore).find(({ message }) => message.action === 'PREPARE_CAPTURE').message.payload, {
    streamId: 'tab-stream-id',
    fullViewportWidth: 1200,
    fullViewportHeight: 595,
    captureViewportWidth: 1200,
    captureViewportHeight: 820,
  });
});

test('an existing tab capture is remeasured before every new recording', async () => {
  stored.arrangementState = {
    status: 'arranged', slideTabId: 11, recorderTabId: 20, recorderWindowId: 0,
    popupWindowId: 7, originalWindowId: 0, originalIndex: 0, message: 'Page arranged.',
  };
  capturedTabs.splice(0, capturedTabs.length, { tabId: 11, status: 'active' });
  globalThis.__recordingState = 'idle';
  const sentBefore = sentMessages.length;
  const response = await request({ type: 'recorder-key-command', commandId: 'command-active-capture', key: 'START_STOP' }, { tab: tabs[0] });
  assert.equal(response.value.status, 'succeeded');
  const operations = sentMessages.slice(sentBefore).map(({ message }) => message.action);
  assert.deepEqual(operations, ['GET_STATUS', 'get-geometry', 'START']);
  assert.deepEqual(sentMessages.at(-1).message.payload, {
    fullViewportWidth: 1200,
    fullViewportHeight: 595,
    captureViewportWidth: 1200,
    captureViewportHeight: 820,
  });
});

test('an armed picker capture starts without requesting a second extension capture', async () => {
  stored.arrangementState = {
    status: 'arranged', slideTabId: 11, recorderTabId: 20, recorderWindowId: 0,
    popupWindowId: 7, originalWindowId: 0, originalIndex: 0, message: 'Page arranged.',
  };
  capturedTabs.length = 0;
  globalThis.__recordingState = 'armed';
  globalThis.__pageCaptureReady = true;
  globalThis.__lastTabCaptureOptions = null;
  const sentBefore = sentMessages.length;
  const response = await request({ type: 'recorder-key-command', commandId: 'command-picker-armed', key: 'START_STOP' }, { tab: tabs[0] });
  assert.equal(response.value.status, 'succeeded');
  assert.equal(globalThis.__lastTabCaptureOptions, null);
  assert.deepEqual(sentMessages.slice(sentBefore).map(({ message }) => message.action), ['GET_STATUS', 'START']);
  globalThis.__pageCaptureReady = false;
});

test('a missing Chrome capture grant returns the one-time authorization instruction', async () => {
  stored.arrangementState = {
    status: 'arranged', slideTabId: 11, recorderTabId: 20, recorderWindowId: 0,
    popupWindowId: 7, originalWindowId: 0, originalIndex: 0, message: 'Page arranged.',
  };
  capturedTabs.length = 0;
  globalThis.__recordingState = 'idle';
  captureGrantMode = 'missing';
  const response = await request({ type: 'recorder-key-command', commandId: 'command-missing-grant', key: 'START_STOP' }, { tab: tabs[0] });
  captureGrantMode = 'success';
  assert.equal(response.value.status, 'failed');
  assert.equal(response.value.operation, 'START');
  assert.match(response.value.message, /focus the arranged page.*Ctrl\+Shift\+Space.*starts and stops/i);
});

test('the registered first-start command invokes capture with Chrome activeTab authority', async () => {
  stored.arrangementState = {
    status: 'arranged', slideTabId: 11, recorderTabId: 20, recorderWindowId: 0,
    popupWindowId: 7, originalWindowId: 0, originalIndex: 0, message: 'Page arranged.',
  };
  capturedTabs.length = 0;
  globalThis.__recordingState = 'idle';
  await commands.fire('recording-start-stop', tabs[0]);
  assert.equal(globalThis.__recordingState, 'recording');
  assert.deepEqual(globalThis.__lastTabCaptureOptions, { targetTabId: 11, consumerTabId: 20 });
});

test('manifest uses document-start content scripts and restores the authorized first-start command', async () => {
  const manifest = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.permissions, ['tabs', 'activeTab', 'tabCapture', 'storage']);
  assert.equal('host_permissions' in manifest, false);
  assert.equal(manifest.version, '2.2.2');
  assert.equal(manifest.minimum_chrome_version, '127');
  assert.deepEqual(manifest.commands['recording-start-stop'].suggested_key, {
    default: 'Ctrl+Shift+Space', mac: 'MacCtrl+Shift+Space',
  });
  assert.deepEqual(manifest.commands['select-layout-1'].suggested_key, { default: 'Ctrl+Shift+1', mac: 'MacCtrl+Shift+A' });
  assert.deepEqual(manifest.commands['select-layout-4'].suggested_key, { default: 'Ctrl+Shift+4', mac: 'MacCtrl+Shift+F' });
  assert.deepEqual(manifest.content_scripts[0].matches, [
    'http://127.0.0.1/*',
    'https://www.hudsongetaways.com/sliderecorder',
    'https://www.hudsongetaways.com/sliderecorder/*',
    'https://clipresponse-staging.michelle-boruah.workers.dev/slide-recorder',
    'https://clipresponse-staging.michelle-boruah.workers.dev/slide-recorder/*',
    'https://lms.visiblyed.com/slide-recorder',
    'https://lms.visiblyed.com/slide-recorder/*',
  ]);
  assert.deepEqual(manifest.content_scripts[1].exclude_matches, manifest.content_scripts[0].matches);
  assert.equal(manifest.content_scripts[0].all_frames, undefined);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
  assert.deepEqual(manifest.content_scripts[0].js, ['bridge.js']);
  assert.deepEqual(manifest.content_scripts[1].matches, ['http://*/*', 'https://*/*']);
  assert.equal(manifest.content_scripts[1].all_frames, true);
  assert.equal(manifest.content_scripts[1].run_at, 'document_start');
  assert.deepEqual(manifest.content_scripts[1].js, ['layout-keys.js']);
});

test('lists eligible web targets without exposing URLs and rejects removed remote requests', async () => {
  const response = await request({ type: 'get-workspace' });
  assert.equal(response.ok, true);
  assert.deepEqual(response.value.slidesTabs.map(({ id }) => id), [11, 12, 13, 17]);
  assert.deepEqual(response.value.slidesTabs[2], {
    id: 13,
    title: '<img src=x onerror=alert(1)> Wikipedia',
    windowId: 0,
    active: true,
  });
  assert.equal('url' in response.value.slidesTabs[0], false);
  assert.deepEqual(response.value.layoutShortcuts, [
    { position: 1, shortcut: 'Ctrl+Shift+1' },
    { position: 2, shortcut: 'Ctrl+Shift+2' },
    { position: 3, shortcut: 'Ctrl+Shift+3' },
    { position: 4, shortcut: 'Ctrl+Shift+4' },
  ]);

  for (const message of [
    { type: 'get-state' },
    { type: 'connect', tabId: 11 },
    { type: 'disconnect' },
    { type: 'command', command: 'next-slide' },
  ]) {
    const removedFeature = await request(message);
    assert.equal(removedFeature.ok, false);
    assert.match(removedFeature.error, /Unknown extension request/);
  }
});

test('layout keys from the arranged page target only the verified owner recorder', async () => {
  stored.arrangementState = {
    slideTabId: 13,
    recorderTabId: 20,
    recorderWindowId: 0,
    popupWindowId: 50,
    originalWindowId: 0,
    originalIndex: 2,
    status: 'arranged',
    message: 'Page arranged beside the camera.',
  };
  const sentBefore = sentMessages.length;
  const windowsBefore = windowCalls.length;
  for (const position of [1, 2, 3, 4]) {
    const response = await request({ type: 'recorder-key-command', commandId: `layout-command-${position}`, key: String(position) }, { tab: tabs[2] });
    assert.equal(response.value.status, 'succeeded');
    assert.equal(sentMessages.at(-1).tabId, 20);
    assert.equal(sentMessages.at(-1).message.action, 'SELECT_LAYOUT');
    assert.deepEqual(sentMessages.at(-1).message.payload, { position });
  }
  assert.equal(sentMessages.length - sentBefore, 4);
  assert.equal(sentMessages.slice(sentBefore).some(({ tabId }) => tabId === 13), false, 'the presented page never receives commands');
  assert.equal(windowCalls.length, windowsBefore, 'shortcut delivery itself performs no window action');
});

test('registered layout commands select endpoint layouts 1 and 4', async () => {
  stored.arrangementState = {
    slideTabId: 13,
    recorderTabId: 20,
    recorderWindowId: 0,
    popupWindowId: 50,
    originalWindowId: 0,
    originalIndex: 2,
    status: 'arranged',
    message: 'Page arranged beside the camera.',
  };
  for (const position of [1, 4]) {
    await commands.fire(`select-layout-${position}`, tabs[2]);
    assert.equal(sentMessages.at(-1).message.action, 'SELECT_LAYOUT');
    assert.deepEqual(sentMessages.at(-1).message.payload, { position });
  }
});

test('disabled pages are rejected and a missing recorder returns a failed acknowledgment', async () => {
  const valid = {
    slideTabId: 13,
    recorderTabId: 20,
    recorderWindowId: 0,
    popupWindowId: 50,
    originalWindowId: 0,
    originalIndex: 2,
    status: 'arranged',
    message: 'Page arranged beside the camera.',
  };
  const windowsBefore = windowCalls.length;
  const sentBefore = sentMessages.length;
  stored.arrangementState = { ...valid, status: 'idle' };
  const disabled = await request({ type: 'recorder-key-command', commandId: 'disabled-command-1', key: '1' }, { tab: tabs[2] });
  assert.equal(disabled.value.status, 'rejected');
  stored.arrangementState = valid;
  commandDeliveryMode = 'error';
  const failed = await request({ type: 'recorder-key-command', commandId: 'failed-command-001', key: '1' }, { tab: tabs[2] });
  commandDeliveryMode = 'success';
  assert.equal(failed.value.status, 'failed');
  assert.equal(windowCalls.length, windowsBefore);
  assert.equal(sentMessages.slice(sentBefore).filter(({ message }) => message.action === 'SELECT_LAYOUT').length, 1);
});

test('arranges Wikipedia with coordinate conversion, realigns without a duplicate, follows layout changes, and restores it', async () => {
  const sender = recorderSender();
  const arranged = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  assert.equal(arranged.ok, true);
  assert.equal(arranged.value.status, 'arranged');
  assert.equal(arranged.value.originalWindowId, 0);
  assert.equal(arranged.value.popupWindowId, 1);
  assert.equal(tabs.find(({ id }) => id === 13).windowId, 1);
  const create = windowCalls.find(({ kind }) => kind === 'create');
  assert.deepEqual(
    { left: create.options.left, top: create.options.top, width: create.options.width, height: create.options.height },
    { left: -120, top: 110, width: 780, height: 675 },
  );
  assert.deepEqual(geometryRequests.at(-1), {
    tabId: 20,
    message: { type: 'recorder-page-request', requestId: geometryRequests.at(-1).message.requestId, action: 'prepare-view' },
    options: { frameId: 0 },
  });

  await request({ type: 'recorder-bridge', action: 'realign' }, sender);
  assert.equal(windowCalls.filter(({ kind }) => kind === 'create').length, 1);
  assert.ok(windowCalls.some(({ kind, id, options }) => kind === 'update' && id === 1 && options.focused === true));

  for (const fraction of [0.5, 0.65, 0.75, 1]) {
    recorderGeometry.slidesFraction = fraction;
    const response = await request({ type: 'recorder-bridge', action: 'layout-changed' }, sender);
    const update = windowCalls.filter(({ kind, id }) => kind === 'update' && id === 1).at(-1);
    assert.equal(update.options.width, Math.round(1200 * fraction));
    assert.equal(update.options.focused, undefined, 'background layout updates do not steal focus');
    assert.deepEqual(response.value.recordingViewport, {
      fullViewportWidth: 1200,
      fullViewportHeight: 595,
      captureViewportWidth: Math.round(1200 * fraction),
      captureViewportHeight: 595,
    });
  }

  const viewport = await request({ type: 'recorder-bridge', action: 'recording-viewport' }, sender);
  assert.equal(viewport.ok, true);
  assert.equal(geometryRequests.at(-1).message.action, 'get-geometry');
  assert.deepEqual(viewport.value, {
    fullViewportWidth: 1200,
    fullViewportHeight: 595,
    captureViewportWidth: 1200,
    captureViewportHeight: 595,
  });
  const focused = await request({ type: 'recorder-bridge', action: 'focus-presentation' }, sender);
  assert.equal(focused.value, true);
  assert.deepEqual(windowCalls.at(-1), { kind: 'update', id: 1, options: { focused: true } });

  recorderGeometry.slidesFraction = 0.75;
  await request({ type: 'recorder-bridge', action: 'layout-changed', payload: { focus: true } }, sender);
  assert.equal(windowCalls.filter(({ kind, id }) => kind === 'update' && id === 1).at(-1).options.focused, true, 'button layout changes restore presentation focus');

  Object.assign(recorderGeometry, { left: 10, top: 5, width: 1000, height: 675, outerWidth: 1000, outerHeight: 750, innerWidth: 1000, innerHeight: 683, slidesFraction: 1 });
  await request({ type: 'recorder-bridge', action: 'layout-changed' }, sender);
  const zoomed = windowCalls.filter(({ kind, id }) => kind === 'update' && id === 1).at(-1).options;
  assert.deepEqual({ left: zoomed.left, top: zoomed.top, width: zoomed.width, height: zoomed.height }, { left: -108, top: 116, width: 1200, height: 810 });

  const geometryBeforePopupBounds = geometryRequests.length;
  await boundsEvents.fire({ id: 1 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(geometryRequests.length, geometryBeforePopupBounds, 'the target popup does not trigger recorder realignment');

  await boundsEvents.fire({ id: 0 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const automatic = windowCalls.filter(({ kind, id }) => kind === 'update' && id === 1).at(-1).options;
  assert.equal(automatic.focused, undefined, 'automatic recorder-window following does not steal focus');

  const restored = await request({ type: 'recorder-bridge', action: 'restore' }, sender);
  assert.equal(restored.value.status, 'idle');
  assert.equal(tabs.find(({ id }) => id === 13).windowId, 0);
  assert.equal(tabs.find(({ id }) => id === 13).index, 2);
  assert.ok(windowCalls.some(({ kind, id }) => kind === 'update' && id === 0));
});

test('accepts a Slides editor as an ordinary web page and falls back to a new normal window on restore', async () => {
  Object.assign(recorderGeometry, {
    left: 0, top: 0, width: 1200, height: 675, outerWidth: 1200, outerHeight: 900,
    innerWidth: 1200, innerHeight: 820, recordingView: true, slidesFraction: 0.5,
  });
  const sender = recorderSender();
  const arranged = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 12 } }, sender);
  assert.equal(arranged.ok, true);

  missingWindowIds.add(0);
  const restored = await request({ type: 'recorder-bridge', action: 'restore' }, sender);
  missingWindowIds.delete(0);
  assert.equal(restored.ok, true);
  const fallback = windowCalls.filter(({ kind, options }) => kind === 'create' && options.type === 'normal').at(-1);
  assert.equal(fallback.options.tabId, 12);
  assert.equal(tabs.find(({ id }) => id === 12).windowId, fallback.id);
  Object.assign(tabs.find(({ id }) => id === 12), { windowId: 0, index: 1 });
});

test('popup arrange and explicit realign prepare camera view while automatic updates only measure', async () => {
  Object.assign(recorderGeometry, {
    left: 0, top: 0, width: 1200, height: 675, outerWidth: 1200, outerHeight: 900,
    innerWidth: 1200, innerHeight: 820, recordingView: false, slidesFraction: 0.5,
  });
  const arranged = await request({ type: 'extension-arrange', recorderTabId: 20, slideTabId: 13 });
  assert.equal(arranged.ok, true);
  assert.equal(geometryRequests.at(-1).message.action, 'prepare-view');

  const realigned = await request({ type: 'extension-realign' });
  assert.equal(realigned.ok, true);
  assert.equal(geometryRequests.at(-1).message.action, 'prepare-view');
  const updatesBeforeAutomatic = windowCalls.filter(({ kind }) => kind === 'update').length;
  const layout = await request({ type: 'recorder-bridge', action: 'layout-changed' }, recorderSender());
  assert.equal(layout.ok, true);
  assert.equal(geometryRequests.at(-1).message.action, 'get-geometry');
  assert.equal(windowCalls.filter(({ kind }) => kind === 'update').length, updatesBeforeAutomatic, 'setup view skips automatic placement');

  const geometryBeforeRestore = geometryRequests.length;
  const restored = await request({ type: 'extension-restore' });
  assert.equal(restored.ok, true, 'restore does not request geometry or require camera view');
  assert.equal(geometryRequests.length, geometryBeforeRestore);
  recorderGeometry.recordingView = true;
});

test('page errors and invalid geometry never mutate windows, and a rejection does not poison the queue', async () => {
  const creates = windowCalls.filter(({ kind }) => kind === 'create').length;
  geometryMode = 'error';
  const explicitError = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, recorderSender());
  assert.equal(explicitError.ok, false);
  assert.match(explicitError.error, /refused geometry/);
  geometryMode = 'invalid';
  const invalid = await request({ type: 'extension-arrange', recorderTabId: 20, slideTabId: 13 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /invalid width/);
  assert.equal(windowCalls.filter(({ kind }) => kind === 'create').length, creates);

  geometryMode = 'success';
  const recovered = await request({ type: 'extension-arrange', recorderTabId: 20, slideTabId: 13 });
  assert.equal(recovered.ok, true);
  assert.equal((await request({ type: 'extension-restore' })).ok, true);
});

test('a pending automatic placement is serialized before Restore and cannot move the tab afterward', async () => {
  await request({ type: 'extension-arrange', recorderTabId: 20, slideTabId: 13 });
  geometryMode = 'defer';
  const automatic = request({ type: 'recorder-bridge', action: 'layout-changed' }, recorderSender());
  await flushEvents();
  assert.equal(deferredGeometry.length, 1);
  const restore = request({ type: 'extension-restore' });
  deferredGeometry.shift()({ ok: true, value: { ...recorderGeometry, recordingView: true } });
  assert.equal((await automatic).ok, true);
  assert.equal((await restore).ok, true);
  const updatesAfterRestore = windowCalls.length;
  await flushEvents();
  assert.equal(tabs.find(({ id }) => id === 13).windowId, 0);
  assert.equal(windowCalls.length, updatesAfterRestore);
  geometryMode = 'success';
});

test('switches targets by restoring the first and retains its restoration details if replacement creation fails', async () => {
  const sender = recorderSender();
  const first = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  assert.equal(first.ok, true);
  const second = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 17 } }, sender);
  assert.equal(second.ok, true);
  assert.equal(tabs.find(({ id }) => id === 13).windowId, 0, 'the previous page is restored before moving its replacement');
  assert.equal(tabs.find(({ id }) => id === 17).windowId, second.value.popupWindowId);
  await request({ type: 'recorder-bridge', action: 'restore' }, sender);
  assert.equal(tabs.find(({ id }) => id === 17).windowId, 0, 'the replacement can then be restored in order');

  await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  failNextCreate = true;
  const failed = await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 17 } }, sender);
  assert.equal(failed.ok, false);
  assert.equal(stored.arrangementState.slideTabId, 13);
  assert.equal(stored.arrangementState.status, 'orphaned');
  assert.equal(tabs.find(({ id }) => id === 13).windowId, 0);
  await request({ type: 'recorder-bridge', action: 'restore' }, sender);
});

test('keeps web navigation arranged, retains restore data on unsupported navigation, and handles closed targets and recorders', async () => {
  const sender = recorderSender();
  const target = tabs.find(({ id }) => id === 13);
  await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  target.url = 'https://example.org/next-page';
  await updated.fire(13, { url: target.url });
  await flushEvents();
  assert.equal(stored.arrangementState.status, 'arranged');
  assert.equal(stored.arrangementState.slideTabId, 13);

  target.url = 'chrome://settings/';
  await updated.fire(13, { url: target.url });
  await flushEvents();
  assert.equal(stored.arrangementState.status, 'orphaned');
  assert.equal(stored.arrangementState.originalWindowId, 0);
  const restoredUnsupported = await request({ type: 'recorder-bridge', action: 'restore' }, sender);
  assert.equal(restoredUnsupported.ok, true, 'restore does not require the existing tab to remain eligible');
  assert.equal(target.windowId, 0);
  target.url = 'https://en.wikipedia.org/wiki/Camera';

  await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  await removed.fire(13);
  await flushEvents();
  assert.equal(stored.arrangementState.slideTabId, null);
  assert.ok(sentMessages.some(({ tabId, message }) => tabId === 20 && message.action === 'exit-recording-view'));
  Object.assign(target, { windowId: 0, index: 2 });

  await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  await removed.fire(20);
  await flushEvents();
  assert.equal(stored.arrangementState.status, 'orphaned');
  assert.equal(stored.arrangementState.slideTabId, 13);
  await request({ type: 'extension-restore' });

  await request({ type: 'recorder-register', sessionId: 'recorder-session-after-close' }, recorderSender());
  await request({ type: 'recorder-bridge', action: 'arrange', payload: { slideTabId: 13 } }, sender);
  await updated.fire(20, { url: 'https://example.com/' });
  await flushEvents();
  assert.equal(stored.arrangementState.status, 'orphaned');
  assert.equal(stored.arrangementState.originalIndex, 2);
  await request({ type: 'extension-restore' });
});

test('accepts local recorder ports or the deployed recorder paths', async () => {
  for (const url of ['http://127.0.0.1:4173/', 'http://127.0.0.1:53921/', 'https://www.hudsongetaways.com/sliderecorder', 'https://www.hudsongetaways.com/sliderecorder/subpage']) {
    const response = await request({ type: 'recorder-bridge', action: 'get-workspace' }, { id: 'test-extension', frameId: 0, url, tab: { id: 99, url } });
    assert.equal(response.ok, true, url);
  }
  for (const url of ['http://localhost:4173/', 'https://127.0.0.1:4173/', 'https://swanjohn99.github.io/sliderecorder/', 'https://www.hudsongetaways.com/', 'https://www.hudsongetaways.com/sliderecorder-other/', 'https://example.com/sliderecorder/']) {
    const response = await request({ type: 'recorder-bridge', action: 'get-workspace' }, { id: 'test-extension', frameId: 0, url, tab: { id: 99, url } });
    assert.equal(response.ok, false, url);
    assert.match(response.error, /allowed top-level Slide Camera Recorder/);
  }

  const wrongFrame = await request({ type: 'recorder-bridge', action: 'get-workspace' }, { ...recorderSender(), frameId: 2 });
  assert.equal(wrongFrame.ok, false);
  const mismatchedSender = await request({ type: 'recorder-bridge', action: 'get-workspace' }, { ...recorderSender(), url: 'https://example.com/' });
  assert.equal(mismatchedSender.ok, false);
  const popupOnly = await request({ type: 'extension-restore' }, recorderSender());
  assert.equal(popupOnly.ok, false, 'a website bridge cannot invoke popup-only actions');
});

test('the owner recorder rehydrates its view without exposing a capture action', async () => {
  stored.arrangementState = { status: 'arranged', slideTabId: 11, recorderTabId: 20, popupWindowId: 7 };
  const owner = await request({ type: 'recorder-bridge', action: 'get-workspace' }, recorderSender());
  assert.equal(owner.ok, true);
  assert.equal(owner.value.ownsArrangement, true);

  const otherUrl = 'http://127.0.0.1:53921/';
  const other = await request({ type: 'recorder-bridge', action: 'get-workspace' }, {
    id: 'test-extension', frameId: 0, url: otherUrl, tab: { id: 99, windowId: 9, url: otherUrl },
  });
  assert.equal(other.value.ownsArrangement, false);

  const removed = await request({ type: 'recorder-bridge', action: 'open-capture-popup' }, recorderSender());
  assert.equal(removed.ok, false);
  assert.match(removed.error, /Unknown recorder request/);
});

test('state changes are explicit, serialized, deduplicated, and start/stop toggles with one command', async () => {
  await request({ type: 'recorder-register', sessionId: 'recorder-session-reloaded' }, recorderSender());
  stored.arrangementState = { status: 'arranged', slideTabId: 11, recorderTabId: 20, popupWindowId: 7 };
  capturedTabs.splice(0, capturedTabs.length, { tabId: 11, status: 'active' });
  globalThis.__recordingState = 'recording';
  const firstMessage = { type: 'recorder-key-command', commandId: 'stop-command-first', key: 'START_STOP' };
  const first = await request(firstMessage, { tab: tabs[0] });
  assert.equal(first.value.status, 'succeeded');
  assert.equal(first.value.operation, 'STOP');
  const sentBeforeDuplicate = sentMessages.length;
  const duplicate = await request(firstMessage, { tab: tabs[0] });
  assert.deepEqual(duplicate.value, first.value);
  assert.equal(sentMessages.length, sentBeforeDuplicate, 'a duplicate command ID is not executed again');

  globalThis.__recordingState = 'recording';
  const pause = await request({ type: 'recorder-key-command', commandId: 'pause-command-001', key: 'PAUSE_RESUME' }, { tab: tabs[0] });
  assert.equal(pause.value.operation, 'PAUSE');
  const resume = await request({ type: 'recorder-key-command', commandId: 'resume-command-01', key: 'PAUSE_RESUME' }, { tab: tabs[0] });
  assert.equal(resume.value.operation, 'RESUME');
  globalThis.__recordingState = 'idle';
  const ignoredPause = await request({ type: 'recorder-key-command', commandId: 'idle-pause-command', key: 'PAUSE_RESUME' }, { tab: tabs[0] });
  assert.equal(ignoredPause.value.status, 'rejected');
});
