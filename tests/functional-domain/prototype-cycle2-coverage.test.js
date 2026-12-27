import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';

import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createAttachmentUploadAdapter, attachmentFailureKind} from '../../web/attachment-upload-adapter.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {mountAuthoringQuiz} from '../../web/studio-authoring-quiz.js';
import {mountAuthoring} from '../../web/studio-authoring.js';
import {
  bindAssessmentQuizPanel,
  buildAssignmentTypeSwitchPatch,
  discardTimedInstructionsForQuiz,
  isQuizAssignment
} from '../../web/studio-question-controls.js';
import {mountTeacherEvaluation} from '../../web/teacher-studio-evaluation.js';
import {createTeachingLibrary} from '../../web/teaching-library.js';

function makeDomNode(tag = 'div', text = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const datasetStore = {};
  let innerHtmlValue = '';
  const node = {
    nodeType: 1,
    isConnected: true,
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    textContent: text,
    value: '',
    checked: false,
    disabled: false,
    readOnly: false,
    hidden: false,
    inert: false,
    open: false,
    title: '',
    href: '',
    src: '',
    type: '',
    name: '',
    id: '',
    alt: '',
    contentEditable: 'inherit',
    htmlFor: '',
    required: false,
    maxLength: 0,
    placeholder: '',
    preload: '',
    playsInline: false,
    autoplay: false,
    muted: false,
    paused: true,
    currentTime: 0,
    duration: 60,
    videoWidth: 1280,
    videoHeight: 720,
    offsetHeight: 160,
    validity: {valid: true},
    style: {removeProperty(k) { delete this[k]; }},
    parentElement: null,
    children: [],
    dataset: new Proxy(datasetStore, {
      set(target, prop, val) {
        target[prop] = String(val);
        attrs.set('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(val));
        return true;
      },
      get(target, prop) {
        return target[prop];
      },
      deleteProperty(target, prop) {
        delete target[prop];
        attrs.delete('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()));
        return true;
      }
    }),
    get childNodes() { return this.children; },
    get options() { return this.children; },
    get ownerDocument() { return globalThis.document; },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children.at(-1) || null; },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    get innerHTML() { return innerHtmlValue; },
    set innerHTML(v) { innerHtmlValue = String(v); },
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, f) { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'name') this.name = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'contenteditable') this.contentEditable = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        datasetStore[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'src') this.src = '';
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete datasetStore[camel];
      }
    },
    toggleAttribute(k, f) { if (f === undefined ? !attrs.has(k) : f) attrs.set(k, ''); else attrs.delete(k); },
    addEventListener(type, fn, opts) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, once: Boolean(opts?.once)});
      opts?.signal?.addEventListener('abort', () => this.removeEventListener(type, fn), {once: true});
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter(item => item.fn !== fn));
    },
    dispatchEvent(evt) {
      const type = evt?.type || '';
      const eventObj = {target: this, preventDefault() {}, stopPropagation() {}, ...evt};
      const list = [...(listeners.get(type) || [])];
      for (const item of list) {
        if (item.once) this.removeEventListener(type, item.fn);
        item.fn(eventObj);
      }
      if (typeof this['on' + type] === 'function') this['on' + type](eventObj);
      return true;
    },
    dispatch(type, evt = {}) {
      return this.dispatchEvent({type, preventDefault() {}, stopPropagation() {}, ...evt});
    },
    append(...items) {
      for (const item of items) {
        if (item === null || item === undefined) continue;
        if (typeof item === 'string') {
          this.children.push({nodeType: 3, textContent: item, parentElement: this});
          continue;
        }
        item.parentElement = this;
        this.children.push(item);
      }
    },
    prepend(...items) {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (!item || typeof item === 'string') continue;
        item.parentElement = this;
        this.children.unshift(item);
      }
    },
    insertBefore(item, ref) {
      item.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, item);
      else this.children.push(item);
    },
    replaceChildren(...items) { this.children.length = 0; this.append(...items); },
    replaceWith(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx < 0) return;
      const normalized = items
        .filter(x => x !== null && x !== undefined)
        .map(x => typeof x === 'string'
          ? {nodeType: 3, textContent: x, parentElement: this.parentElement}
          : (x.parentElement = this.parentElement, x));
      this.parentElement.children.splice(idx, 1, ...normalized);
      this.parentElement = null;
    },
    after(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1, 0, item);
      }
    },
    before(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this.parentElement;
        this.parentElement.children.splice(idx, 0, item);
      }
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains?.(target));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    matches(sel) {
      return String(sel).split(',').some(part => {
        const s = part.trim();
        if (!s) return false;
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return classes.has(s.slice(1));
        const attrMatch = s.match(/^([a-z0-9_-]*)\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i);
        if (attrMatch) {
          const [, tName, aName, aVal] = attrMatch;
          if (tName && this.tagName !== tName.toUpperCase()) return false;
          if (aName === 'id') return aVal === undefined ? Boolean(this.id) : this.id === aVal;
          if (aName === 'for') return aVal === undefined ? Boolean(this.htmlFor) : this.htmlFor === aVal;
          if (aName === 'open') return Boolean(this.open || attrs.has('open'));
          if (aName === 'value') return aVal === undefined ? Boolean(this.value) : this.value === aVal;
          if (aName === 'type') return aVal === undefined ? Boolean(this.type) : this.type === aVal;
          if (aName === 'name') return aVal === undefined ? Boolean(this.name) : this.name === aVal;
          if (aName === 'contenteditable') return aVal === undefined ? this.contentEditable !== 'inherit' : this.contentEditable === aVal;
          return aVal === undefined ? attrs.has(aName) : attrs.get(aName) === aVal;
        }
        return this.tagName === s.toUpperCase();
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = el => {
        for (const child of el.children || []) {
          if (child.nodeType === 1) {
            if (child.matches?.(sel)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    focus() { if (globalThis.document) globalThis.document.activeElement = this; },
    click() {
      this.dispatchEvent({type: 'click'});
    },
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    load() {},
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.dispatchEvent({type: 'close'});
    },
    showPopover() { this.open = true; },
    hidePopover() { this.open = false; },
    scrollIntoView(opts) { this._scrolledIntoView = opts || true; },
    getBoundingClientRect() { return {top: 100, bottom: 130, left: 20, right: 120, width: 100, height: 30}; },
    cloneNode(deep = false) {
      const copy = makeDomNode(this.tagName.toLowerCase(), this.textContent);
      copy.id = this.id;
      copy.className = this.className;
      copy.value = this.value;
      copy.checked = this.checked;
      copy.disabled = this.disabled;
      copy.readOnly = this.readOnly;
      copy.hidden = this.hidden;
      copy.type = this.type;
      copy.name = this.name;
      copy.htmlFor = this.htmlFor;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      if (this.content) copy.content = this.content;
      if (deep) {
        for (const child of this.children) {
          if (child.nodeType === 1) copy.append(child.cloneNode(true));
          else copy.append(child.textContent);
        }
      }
      return copy;
    }
  };
  return node;
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function saveGlobals(names) {
  const saved = new Map();
  for (const name of names) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  return () => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  };
}

// ---------------------------------------------------------------------------
// 1. web/attachment-upload-adapter.js
// ---------------------------------------------------------------------------
test('web/attachment-upload-adapter.js covers preflightBatch, putAttachmentBlob, uploadItem, prepareBatch, prepareAttachmentFile, and cancelled staging cleanup', async t => {
  const restore = saveGlobals(['window', 'navigator']);
  t.after(restore);
  const winTarget = new EventTarget();
  globalThis.window = winTarget;
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});

  assert.equal(attachmentFailureKind({code: 'IMAGE_CANCELLED'}), 'cancelled');
  assert.equal(attachmentFailureKind({status: 401}), 'authentication');
  assert.equal(attachmentFailureKind({status: 422}), 'terminal');
  assert.equal(attachmentFailureKind({status: 503}), 'retry');

  const events = [];
  const synced = new Set();
  const failed = new Map();
  const discardedIds = new Set();
  const records = new Map();
  const blobs = new Map();
  const registered = [];

  const makeAttachmentRecord = (id, name = 'doc.pdf', size = 12) => ({
    id,
    kind: 'attachment-upload',
    status: 'pending',
    metadata: {
      attachment: {type: 'attachment', id, name, size, created_at: Date.now()}
    }
  });

  const store = {
    async listMedia() {
      return [...records.values()];
    },
    async readBlob(id) {
      return blobs.has(id) ? blobs.get(id) : null;
    },
    async fingerprintMedia(id) {
      const b = blobs.get(id);
      return {digestAlg: 'sha256', digest: 'd-' + id, size: b ? b.size : 0};
    },
    async markAttachmentSynced(id) {
      synced.add(id);
      const r = records.get(id);
      if (r) r.status = 'synced';
    },
    async markAttachmentFailed(id, _owner, failure) {
      failed.set(id, failure);
      const r = records.get(id);
      if (r) r.metadata.attachmentFailure = failure;
      return r || {kind: 'attachment-upload'};
    },
    async saveLocal({id, blob, metadata}) {
      records.set(id, {id, kind: 'attachment-upload', status: 'pending', metadata});
      blobs.set(id, blob);
    },
    async discardUnclaimedAttachment(id) {
      discardedIds.add(id);
      records.delete(id);
      blobs.delete(id);
      return true;
    }
  };

  const session = {ready: Promise.resolve(), store};
  const storage = {
    mediaSession: session,
    user: {id: 'u-att-1'},
    registerAttachment(node) { registered.push(node); }
  };

  let preflightHandler = async () => ({results: []});
  let fetchHandler = async () => new Response(JSON.stringify({id: '', ready: true}), {status: 200});
  let prepareImageHandler = async file => ({file, notices: ['Image resized.']});

  const adapter = createAttachmentUploadAdapter(storage, {
    prepareImage: (...args) => prepareImageHandler(...args),
    report: async (_o, evt) => { events.push(evt); return true; },
    createTransport: () => ({preflightMedia: args => preflightHandler(args)}),
    fetchImpl: (...args) => fetchHandler(...args)
  });
  t.after(() => adapter.stop());

  // 1a. Committed + upload_required + missing blob + preflight error + PUT success/error/bad-receipt
  const idCommit = 'attachment:11111111-1111-4111-8111-111111111111';
  const idUpload = 'attachment:22222222-2222-4222-8222-222222222222';
  const idMissing = 'attachment:33333333-3333-4333-8333-333333333333';
  const idBadPreflight = 'attachment:44444444-4444-4444-8444-444444444444';
  const idBadAck = 'attachment:55555555-5555-4555-8555-555555555555';
  const idPutFail = 'attachment:66666666-6666-4666-8666-666666666666';

  for (const id of [idCommit, idUpload, idMissing, idBadPreflight, idBadAck, idPutFail]) {
    records.set(id, makeAttachmentRecord(id, 'file.txt', 5));
    if (id !== idMissing) blobs.set(id, new Blob(['hello'], {type: 'text/plain'}));
  }

  // First batch preflight throws terminal 422 -> isolates per item!
  let preflightCalls = 0;
  preflightHandler = async ({intents}) => {
    preflightCalls += 1;
    if (intents.length > 1) {
      throw Object.assign(new Error('Batch rejected'), {status: 422, code: 'BATCH_BAD'});
    }
    const id = intents[0].id;
    if (id === idCommit) return {results: [{status: 'committed', id, ready: true}]};
    if (id === idUpload) return {results: [{status: 'upload_required', id}]};
    if (id === idBadPreflight) return {results: []}; // triggers fallback 503 entry
    if (id === idBadAck) return {results: [{status: 'upload_required', id}]};
    if (id === idPutFail) return {results: [{status: 'upload_required', id}]};
    throw Object.assign(new Error('Single failed'), {status: 400, code: 'BAD_ITEM'});
  };

  fetchHandler = async url => {
    const id = decodeURIComponent(url.split('/').pop());
    if (id === idUpload) return new Response(JSON.stringify({id, ready: true}), {status: 200});
    if (id === idBadAck) return new Response(JSON.stringify({id: 'wrong', ready: false}), {status: 200});
    if (id === idPutFail) return new Response(JSON.stringify({error: 'Too large', code: 'TOO_LARGE'}), {status: 413});
    return new Response('server error', {status: 500});
  };

  adapter.start(session, 'u-att-1');
  await waitFor(() => synced.has(idCommit) && synced.has(idUpload) && failed.has(idMissing) && failed.has(idPutFail));
  assert.ok(preflightCalls >= 2);
  assert.ok(synced.has(idCommit));
  assert.ok(synced.has(idUpload));
  assert.equal(failed.get(idMissing).code, 'LOCAL_ATTACHMENT_MISSING');
  assert.equal(failed.get(idPutFail).status, 413);
  adapter.stop();

  // 1b. Non-terminal preflight mismatch + PUT non-JSON error + missing blob during uploadItem
  records.clear();
  blobs.clear();
  synced.clear();
  failed.clear();
  const idRetryPreflight = 'attachment:77777777-7777-4777-8777-777777777777';
  records.set(idRetryPreflight, makeAttachmentRecord(idRetryPreflight, 'retry.txt', 5));
  blobs.set(idRetryPreflight, new Blob(['retry'], {type: 'text/plain'}));
  preflightHandler = async () => ({results: []}); // length mismatch -> Error (retry)
  adapter.start(session, 'u-att-1');
  await waitFor(() => events.some(e => e.id === 'attachment-upload:' + idRetryPreflight && e.status === 'warning'));
  adapter.stop();

  // 1c. uploadItem missing blob on second readBlob & non-JSON PUT error
  records.clear();
  blobs.clear();
  const idVanish = 'attachment:88888888-8888-4888-8888-888888888888';
  const idNonJsonPut = 'attachment:99999999-9999-4999-8999-999999999999';
  records.set(idVanish, makeAttachmentRecord(idVanish, 'vanish.txt', 5));
  records.set(idNonJsonPut, makeAttachmentRecord(idNonJsonPut, 'nonjson.txt', 5));
  blobs.set(idVanish, new Blob(['12345'], {type: 'text/plain'}));
  blobs.set(idNonJsonPut, new Blob(['12345'], {type: 'text/plain'}));
  let vanishReads = 0;
  const origReadBlob = store.readBlob;
  store.readBlob = async id => {
    if (id === idVanish) {
      vanishReads += 1;
      return vanishReads === 1 ? blobs.get(id) : null;
    }
    return origReadBlob(id);
  };
  preflightHandler = async ({intents}) => ({
    results: intents.map(i => ({status: 'upload_required', id: i.id}))
  });
  fetchHandler = async () => new Response('plain-text-error', {status: 422});
  adapter.start(session, 'u-att-1');
  await waitFor(() => failed.has(idVanish) && failed.has(idNonJsonPut));
  assert.equal(failed.get(idVanish).code, 'LOCAL_ATTACHMENT_MISSING');
  assert.equal(failed.get(idNonJsonPut).status, 422);
  store.readBlob = origReadBlob;
  adapter.stop();

  // 1d. prepareAttachmentFile: image success with notice, image failure, non-image success, and save() cancelled during saveLocal (both cleanup ok & cleanup throws)
  records.clear();
  blobs.clear();
  preflightHandler = async ({intents}) => ({
    results: intents.map(i => ({status: 'committed', id: i.id, ready: true}))
  });
  adapter.start(session, 'u-att-1');
  const receivedNotices = [];
  const imgBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], {type: 'image/png'});
  const savedImg = await adapter.save(imgBlob, {onImageNotice: n => receivedNotices.push(n)});
  assert.equal(savedImg.type, 'attachment');
  assert.deepEqual(receivedNotices, ['Image resized.']);

  // Non-image save
  const txtFile = new File(['hello world'], 'notes.txt', {type: 'text/plain'});
  const savedTxt = await adapter.save(txtFile);
  assert.equal(savedTxt.name, 'notes.txt');

  // Image preparation failure emits error activity
  prepareImageHandler = async () => { throw new Error('Corrupt image'); };
  await assert.rejects(() => adapter.save(new File([new Uint8Array([1, 2])], 'bad.png', {type: 'image/png'})), /Corrupt image/);
  assert.ok(events.some(e => e.status === 'error' && e.message.includes('Corrupt image')));
  prepareImageHandler = async file => ({file, notices: []});

  // Save cancelled while saveLocal is in flight -> discardUnclaimedAttachment called
  const origSaveLocal = store.saveLocal;
  const ac1 = new AbortController();
  store.saveLocal = async args => {
    await origSaveLocal(args);
    ac1.abort();
  };
  await assert.rejects(() => adapter.save(new File(['abc'], 'cancel1.txt', {type: 'text/plain'}), {signal: ac1.signal}), {code: 'IMAGE_CANCELLED'});
  assert.ok(discardedIds.size >= 1);

  // Save cancelled while saveLocal is in flight and discardUnclaimedAttachment throws -> warns and rethrows
  const ac2 = new AbortController();
  const origDiscard = store.discardUnclaimedAttachment;
  const origWarn = console.warn;
  const warns = [];
  console.warn = (...a) => warns.push(a.join(' '));
  store.saveLocal = async args => {
    await origSaveLocal(args);
    ac2.abort();
  };
  store.discardUnclaimedAttachment = async () => { throw new Error('IDB busy'); };
  try {
    await assert.rejects(() => adapter.save(new File(['abc'], 'cancel2.txt', {type: 'text/plain'}), {signal: ac2.signal}), {code: 'IMAGE_CANCELLED'});
    assert.ok(warns.some(w => w.includes('Cancelled attachment cleanup')));
  } finally {
    console.warn = origWarn;
    store.saveLocal = origSaveLocal;
    store.discardUnclaimedAttachment = origDiscard;
    adapter.stop();
  }
});

