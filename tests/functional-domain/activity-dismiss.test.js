import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';

class FakeElement extends EventTarget {
  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.dataset = {};
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.title = '';
    this.value = 0;
    this.max = 100;
    this.type = '';
    this.className = '';
    this.onclick = null;
    this.ownerDocument = null;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  contains(node) { return node === this || this.children.some(c => c.contains?.(node)); }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  querySelector(sel) {
    if (!this.fields.has(sel)) {
      const child = new FakeElement(sel);
      child.ownerDocument = this.ownerDocument;
      this.fields.set(sel, child);
    }
    return this.fields.get(sel);
  }
}

function createFakeActivityEnv(t, {failPut = () => false} = {}) {
  const prevIndexedDB = globalThis.indexedDB;
  const prevWindow = globalThis.window;
  const prevBroadcast = globalThis.BroadcastChannel;
  const prevConsoleWarn = console.warn;

  const fakeDb = new FakeIndexedDB();
  const baseOpen = fakeDb.open.bind(fakeDb);
  fakeDb.open = (name, version) => {
    const oldVersion = fakeDb.databases.get(name)?.version ?? 0;
    const req = baseOpen(name, version);
    let onUpgrade;
    Object.defineProperty(req, 'onupgradeneeded', {
      get: () => onUpgrade,
      set: handler => { onUpgrade = () => handler({oldVersion, newVersion: req.result.version, target: req}); }
    });
    Object.defineProperty(req, 'onsuccess', {
      configurable: true,
      get() { return this._os; },
      set(fn) {
        this._os = () => {
          const db = req.result;
          const origTx = db.transaction.bind(db);
          db.transaction = (stores, mode) => {
            const tx = origTx(stores, mode);
            const origStore = tx.objectStore.bind(tx);
            tx.objectStore = sName => {
              const store = origStore(sName);
              const origPut = store.put.bind(store);
              store.put = (item, key) => {
                if (failPut(item)) throw new Error('Simulated IndexedDB write failure');
                const resolvedKey = key !== undefined ? key : (item?.key ?? [item?.accountId, item?.id]);
                return origPut({...item, key: resolvedKey});
              };
              store.openCursor = () => {
                const creq = {};
                queueMicrotask(() => { creq.result = null; creq.onsuccess?.(); });
                return creq;
              };
              store.index = () => ({
                openCursor: key => {
                  const creq = {};
                  const allReq = store.getAll();
                  allReq.onsuccess = () => {
                    const rows = (allReq.result || []).filter(r => r.accountId === key);
                    let i = 0;
                    const step = () => {
                      if (i >= rows.length) { creq.result = null; creq.onsuccess?.(); return; }
                      const row = rows[i++];
                      creq.result = {
                        value: row,
                        delete() { store.delete([row.accountId, row.id]); },
                        continue() { queueMicrotask(step); }
                      };
                      creq.onsuccess?.();
                    };
                    queueMicrotask(step);
                  };
                  return creq;
                }
              });
              return store;
            };
            return tx;
          };
          fn?.();
        };
      }
    });
    return req;
  };

  const windowEvents = new EventTarget();
  globalThis.indexedDB = fakeDb;
  globalThis.window = {
    addEventListener: (...a) => windowEvents.addEventListener(...a),
    removeEventListener: (...a) => windowEvents.removeEventListener(...a),
    dispatchEvent: e => windowEvents.dispatchEvent(e)
  };
  globalThis.BroadcastChannel = undefined;
  console.warn = () => {};

  t.after(() => {
    console.warn = prevConsoleWarn;
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevBroadcast === undefined) delete globalThis.BroadcastChannel; else globalThis.BroadcastChannel = prevBroadcast;
  });

  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => {
      const el = new FakeElement(tag);
      el.ownerDocument = doc;
      return el;
    }
  });
  const host = new FakeElement('div');
  host.ownerDocument = doc;
  const panel = host.querySelector('[data-activity-panel]');
  panel.hidden = false;
  return {doc, host, panel};
}

async function waitFor(check, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 10));
  }
}

