import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {recordCameraVideo} from '../../web/unified-recorder.js';

test('web/browser-media-store.js covers addPin, removePin, and acceptMedia idempotent replay/conflict', async () => {
  const fakeDb = new FakeIndexedDB();
  const store = createBrowserMediaStore({indexedDB: fakeDb, dbName: 'vpi-bms-batch7', accountId: 'u1'});

  await store.saveLocal({
    id: 'm1',
    blob: new Blob(['video-bytes'], {type: 'video/mp4'}),
    owner: 'u1',
    kind: 'video-upload'
  });

  // addPin and removePin
  await assert.rejects(async () => store.addPin('m1', '', 'u1'), TypeError);
  const pinned = await store.addPin('m1', 'domain:test', 'u1');
  assert.ok(pinned.pins.includes('domain:test'));
  const unpinned = await store.removePin('m1', 'domain:test', 'u1');
  assert.ok(!unpinned.pins.includes('domain:test'));

  // acceptMedia fresh + idempotent replay + conflict + missing media
  const target = {kind: 'lesson', id: 'i1', classId: 'c1', itemId: 'i1', accountId: 'u1'};
  const destination = {kind: 'instruction', classId: 'c1', itemId: 'i1'};
  const mutation = {client_request_id: 'req-1', attachment_token: 'tok-1'};
  const first = await store.acceptMedia({mediaId: 'm1', destination, target, mutation, owner: 'u1'});
  assert.equal(first.jobId, 'req-1');

  const replay = await store.acceptMedia({mediaId: 'm1', destination, target, mutation, owner: 'u1'});
  assert.equal(replay.localRevision, first.localRevision);

  await assert.rejects(
    () => store.acceptMedia({mediaId: 'm1', destination, target, mutation: {client_request_id: 'req-1', attachment_token: 'different'}, owner: 'u1'}),
    /IDEMPOTENCY_KEY_REUSED/
  );

  await assert.rejects(
    () => store.acceptMedia({mediaId: 'missing-m', destination, target, mutation: {client_request_id: 'req-2'}, owner: 'u1'}),
    /durably saved/
  );
});

test('web/unified-recorder.js covers recordCameraVideo lifecycle, history back, beforeunload, and error cleanup', async () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.listeners = new Map();
      this.attrs = new Map();
      this.dataset = {};
      this.style = {cssText: ''};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.controls = false;
      this.muted = false;
      this.playbackRate = 1;
      this.defaultPlaybackRate = 1;
      this.textContent = '';
      this.className = '';
      this.classList = {add() {}, toggle() {}, remove() {}};
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...ns) { this.children.push(...ns); }
    after() {}
    replaceChildren(...ns) { this.children = [...ns]; }
    remove() { this._removed = true; }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    removeEventListener(t, fn) {
      const l = this.listeners.get(t);
      if (l) this.listeners.set(t, l.filter(f => f !== fn));
    }
    dispatch(t, ev = {}) {
      for (const fn of [...(this.listeners.get(t) || [])]) fn({type: t, preventDefault() {}, stopImmediatePropagation() {}, ...ev});
    }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatch('close'); }
    pause() {}
    load() {}
    play() { return Promise.resolve(); }
  }

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNav = globalThis.navigator;
  const prevMR = globalThis.MediaRecorder;
  const body = new FakeEl('body');
  const winListeners = new Map();
  let histState = {page: 'studio'};
  let backCalls = 0;

  const doc = {
    body,
    fullscreenElement: null,
    fullscreenEnabled: false,
    defaultView: {alert() {}},
    createElement(tag) {
      const el = new FakeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode(t) { return {textContent: t}; }
  };
  const win = {
    history: {
      get state() { return histState; },
      pushState(s) { histState = s; },
      back() { backCalls++; }
    },
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const l = winListeners.get(t);
      if (l) winListeners.set(t, l.filter(f => f !== fn));
    }
  };

  globalThis.document = doc;
  globalThis.window = win;
  Object.defineProperty(globalThis, 'navigator', {value: {}, configurable: true});
  delete globalThis.MediaRecorder;

  try {
    await assert.rejects(() => recordCameraVideo({}), TypeError);

    let errors = 0;
    let closed = 0;
    await recordCameraVideo({
      onSubmit: async () => true,
      onError: () => { errors++; },
      onClose: () => { closed++; },
      maxDurationSeconds: 30,
      continuousRecordingOnly: true
    });
    assert.equal(errors, 1);

    // Trigger popstate to exercise onHistoryBack -> close -> cleanup -> history.back()
    const popFns = [...(winListeners.get('popstate') || [])];
    for (const fn of popFns) fn({stopImmediatePropagation() {}});
    assert.equal(closed, 1);
    assert.equal(backCalls, 1);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    Object.defineProperty(globalThis, 'navigator', {value: prevNav, configurable: true});
    if (prevMR !== undefined) globalThis.MediaRecorder = prevMR;
  }
});