// ---------------------------------------------------------------------------
// 2. web/browser-media-store.js
// ---------------------------------------------------------------------------
test('web/browser-media-store.js discardUnclaimedAttachment removes pending attachment-upload and preserves synced or non-attachment records', async () => {
  const fakeDb = new FakeIndexedDB();
  const store = createBrowserMediaStore({indexedDB: fakeDb, dbName: 'cycle2-discard-db', accountId: 'u-bms'});

  // Missing record returns false
  assert.equal(await store.discardUnclaimedAttachment('missing-id', 'u-bms'), false);

  // Pending attachment-upload is removed and blob released
  await store.saveLocal({
    id: 'att-pending',
    blob: new Blob(['pending-bytes'], {type: 'text/plain'}),
    owner: 'u-bms',
    kind: 'attachment-upload',
    metadata: {attachment: {id: 'att-pending'}}
  });
  assert.ok(await store.readBlob('att-pending', 'u-bms'));
  assert.equal(await store.discardUnclaimedAttachment('att-pending', 'u-bms'), true);
  assert.equal(await store.getMedia('att-pending', 'u-bms'), undefined);
  assert.equal(await store.readBlob('att-pending', 'u-bms'), null);

  // Synced attachment-upload is preserved
  await store.saveLocal({
    id: 'att-synced',
    blob: new Blob(['synced-bytes'], {type: 'text/plain'}),
    owner: 'u-bms',
    kind: 'attachment-upload',
    metadata: {attachment: {id: 'att-synced'}}
  });
  await store.markAttachmentSynced('att-synced', 'u-bms');
  assert.equal(await store.discardUnclaimedAttachment('att-synced', 'u-bms'), false);
  assert.ok(await store.getMedia('att-synced', 'u-bms'));

  // Non-attachment record is preserved
  await store.saveLocal({
    id: 'vid-local',
    blob: new Blob(['video-bytes'], {type: 'video/mp4'}),
    owner: 'u-bms',
    kind: 'video-upload',
    metadata: {}
  });
  assert.equal(await store.discardUnclaimedAttachment('vid-local', 'u-bms'), false);
  assert.ok(await store.getMedia('vid-local', 'u-bms'));
});