test('Activity Dismiss immediately removes the focused row, updates header status, and moves focus cleanly', async t => {
  const {doc, host, panel} = createFakeActivityEnv(t);
  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {reportActivity, readActivities} = await import('../../web/background-activity.js');

  await reportActivity('teacher-634', {
    id: 'probe-dismiss:1',
    status: 'error',
    title: 'Probe failure',
    message: 'Testing dismiss button'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-634'});
  t.after(dispose);

  const list = host.querySelector('[data-activity-list]');
  const button = host.querySelector('[data-activity-toggle]');
  const summary = host.querySelector('[data-activity-summary]');
  const closeButton = panel.querySelector('[data-activity-close]');

  await waitFor(() => list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'));
  const row = list.children.find(c => c.dataset?.activityId === 'probe-dismiss:1');
  const dismissBtn = row?.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  assert.ok(dismissBtn, 'Expected Dismiss button on error activity row');

  // Simulate real browser click behavior: clicking focuses the Dismiss button before onclick runs.
  dismissBtn.focus();
  assert.equal(doc.activeElement, dismissBtn);
  assert.equal(list.contains(doc.activeElement), true);

  await dismissBtn.onclick();
  await waitFor(() => !list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'), 200);

  assert.deepEqual(await readActivities('teacher-634'), []);
  assert.equal(
    list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'),
    false,
    'RED-GREEN: clicking Dismiss removes the focused row immediately without waiting for focusout'
  );
  assert.equal(button.dataset.status, 'success');
  assert.equal(button.querySelector('[data-activity-count]').textContent, '');
  assert.equal(summary.textContent, 'No outstanding reported work');
  assert.equal(doc.activeElement, closeButton, 'Expected focus to move to the panel close button when list becomes empty');
});

test('Activity Dismiss moves focus to the next remaining row when another error item stays in the list', async t => {
  const {doc, host} = createFakeActivityEnv(t);
  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {reportActivity} = await import('../../web/background-activity.js');

  await reportActivity('teacher-634-multi', {
    id: 'probe-dismiss:first',
    status: 'error',
    title: 'First failure',
    message: 'First error'
  });
  await new Promise(r => setTimeout(r, 15));
  await reportActivity('teacher-634-multi', {
    id: 'probe-dismiss:second',
    status: 'error',
    title: 'Second failure',
    message: 'Second error'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-634-multi'});
  t.after(dispose);

  const list = host.querySelector('[data-activity-list]');
  await waitFor(() => list.children.length === 2);

  const topRow = list.children[0];
  const nextRowId = list.children[1].dataset.activityId;
  const dismissBtn = topRow.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  assert.ok(dismissBtn);

  dismissBtn.focus();
  await dismissBtn.onclick();
  await waitFor(() => list.children.length === 1, 200);

  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].dataset.activityId, nextRowId);
  const nextDismiss = list.children[0].children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  assert.equal(doc.activeElement, nextDismiss, 'Expected focus to move to the next remaining row control');
});

test('Activity Dismiss shows an explicit visible error and retry cue when persistence fails', async t => {
  let rejectDismiss = false;
  const {doc, host} = createFakeActivityEnv(t, {failPut: item => rejectDismiss && item?.status === 'dismissed'});
  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {reportActivity} = await import('../../web/background-activity.js');

  await reportActivity('teacher-634-fail', {
    id: 'probe-dismiss:fail',
    status: 'error',
    title: 'Persistent failure',
    message: 'Storage write will fail'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-634-fail'});
  t.after(dispose);

  const list = host.querySelector('[data-activity-list]');
  const summary = host.querySelector('[data-activity-summary]');
  await waitFor(() => list.children.some(c => c.dataset?.activityId === 'probe-dismiss:fail'));

  const row = list.children.find(c => c.dataset?.activityId === 'probe-dismiss:fail');
  const dismissBtn = row.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  rejectDismiss = true;
  dismissBtn.focus();
  await dismissBtn.onclick();

  assert.match(summary.textContent, /Could not dismiss.*Try again/i, 'Expected explicit visible error and retry notice on storage failure');
  const stillThere = list.children.find(c => c.dataset?.activityId === 'probe-dismiss:fail');
  assert.ok(stillThere, 'Expected row to remain visible when dismiss fails to persist');
  const retryDismissBtn = stillThere.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  assert.equal(retryDismissBtn.disabled, false, 'Expected Dismiss button to remain enabled for retry');
  assert.equal(doc.activeElement, retryDismissBtn, 'Expected focus to stay on the Dismiss button so the user can retry');

  // Retrying Dismiss after storage recovers clears the error notice and removes the row.
  rejectDismiss = false;
  await retryDismissBtn.onclick();
  assert.equal(list.children.some(c => c.dataset?.activityId === 'probe-dismiss:fail'), false);
  assert.equal(summary.textContent, 'No outstanding reported work');
});

test('Unrelated background updates still preserve focused controls inside the Activity list', async t => {
  const {doc, host} = createFakeActivityEnv(t);
  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {reportActivity} = await import('../../web/background-activity.js');

  await reportActivity('teacher-634-guard', {
    id: 'probe-dismiss:focused',
    status: 'error',
    title: 'Focused error',
    message: 'Keep focus on this button'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-634-guard'});
  t.after(dispose);

  const list = host.querySelector('[data-activity-list]');
  await waitFor(() => list.children.some(c => c.dataset?.activityId === 'probe-dismiss:focused'));

  const row = list.children.find(c => c.dataset?.activityId === 'probe-dismiss:focused');
  const dismissBtn = row.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  dismissBtn.focus();

  await reportActivity('teacher-634-guard', {
    id: 'probe-dismiss:unrelated',
    status: 'processing',
    title: 'Unrelated task',
    message: 'Running'
  });
  await new Promise(r => setTimeout(r, 50));

  // Focus guard should have kept the original focused row/button intact until focus leaves the list.
  assert.equal(doc.activeElement, dismissBtn);
  assert.equal(list.contains(dismissBtn), true);
  assert.equal(list.children.some(c => c.dataset?.activityId === 'probe-dismiss:unrelated'), false);
});
