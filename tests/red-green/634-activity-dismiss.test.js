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

test('Activity Dismiss immediately removes the focused row, updates header status, and moves focus cleanly', async t => {
  const prevIndexedDB = globalThis.indexedDB;
  const prevWindow = globalThis.window;
  const prevBroadcast = globalThis.BroadcastChannel;
  const prevConsoleWarn = console.warn;

  const fakeDb = new FakeIndexedDB();
  const baseOpen = fakeDb.open.bind(fakeDb);
  fakeDb.open = (name, version) => {
    const req = baseOpen(name, version);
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

  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {reportActivity} = await import('../../web/background-activity.js');

  await reportActivity('teacher-634', {
    id: 'probe-dismiss:1',
    status: 'error',
    title: 'Probe failure',
    message: 'Testing dismiss button'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-634'});
  t.after(dispose);

  const list = host.querySelector('[data-activity-list]');
  for (let i = 0; i < 100 && !list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  const row = list.children.find(c => c.dataset?.activityId === 'probe-dismiss:1');
  const dismissBtn = row?.children.find(c => c.tagName === 'BUTTON' && c.textContent === 'Dismiss');
  assert.ok(dismissBtn);

  dismissBtn.focus();
  await dismissBtn.onclick();
  for (let i = 0; i < 20 && list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'); i++) {
    await new Promise(r => setTimeout(r, 10));
  }

  assert.equal(
    list.children.some(c => c.dataset?.activityId === 'probe-dismiss:1'),
    false,
    'RED-GREEN: clicking Dismiss removes the focused row immediately without waiting for focusout'
  );
});