// ---------------------------------------------------------------------------
// 3. web/classes-data/library-workspace.js
// ---------------------------------------------------------------------------
test('web/classes-data/library-workspace.js scheduleMediaFlush encodes resolved changed entries, handles unchanged and unready media', async t => {
  const restore = saveGlobals(['BroadcastChannel', 'navigator', 'window']);
  t.after(restore);
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  globalThis.window = new EventTarget();
  globalThis.BroadcastChannel = class {
    addEventListener() {}
    postMessage() {}
    close() {}
  };

  const makeMemStorage = () => {
    const rows = new Map();
    let meta = {library_revision: 1};
    return {
      rows,
      async readClass(id) { return rows.get(id) || null; },
      async readAll() { return {classes: Object.fromEntries(rows), meta}; },
      async updateMeta(fn) { meta = fn(meta); return meta; },
      async updateClass(id, fn) {
        const next = fn(rows.get(id) || null);
        if (next === null) rows.delete(id);
        else rows.set(id, next);
        return next;
      },
      close() {}
    };
  };
  const encode = async v => new TextEncoder().encode(JSON.stringify(v));
  const decode = async b => JSON.parse(new TextDecoder().decode(b));

  // Case A: resolveMedia returns ready:false initially, then wait:true returns changed:true
  const storageA = makeMemStorage();
  const committedBodies = [];
  let resolvedA = false;
  let waitResolverA;
  const waitPromiseA = new Promise(r => { waitResolverA = r; });

  const wsA = createLibraryWorkspace({
    accountId: 'acc-lw-1',
    type: 'lesson',
    storage: storageA,
    encode,
    decode,
    resolveMedia: async (_entry, {wait}) => {
      if (resolvedA) return {ready: true, changed: false};
      if (!wait) return {ready: false};
      const res = await waitPromiseA;
      resolvedA = true;
      return res;
    },
    transport: {
      async manifest() { return {library_revision: 1, entries: []}; },
      async commit(box) {
        const parsed = await decode(box.bytes);
        committedBodies.push(parsed);
        return {entry_id: box.entry_id, save_id: box.save_id, revision: box.revision + 1, library_type: 'lesson', library_revision: 2};
      }
    }
  });
  t.after(() => wsA.close());

  await wsA.save({id: 'entry-a', library_type: 'lesson', title: 'Draft A', asset_id: 'local:1', revision: 0});
  waitResolverA({ready: true, changed: true, entry: {id: 'entry-a', library_type: 'lesson', title: 'Draft A', asset_id: 'asset-resolved-1', revision: 0}});
  await waitFor(() => committedBodies.length === 1);
  assert.equal(committedBodies[0].asset_id, 'asset-resolved-1');

  // Case B: resolveMedia wait:true returns changed:false
  const storageB = makeMemStorage();
  const committedB = [];
  let resolvedB = false;
  const wsB = createLibraryWorkspace({
    accountId: 'acc-lw-2',
    type: 'lesson',
    storage: storageB,
    encode,
    decode,
    resolveMedia: async (_entry, {wait}) => {
      if (resolvedB) return {ready: true, changed: false};
      if (!wait) return {ready: false};
      resolvedB = true;
      return {ready: true, changed: false};
    },
    transport: {
      async manifest() { return {library_revision: 1, entries: []}; },
      async commit(box) {
        const parsed = await decode(box.bytes);
        committedB.push(parsed);
        return {entry_id: box.entry_id, save_id: box.save_id, revision: box.revision + 1, library_type: 'lesson', library_revision: 2};
      }
    }
  });
  t.after(() => wsB.close());

  await wsB.save({id: 'entry-b', library_type: 'lesson', title: 'Draft B', revision: 0});
  await waitFor(() => committedB.length === 1);
  assert.equal(committedB[0].title, 'Draft B');

  // Case C: resolveMedia wait:true returns ready:false (hits line 214 early return)
  const storageC = makeMemStorage();
  let waitCallsC = 0;
  const wsC = createLibraryWorkspace({
    accountId: 'acc-lw-3',
    type: 'lesson',
    storage: storageC,
    encode,
    decode,
    resolveMedia: async (_entry, {wait}) => {
      if (wait) waitCallsC += 1;
      return {ready: false};
    },
    transport: {
      async manifest() { return {library_revision: 1, entries: []}; },
      async commit(box) {
        return {entry_id: box.entry_id, save_id: box.save_id, revision: box.revision + 1, library_type: 'lesson', library_revision: 2};
      }
    }
  });
  t.after(() => wsC.close());

  await wsC.save({id: 'entry-c', library_type: 'lesson', title: 'Draft C', revision: 0});
  await waitFor(() => waitCallsC === 1);
  assert.equal(waitCallsC, 1);
});

// ---------------------------------------------------------------------------
// 4. web/cloudflare-storage.js
// ---------------------------------------------------------------------------
test('web/cloudflare-storage.js attachmentBlob resolves through playbackManager when upload store is absent', async () => {
  const storage = new CloudflareStorage();
  const node = {type: 'attachment', id: 'attachment:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'handout.pdf', size: 100, created_at: Date.now()};

  // No session/user -> Sign in error
  storage.user = null;
  storage.mediaSession = null;
  await assert.rejects(() => storage.attachmentBlob(node), /Sign in to download this file/);

  // Playback-only viewer: session.store is null, playbackManager resolves blob
  const expectedBlob = new Blob(['pdf-content'], {type: 'application/pdf'});
  storage.user = {id: 'viewer-1'};
  storage.mediaSession = {
    ready: Promise.resolve(),
    store: null,
    describeAsset: id => ({assetId: id}),
    playbackManager: {
      resolveBlob: async desc => {
        assert.equal(desc.assetId, node.id);
        return expectedBlob;
      }
    }
  };
  const resolved = await storage.attachmentBlob(node);
  assert.equal(resolved, expectedBlob);
});

// ---------------------------------------------------------------------------
// 5 & 7. web/studio-authoring-quiz.js & web/studio-question-controls.js
// ---------------------------------------------------------------------------
function buildQuizDomFixture() {
  const root = makeDomNode('section');
  const stage = makeDomNode('div');
  stage.className = 'unit-stage';
  const heading = makeDomNode('div');
  heading.className = 'unit-stage-heading';
  const watch = makeDomNode('div');
  watch.className = 'unit-watch';
  const markers = makeDomNode('div');
  markers.setAttribute('data-evaluation-markers', '1');
  stage.append(heading, watch, markers);

  const frag = makeDomNode('div');
  const quizHost = makeDomNode('div');
  quizHost.setAttribute('data-quiz-panel-host', '1');
  quizHost.hidden = true;

  const section = makeDomNode('section');
  section.setAttribute('data-authoring-assessment-quiz', '1');
  const addBtn = makeDomNode('button');
  addBtn.setAttribute('data-authoring-quiz-add', '1');
  const previewBtn = makeDomNode('button');
  previewBtn.setAttribute('data-quiz-preview', '1');
  const writtenLabel = makeDomNode('label');
  const writtenCheckbox = makeDomNode('input');
  writtenCheckbox.type = 'checkbox';
  writtenCheckbox.setAttribute('data-authoring-quiz-written', '1');
  writtenLabel.append(writtenCheckbox);
  const emptyEl = makeDomNode('p');
  emptyEl.setAttribute('data-authoring-quiz-empty', '1');
  const listEl = makeDomNode('div');
  listEl.setAttribute('data-authoring-quiz-list', '1');

  const rowTemplateContent = makeDomNode('div');
  const rowDiv = makeDomNode('div');
  const rowPrompt = makeDomNode('span');
  rowPrompt.setAttribute('data-authoring-quiz-row-prompt', '1');
  const rowTime = makeDomNode('button');
  rowTime.setAttribute('data-authoring-quiz-row-time', '1');
  const rowMeta = makeDomNode('span');
  rowMeta.setAttribute('data-authoring-quiz-row-meta', '1');
  const rowEdit = makeDomNode('button');
  rowEdit.setAttribute('data-authoring-quiz-row-edit', '1');
  const rowDel = makeDomNode('button');
  rowDel.setAttribute('data-authoring-quiz-row-delete', '1');
  rowDiv.append(rowPrompt, rowTime, rowMeta, rowEdit, rowDel);
  rowTemplateContent.append(rowDiv);
  const rowTemplate = makeDomNode('template');
  rowTemplate.setAttribute('data-authoring-quiz-row', '1');
  rowTemplate.content = rowTemplateContent;

  const formEl = makeDomNode('form');
  formEl.setAttribute('data-authoring-quiz-form', '1');
  formEl.hidden = true;
  const formHeading = makeDomNode('h4');
  formHeading.setAttribute('data-authoring-quiz-form-heading', '1');
  const promptEl = makeDomNode('input');
  promptEl.setAttribute('data-authoring-quiz-prompt', '1');
  const secondsEl = makeDomNode('input');
  secondsEl.setAttribute('data-authoring-quiz-seconds', '1');
  const captureBtn = makeDomNode('button');
  captureBtn.setAttribute('data-authoring-quiz-capture', '1');
  const typeEl = makeDomNode('select');
  typeEl.setAttribute('data-authoring-quiz-type', '1');
  typeEl.value = 'multiple_choice';
  const choiceFieldsEl = makeDomNode('div');
  choiceFieldsEl.setAttribute('data-authoring-quiz-choice-fields', '1');
  const choicesEl = makeDomNode('textarea');
  choicesEl.setAttribute('data-authoring-quiz-choices', '1');
  const correctEl = makeDomNode('select');
  correctEl.setAttribute('data-authoring-quiz-correct', '1');
  choiceFieldsEl.append(choicesEl, correctEl);
  const saveBtn = makeDomNode('button');
  saveBtn.setAttribute('data-authoring-quiz-save', '1');
  const cancelBtn = makeDomNode('button');
  cancelBtn.setAttribute('data-authoring-quiz-cancel', '1');
  formEl.append(formHeading, promptEl, secondsEl, captureBtn, typeEl, choiceFieldsEl, saveBtn, cancelBtn);

  section.append(addBtn, previewBtn, writtenLabel, emptyEl, listEl, rowTemplate, formEl);
  quizHost.append(section);

  const switchDialog = makeDomNode('dialog');
  switchDialog.setAttribute('data-quiz-switch-dialog', '1');
  const switchCancel = makeDomNode('button');
  switchCancel.setAttribute('data-quiz-switch-cancel', '1');
  const switchConfirm = makeDomNode('button');
  switchConfirm.setAttribute('data-quiz-switch-confirm', '1');
  switchDialog.append(switchCancel, switchConfirm);

  const checkpointDialog = makeDomNode('dialog');
  checkpointDialog.setAttribute('data-checkpoint-editor', '1');

  frag.append(quizHost, switchDialog, checkpointDialog);
  const template = makeDomNode('template');
  template.setAttribute('data-quiz-panel', '1');
  template.content = frag;
  root.append(template, stage);

  return {root, stage, markers, heading, watch};
}

test('web/studio-question-controls.js covers isQuizAssignment, discardTimedInstructionsForQuiz, buildAssignmentTypeSwitchPatch, openNewAt, openEditById, and onSeek', async t => {
  const restore = saveGlobals(['document', 'confirm']);
  t.after(restore);
  globalThis.document = {
    activeElement: null,
    createElement: tag => makeDomNode(tag)
  };
  globalThis.confirm = () => false;

  assert.equal(isQuizAssignment({type: 'assignment', assessment: {type: 'quiz'}}), true);
  assert.equal(isQuizAssignment({type: 'assignment', assessment: {type: 'submission'}}), false);
  assert.equal(isQuizAssignment({type: 'lesson', assessment: {type: 'quiz'}}), false);

  assert.deepEqual(discardTimedInstructionsForQuiz(null), []);
  const filtered = discardTimedInstructionsForQuiz([
    null,
    {id: 'q1', is_teacher: true, is_study_material: true, comment_kind: 'question'},
    {id: 't1', is_teacher: true, is_study_material: true, timestamp: 12},
    {id: 'g1', is_teacher: true, is_study_material: true, text: 'General', feedback: [{id: 'f1'}]},
    {id: 's1', is_teacher: false, student_id: 'stu-1', timestamp: 5, text: 'Student note'}
  ]);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].id, 'g1');
  assert.equal('feedback' in filtered[0], false);
  assert.equal(filtered[1].id, 's1');

  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'lesson'}, 'quiz'), {code: 'INVALID_REQUEST'});
  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'assignment', locked: true}, 'quiz'), {code: 'READ_ONLY'});
  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'assignment'}, 'quiz', {locked: true}), {code: 'READ_ONLY'});
  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'assignment', quiz_questions: []}, 'quiz'), {code: 'INVALID_REQUEST'});
  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'assignment'}, 'bogus'), {code: 'INVALID_REQUEST'});
  assert.throws(() => buildAssignmentTypeSwitchPatch({type: 'assignment', publication_state: 'published'}, 'quiz'), {code: 'INVALID_REQUEST'});

  const pubUnchanged = buildAssignmentTypeSwitchPatch({
    type: 'assignment',
    publication_state: 'published',
    asset_id: 'vid-1',
    comments: [{id: 'g1', text: 'General'}]
  }, 'quiz');
  assert.equal(pubUnchanged.staged, true);
  assert.equal(pubUnchanged.patch, null);

  const pubChanged = buildAssignmentTypeSwitchPatch({
    type: 'assignment',
    publication_state: 'published',
    asset_id: 'vid-1',
    comments: [{id: 't1', timestamp: 5, text: 'Timed'}]
  }, 'quiz');
  assert.equal(pubChanged.staged, true);
  assert.deepEqual(pubChanged.patch, {comments: []});

  const draftQuiz = buildAssignmentTypeSwitchPatch({
    type: 'assignment',
    publication_state: 'draft',
    comments: [{id: 't1', timestamp: 5}]
  }, 'quiz');
  assert.equal(draftQuiz.staged, false);
  assert.equal(draftQuiz.patch.assessment.type, 'quiz');

  const toSub = buildAssignmentTypeSwitchPatch({type: 'assignment', assessment: {type: 'quiz'}}, 'submission');
  assert.equal(toSub.staged, false);
  assert.equal(toSub.patch.assessment.type, 'submission');

  // Missing section fallback
  const noopPanel = bindAssessmentQuizPanel(makeDomNode('div'));
  assert.equal(noopPanel.cancelForm(), true);
  noopPanel.openNewAt(10);
  noopPanel.openEditById('q1');

  // Full panel: openNewAt, openEditById, onSeek (line 307), cancelForm dirty reject/accept, Escape keydown
  const {root} = buildQuizDomFixture();
  const quizHost = root.querySelector('[data-quiz-panel]').content.cloneNode(true).querySelector('[data-quiz-panel-host]');
  let item = {
    type: 'assignment',
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q-1', question: 'What sign?', timestamp_ms: 15000, type: 'multiple_choice', choices: ['A', 'B'], correct_choice: 0}]
    }
  };
  const seeks = [];
  const ac = new AbortController();
  const panel = bindAssessmentQuizPanel(quizHost, {
    getItem: () => item,
    getPlayerSeconds: () => 5,
    canEdit: () => true,
    active: () => true,
    signal: ac.signal,
    onSeek: (sec, q) => seeks.push({sec, id: q.id})
  });
  panel.refresh(item);
  quizHost.querySelector('[data-authoring-quiz-row-time]').click();
  assert.deepEqual(seeks, [{sec: 15, id: 'q-1'}]);

  panel.openNewAt(22);
  assert.equal(quizHost.querySelector('[data-authoring-quiz-seconds]').value, '22');
  quizHost.querySelector('[data-authoring-quiz-prompt]').dispatch('input');
  assert.equal(panel.isDirty(), true);
  assert.equal(panel.cancelForm(), false); // confirm() returns false
  globalThis.confirm = () => true;
  quizHost.querySelector('[data-authoring-quiz-form]').dispatch('keydown', {key: 'Escape'});
  assert.equal(panel.isDirty(), false);

  panel.openEditById('q-1');
  assert.equal(quizHost.querySelector('[data-authoring-quiz-prompt]').value, 'What sign?');
  panel.openEditById('missing');
  ac.abort();
});

test('web/studio-authoring-quiz.js covers mountAuthoringQuiz editing, switching, staged quiz, preview, markers, and readOnly viewer', async t => {
  const restore = saveGlobals(['document', 'confirm']);
  t.after(restore);
  globalThis.document = {
    activeElement: null,
    createElement: tag => makeDomNode(tag)
  };
  globalThis.confirm = () => true;

  const {root, stage} = buildQuizDomFixture();
  const evalPanelNode = makeDomNode('aside');
  let evalOnClose = null;
  const evalPanel = {
    panel: evalPanelNode,
    openCustomPanel(mode, {onClose}) {
      evalPanelNode.dataset.panelMode = mode;
      evalOnClose = onClose;
      evalPanelNode.hidden = false;
      return true;
    },
    closeCustomPanel() {
      delete evalPanelNode.dataset.panelMode;
      evalOnClose = null;
      evalPanelNode.hidden = true;
    }
  };
  const sought = [];
  const previewed = [];
  let quizModeSynced = 0;
  const discussion = {
    evaluationPanel: evalPanel,
    seekTo: s => sought.push(s),
    syncQuizMode: () => { quizModeSynced += 1; },
    previewQuiz: qs => previewed.push(qs)
  };
  const player = {paused: false, currentTime: 12.6, pause() { this.paused = true; }};
  const entry = {is_assignment: true, locked: false};
  let item = {
    id: 'a-1',
    type: 'assignment',
    is_assignment: true,
    publication_state: 'draft',
    comments: [],
    assessment: {type: 'submission'}
  };
  let busy = false;
  let locked = false;
  const reports = [];
  let savePatchImpl = async patch => {
    item = {...item, ...patch};
    return item;
  };
  const ac = new AbortController();

  const mounted = mountAuthoringQuiz({
    root,
    stage,
    discussion,
    player,
    entry,
    getItem: () => item,
    canWrite: () => true,
    readOnly: false,
    isLocked: () => locked,
    isBusy: () => busy,
    active: () => true,
    signal: ac.signal,
    onSavePatch: patch => savePatchImpl(patch),
    onEntryCommentsChanged: () => {},
    report: msg => reports.push(msg)
  });

  const toggle = stage.querySelector('[data-quiz-mode-toggle]');
  const openBtn = stage.querySelector('[data-open-quiz-questions]');
  const quickAddBtn = stage.querySelector('[data-quiz-quick-add]');
  const switchDialog = stage.querySelector('[data-quiz-switch-dialog]');

  // Guard: busy blocks toggle
  busy = true;
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  assert.equal(toggle.checked, false);
  assert.ok(reports.at(-1).includes('Finish the current edit'));
  busy = false;

  // Guard: locked blocks toggle
  locked = true;
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  assert.equal(toggle.checked, false);
  assert.ok(reports.at(-1).includes('after a student has started'));
  locked = false;

  // Cancel via switchDialog cancel button
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  assert.equal(switchDialog.open, true);
  switchDialog.querySelector('[data-quiz-switch-cancel]').click();
  await settle();
  assert.equal(mounted.isQuizMode(), false);

  // Cancel via dialog cancel event
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  switchDialog.dispatch('cancel');
  await settle();
  assert.equal(mounted.isQuizMode(), false);

  // Confirm switch draft regular -> quiz
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  switchDialog.querySelector('[data-quiz-switch-confirm]').click();
  await waitFor(() => mounted.isQuizMode());
  assert.equal(quizModeSynced, 1);

  // Preview with 0 questions reports message
  evalPanelNode.querySelector('[data-quiz-preview]').click();
  assert.ok(reports.at(-1).includes('Add a quiz question first'));

  // Quick add question button opens form at player.currentTime
  quickAddBtn.click();
  assert.equal(player.paused, true);
  assert.equal(evalPanelNode.querySelector('[data-authoring-quiz-seconds]').value, '12');

  // Dirty form blocks evalOnClose and closeQuestionsPanel(false)
  evalPanelNode.querySelector('[data-authoring-quiz-prompt]').dispatch('input');
  globalThis.confirm = () => false;
  assert.equal(evalOnClose(), false);
  assert.equal(mounted.closeQuestionsPanel(false), false);
  globalThis.confirm = () => true;
  assert.equal(evalOnClose(), true);

  // Reopen via Questions button, populate a question, refresh, click marker & preview
  item = {
    ...item,
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q-9', question: 'Sign meaning?', timestamp_ms: 9000, type: 'multiple_choice', choices: ['Hello', 'Bye'], correct_choice: 0}]
    }
  };
  mounted.refresh();
  openBtn.click();
  const markerBtn = stage.querySelector('[data-evaluation-markers]').children[0];
  markerBtn.click();
  assert.equal(sought.at(-1), 9);

  evalPanelNode.querySelector('[data-quiz-preview]').click();
  assert.equal(previewed.length, 1);
  assert.equal(previewed[0][0].prompt, 'Sign meaning?');

  // Switch back to submission
  toggle.checked = false;
  toggle.dispatch('change');
  await settle();
  switchDialog.querySelector('[data-quiz-switch-confirm]').click();
  await waitFor(() => !mounted.isQuizMode());
  assert.ok(reports.at(-1).includes('Switched to regular assignment'));

  // Published assignment with asset_id -> staged quiz, then error branch on savePatch
  item = {id: 'a-1', type: 'assignment', is_assignment: true, publication_state: 'published', asset_id: 'vid-1', comments: [], assessment: {type: 'submission'}};
  mounted.refresh();
  toggle.checked = true;
  toggle.dispatch('change');
  await settle();
  switchDialog.querySelector('[data-quiz-switch-confirm]').click();
  await waitFor(() => mounted.isQuizMode());
  assert.equal(mounted.isDirty(), true); // stagedQuiz is true
  assert.ok(reports.at(-1).includes('Add at least one question'));

  // Error during switch
  savePatchImpl = async () => { throw new Error('Network failed'); };
  toggle.checked = false;
  toggle.dispatch('change');
  await settle();
  switchDialog.querySelector('[data-quiz-switch-confirm]').click();
  await waitFor(() => reports.some(r => r.includes('Network failed')));
  assert.equal(mounted.isSaving(), false);
  ac.abort();

  // Read-only viewer without stage heading or evaluationPanel (covers showViewerChoices + syncReadOnlyControls + fallback host)
  const roFixture = buildQuizDomFixture();
  roFixture.heading.remove();
  const roAc = new AbortController();
  const roItem = {
    type: 'assignment',
    is_assignment: true,
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q-ro', question: 'Viewer Q', timestamp_ms: 4000, type: 'multiple_choice', choices: ['One', 'Two'], correct_choice: 1}]
    }
  };
  const roMounted = mountAuthoringQuiz({
    root: roFixture.root,
    stage: roFixture.stage,
    discussion: {evaluationPanel: null, seekTo() {}, syncQuizMode() {}, previewQuiz() {}},
    player,
    entry: {is_assignment: true, locked: false},
    getItem: () => roItem,
    canWrite: () => false,
    readOnly: true,
    isLocked: () => false,
    isBusy: () => false,
    active: () => true,
    signal: roAc.signal,
    onSavePatch: async () => roItem,
    onEntryCommentsChanged: () => {},
    report: () => {}
  });
  assert.equal(roMounted.isQuizMode(), true);
  roMounted.openAddQuickQuestion(); // guarded in readOnly
  const roMeta = roFixture.stage.querySelector('[data-authoring-quiz-row-meta]');
  assert.ok(roMeta.children.some(c => String(c.textContent).includes('1. One · 2. Two')));
  assert.equal(roFixture.stage.querySelector('[data-authoring-quiz-add]').hidden, true);
  roAc.abort();
});

// ---------------------------------------------------------------------------
// 6. web/studio-authoring.js
// ---------------------------------------------------------------------------
test('web/studio-authoring.js handles stale history state, own-state Back, non-own-state Back, and throwing history.back', async () => {
  const makeHistoryWindow = initialState => {
    const target = new EventTarget();
    const stack = [initialState];
    let idx = 0;
    let backCalls = 0;
    let replaceCalls = 0;
    let throwOnBack = false;
    target.history = {
      get state() { return stack[idx]; },
      pushState(st) {
        stack.splice(idx + 1);
        stack.push(st);
        idx = stack.length - 1;
      },
      replaceState(st) {
        replaceCalls += 1;
        stack[idx] = st;
      },
      back() {
        backCalls += 1;
        if (throwOnBack) throw new Error('back blocked');
        if (idx > 0) idx -= 1;
        target.dispatchEvent(new Event('popstate'));
      }
    };
    return {
      win: target,
      get backCalls() { return backCalls; },
      get replaceCalls() { return replaceCalls; },
      setThrow(v) { throwOnBack = v; }
    };
  };

  const makeAuthoringRoot = () => {
    const status = makeDomNode('p');
    const back = makeDomNode('button');
    return {
      status,
      back,
      root: {
        hidden: true,
        inert: true,
        querySelector: sel => sel.includes('-status') ? status : sel.includes('-back') ? back : null
      }
    };
  };

  // Entering on stale authoring state uses replaceState and exits cleanly on Back
  const h1 = makeHistoryWindow({authoring: true});
  const r1 = makeAuthoringRoot();
  let exited1 = 0;
  const s1 = await mountAuthoring(r1.root, {
    source: {accountId: 'a', documentId: 'd1', workspace: 'assignment', nodeId: 'n1'},
    locks: {request: (name, _cfg, accept) => accept({name})},
    canEdit: () => true,
    historyWindow: h1.win,
    backLabel: 'Back',
    actions: {back: () => { exited1 += 1; s1.dispose(); }}
  });
  assert.equal(h1.replaceCalls, 1);
  // Popstate while still on own state is ignored
  h1.win.dispatchEvent(new Event('popstate'));
  assert.equal(s1.active(), true);
  // Clicking Back when history.back throws clears navigating so retry works
  h1.setThrow(true);
  r1.back.click();
  assert.equal(s1.active(), true);
  h1.setThrow(false);
  // Clicking Back when history state was replaced by something else exits directly without calling history.back
  const beforeBack = h1.backCalls;
  h1.win.history.pushState({other: true});
  r1.back.click();
  assert.equal(exited1, 1);
  assert.equal(h1.backCalls, beforeBack);
  assert.equal(s1.active(), false);

  // Normal entry + abort while own state calls replaceState + history.back
  const h2 = makeHistoryWindow({page: 'classes'});
  const r2 = makeAuthoringRoot();
  const s2 = await mountAuthoring(r2.root, {
    source: {accountId: 'a', documentId: 'd2', workspace: 'assignment', nodeId: 'n2'},
    locks: {request: (name, _cfg, accept) => accept({name})},
    canEdit: () => true,
    historyWindow: h2.win,
    backLabel: 'Back',
    actions: {back: () => s2.dispose()}
  });
  s2.dispose();
  assert.equal(h2.backCalls, 1);
  assert.equal(h2.replaceCalls, 1);
});

// ---------------------------------------------------------------------------
// 8. web/teacher-studio-evaluation.js
// ---------------------------------------------------------------------------
test('web/teacher-studio-evaluation.js covers feedback-save-library guards, openCustomPanel/closeCustomPanel, and shouldIgnoreShortcut', async t => {
  const restore = saveGlobals(['document', 'window']);
  t.after(restore);

  const feedbackPanel = makeDomNode('aside');
  feedbackPanel.id = 'feedback-panel';
  const tsWrap = makeDomNode('div');
  tsWrap.className = 'feedback-timestamp';
  const startInput = makeDomNode('input');
  startInput.id = 'feedback-start';
  tsWrap.append(startInput);

  const details = makeDomNode('details');
  const privateNote = makeDomNode('textarea');
  privateNote.id = 'private-note';
  details.append(privateNote);

  const ids = [
    'feedback-resize-handle', 'close-feedback', 'feedback-text-editor',
    'feedback-clip-edit-controls', 'feedback-clip-preview', 'feedback-clip-video',
    'feedback-clip-empty', 'feedback-note', 'editor-record', 'editor-upload', 'editor-library',
    'remove-feedback', 'done-feedback', 'attached-clips', 'feedback-note-display',
    'published-feedback-text', 'published-feedback-note', 'no-feedback', 'feedback-editor',
    'feedback-status', 'feedback-save-library',
    'feedback-choose-library', 'feedback-title'
  ];
  feedbackPanel.append(tsWrap, details);
  for (const id of ids) {
    const el = makeDomNode(id.includes('video') ? 'video' : id.includes('note') ? 'textarea' : 'button');
    el.id = id;
    feedbackPanel.append(el);
  }

  const root = makeDomNode('div');
  const commentsHost = makeDomNode('div');
  commentsHost.className = 'unit-comments';
  const markerList = makeDomNode('div');
  markerList.setAttribute('data-evaluation-markers', '1');
  root.append(commentsHost, markerList);

  const docListeners = new Map();
  globalThis.document = {
    activeElement: null,
    getElementById: id => id === 'feedback-panel' ? feedbackPanel : null,
    createElement: tag => makeDomNode(tag),
    querySelector: () => null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter(f => f !== fn));
    },
    dispatchKey(evt) {
      for (const fn of [...(docListeners.get('keydown') || [])]) fn(evt);
    }
  };
  globalThis.window = new EventTarget();

  const player = makeDomNode('video');
  const notifications = [];
  const savedToLibrary = [];
  let allowEdit = true;
  let saveLibraryImpl = (clip, note) => savedToLibrary.push({clip, note});

  const mounted = mountTeacherEvaluation(root, {
    player,
    storage: {cachedPlaybackUrl: async id => 'blob:' + id, bindPlayer() {}, mediaSession: null},
    notify: (msg, err) => notifications.push({msg, err}),
    saveLibrary: (clip, note) => saveLibraryImpl(clip, note)
  });

  const saveLibBtn = mounted.panel.querySelector('#studio-evaluation-feedback-save-library');
  const closeBtn = mounted.panel.querySelector('#studio-evaluation-close-feedback');

  // Open context with an entry that has no clip yet
  const ctx = {
    key: 'ctx-1',
    entries: [{id: 'e1', start: 2, end: 2, note: 'Good sign', clips: []}],
    canView: () => true,
    canEdit: () => allowEdit,
    save: async () => {}
  };
  mounted.open(ctx, {entryId: 'e1'});

  // Guard 1: read-only
  allowEdit = false;
  saveLibBtn.click();
  assert.match(notifications.at(-1).msg, /read-only/);

  // Guard 2: no clip attached
  allowEdit = true;
  saveLibBtn.click();
  assert.match(notifications.at(-1).msg, /Attach a feedback video/);

  // Guard 3: local unsynced clip
  ctx.entries[0].clips = [{asset_id: 'local:clip-1'}];
  mounted.open(ctx, {entryId: 'e1'});
  saveLibBtn.click();
  assert.match(notifications.at(-1).msg, /finish synchronizing/);

  // Guard 4: synced clip succeeds
  ctx.entries[0].clips = [{asset_id: 'asset-synced-1'}];
  mounted.open(ctx, {entryId: 'e1'});
  saveLibBtn.click();
  assert.equal(savedToLibrary.length, 1);
  assert.equal(savedToLibrary[0].clip.asset_id, 'asset-synced-1');

  // Guard 5: saveLibrary throws
  saveLibraryImpl = () => { throw new Error('Dialog unavailable'); };
  saveLibBtn.click();
  assert.match(notifications.at(-1).msg, /Could not open Teacher Response Library: Dialog unavailable/);

  // Guard 6: saveLibrary omitted
  const mountedNoSaveLib = mountTeacherEvaluation(root, {
    player,
    storage: {cachedPlaybackUrl: async id => 'blob:' + id, bindPlayer() {}, mediaSession: null},
    notify: (msg, err) => notifications.push({msg, err})
  });
  mountedNoSaveLib.open(ctx, {entryId: 'e1'});
  mountedNoSaveLib.panel.querySelector('#studio-evaluation-feedback-save-library').click();
  assert.match(notifications.at(-1).msg, /unavailable here/);
  mountedNoSaveLib.destroy();

  // openCustomPanel / closeCustomPanel / close-feedback customPanelClose returning false vs true
  let allowCustomClose = false;
  assert.equal(mounted.openCustomPanel('questions', {label: 'Questions', onClose: () => allowCustomClose}), true);
  assert.equal(mounted.panel.dataset.panelMode, 'questions');
  assert.equal(mounted.panel.hidden, false);

  // Shortcut is ignored while custom panel is open
  let shortcutPrevented = false;
  globalThis.document.dispatchKey({
    key: 'f',
    defaultPrevented: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    target: makeDomNode('div'),
    preventDefault() { shortcutPrevented = true; }
  });
  assert.equal(shortcutPrevented, false);

  // Close blocked when customPanelClose returns false
  closeBtn.click();
  assert.equal(mounted.panel.dataset.panelMode, 'questions');
  // Close allowed when customPanelClose returns true
  allowCustomClose = true;
  closeBtn.click();
  assert.equal(mounted.panel.dataset.panelMode, undefined);
  assert.equal(mounted.panel.hidden, true);

  // open() closes custom panel if open
  mounted.openCustomPanel('questions', {label: 'Questions'});
  mounted.open(ctx, {entryId: 'e1'});
  assert.equal(mounted.panel.dataset.panelMode, undefined);
  mounted.destroy();
});

// ---------------------------------------------------------------------------
// 9. web/teaching-library.js
// ---------------------------------------------------------------------------
test('web/teaching-library.js covers open(), canProceedToOpen(), resetOpenView(), scrollToEditor(), and hostDialog failure', async t => {
  const restore = saveGlobals([
    'document', 'window', 'navigator', 'localStorage', 'confirm',
    'MutationObserver', 'requestAnimationFrame'
  ]);
  t.after(restore);
  globalThis.MutationObserver = class { observe() {} disconnect() {} };

  const makeAutoSlot = tag => {
    const n = makeDomNode(tag);
    const sub = new Map();
    const fallbackChild = makeDomNode('div');
    Object.defineProperty(n, 'lastElementChild', {get() { return this.children.at(-1) || fallbackChild; }});
    n.querySelector = sel => {
      if (!sub.has(sel)) sub.set(sel, makeAutoSlot(sel.includes('btn') || sel.includes('studio') ? 'button' : 'div'));
      return sub.get(sel);
    };
    n.cloneNode = () => makeAutoSlot(tag);
    return n;
  };
  const ids = new Map();
  const ensureId = (id, tag = 'div') => {
    if (!ids.has(id)) {
      const n = makeAutoSlot(tag);
      n.id = id;
      ids.set(id, n);
    }
    return ids.get(id);
  };
  const page = ensureId('teaching-library-page', 'section');
  page.hidden = true;
  const hostDialog = makeDomNode('dialog');
  hostDialog.open = false;
  hostDialog.append(page);

  const previewPanel = ensureId('teaching-library-preview-panel', 'div');
  const closeBtn = ensureId('teaching-library-close', 'button');

  const docQueryCache = new Map();
  globalThis.document = {
    body: makeDomNode('body'),
    getElementById: id => id.endsWith('-template')
      ? {content: {firstElementChild: makeAutoSlot('dialog')}}
      : ensureId(id, id.includes('video') ? 'video' : 'div'),
    createElement: tag => makeAutoSlot(tag),
    createComment: () => makeDomNode('comment'),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    createDocumentFragment: () => makeDomNode('fragment'),
    querySelector: sel => {
      if (!docQueryCache.has(sel)) docQueryCache.set(sel, makeAutoSlot('div'));
      return docQueryCache.get(sel);
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.window = {
    confirm: () => true,
    addEventListener() {},
    removeEventListener() {},
    history: {pushState() {}, replaceState() {}}
  };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  globalThis.localStorage = {getItem: () => null, setItem() {}, removeItem() {}};
  globalThis.confirm = () => true;

  const rafQueue = [];
  globalThis.requestAnimationFrame = fn => { rafQueue.push(fn); return rafQueue.length; };

  let openDialogShouldOpen = true;
  const notices = [];
  const storage = {
    user: {id: 'u-tl-c2'},
    request: async () => ({entries: []}),
    cachedPlaybackUrl: async () => 'blob:tl-c2'
  };

  const lib = createTeachingLibrary({
    storage,
    request: storage.request,
    notify: (msg, err) => notices.push({msg, err}),
    onOpen: () => { if (openDialogShouldOpen) hostDialog.open = true; },
    onClose: () => { hostDialog.open = false; }
  });

  // Invalid type -> returns false
  assert.equal(lib.open('not-a-type'), false);

  // If onOpen does not open hostDialog -> throws and hides presentation (line 1102)
  openDialogShouldOpen = false;
  assert.throws(() => lib.open('response'), /Could not open/);
  assert.equal(page.hidden, true);

  // Normal open with initial (new item) triggers scrollToEditor via rAF
  openDialogShouldOpen = true;
  assert.equal(lib.open('response', {initial: {title: 'New Response'}}), true);
  assert.equal(closeBtn.getAttribute('aria-label'), 'Back to Review');
  assert.equal(rafQueue.length, 1);
  previewPanel.hidden = false;
  rafQueue.shift()();
  assert.ok(previewPanel._scrolledIntoView);

  // Already open with same type/select and no initial -> returns true without resetting
  assert.equal(lib.open('response'), true);

  // Stale unhidden page with closed dialog is cleaned up before reopening
  hostDialog.open = false;
  assert.equal(lib.open('assignment'), true);
  assert.equal(closeBtn.getAttribute('aria-label'), 'Back to Classes');

  // Close when hidden & dialog closed is a no-op returning true
  lib.close();
  assert.equal(lib.close(), true);
});
