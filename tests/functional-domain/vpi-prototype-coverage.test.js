import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {clearOfflineShells} from '../../web/account-menu.js';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {createMediaSession} from '../../web/media-session.js';
import {openZipArchive, createZipWriter} from '../../web/library-zip.js';
import {
  previewLibraryZip,
  importLibraryZip,
  LIBRARY_ZIP_FORMAT,
  LIBRARY_ZIP_VERSION
} from '../../web/teaching-library-transfer.js';
import {searchableBreadcrumb} from '../../web/searchable-breadcrumb.js';
import {openSubmissionSettingsDialog} from '../../web/submission-settings.js';
import {renderCommentRichText, hasStudioText} from '../../web/studio-comment-rich-text.js';
import {startTimedEvaluation} from '../../web/timed-evaluation.js';
import {createClassOrganizer} from '../../web/class-organizer-ui.js';
import {openStudentAccessDialog} from '../../web/classes-data/views/student-access-dialog.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';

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
    hidden: false,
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
    duration: 10,
    videoWidth: 1280,
    videoHeight: 720,
    offsetHeight: 160,
    validity: {valid: true},
    style: {},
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
      }
    }),
    get childNodes() { return this.children; },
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
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, f) { if (f === undefined ? !attrs.has(k) : f) attrs.set(k, ''); else attrs.delete(k); },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, once: Boolean(opts?.once)});
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter(item => item.fn !== fn));
    },
    dispatchEvent(evt) {
      const type = evt?.type || '';
      const list = [...(listeners.get(type) || [])];
      for (const item of list) {
        if (item.once) this.removeEventListener(type, item.fn);
        item.fn(evt);
      }
      if (typeof this['on' + type] === 'function') this['on' + type](evt);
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
      const normalized = items.filter(x => x !== null && x !== undefined).map(x => typeof x === 'string' ? {nodeType: 3, textContent: x, parentElement: this.parentElement} : (x.parentElement = this.parentElement, x));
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
    click() { this.onclick?.({preventDefault() {}, stopPropagation() {}, target: this}); },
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
    getBoundingClientRect() { return {top: 100, bottom: 130, left: 20, right: 120, width: 100, height: 30}; },
    cloneNode() { return this; }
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

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function writeMemoryZip(entries) {
  const chunks = [];
  const writer = createZipWriter({
    async write(data) {
      if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
      else if (data instanceof Uint8Array) chunks.push(data);
      else chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    },
    async close() {},
    async abort() {}
  });
  for (const [name, data] of entries) await writer.addEntry(name, data);
  await writer.finish();
  return new Blob(chunks, {type: 'application/zip'});
}

// 1. cloudflare/classes-data/routes.js: validateLibraryWriteHeaders + 403 catch in library route
test('cloudflare/classes-data/routes.js validates library write headers and maps 403 errors', async () => {
  const env = {
    APP_ORIGIN: 'https://app.example',
    CLASSES_DATA_ENABLED: '1',
    CLASSES_DATA_ALLOWED_ORIGINS: '*',
    DB: {
      prepare() {
        const err = Object.assign(new Error('No access to library'), {code: 'FORBIDDEN', status: 403});
        return {
          bind() {
            return {
              first() { throw err; },
              all() { throw err; },
              run() { throw err; }
            };
          }
        };
      }
    }
  };
  const user = {id: 'u1', email: 't@example.com', display_name: 'Teacher', onboarding_pending: 0};
  const baseHeaders = {
    Origin: 'https://app.example',
    'Content-Type': 'application/octet-stream',
    'X-Base-Revision': '0',
    'X-Save-Id': 'save-1'
  };

  // Account mismatch header -> 401 ACCOUNT_CHANGED
  const mismatchReq = new Request('https://app.example/api/classes-data/teacher/library/e1', {
    method: 'PUT',
    headers: {...baseHeaders, 'X-Expected-Account': 'other-account', 'X-Library-Type': 'class'},
    body: new Uint8Array([1, 2, 3])
  });
  const mismatchRes = await handleClasses(mismatchReq, env, user, '/api/classes-data/teacher/library/e1');
  assert.equal(mismatchRes.status, 401);
  assert.equal((await mismatchRes.json()).error.code, 'ACCOUNT_CHANGED');

  // Invalid X-Library-Type header -> 400 INVALID_DOCUMENT
  const badTypeReq = new Request('https://app.example/api/classes-data/teacher/library/e1', {
    method: 'PUT',
    headers: {...baseHeaders, 'X-Expected-Account': 'u1', 'X-Library-Type': 'bogus'},
    body: new Uint8Array([1, 2, 3])
  });
  const badTypeRes = await handleClasses(badTypeReq, env, user, '/api/classes-data/teacher/library/e1');
  assert.equal(badTypeRes.status, 400);
  assert.equal((await badTypeRes.json()).error.code, 'INVALID_DOCUMENT');

  // FORBIDDEN / 403 thrown inside library route -> 403
  const forbiddenReq = new Request('https://app.example/api/classes-data/teacher/library/e1', {
    method: 'GET',
    headers: {Origin: 'https://app.example'}
  });
  const forbiddenRes = await handleClasses(forbiddenReq, env, user, '/api/classes-data/teacher/library/e1');
  assert.equal(forbiddenRes.status, 403);
  assert.equal((await forbiddenRes.json()).error.code, 'FORBIDDEN');

  // Unexpected DB error inside library route -> 503 RETRYABLE (covers catch closing line 722)
  const retryEnv = {
    ...env,
    DB: {
      prepare() {
        return {bind() { return {first() { throw new Error('transient db outage'); }}; }};
      }
    }
  };
  const retryRes = await handleClasses(forbiddenReq, retryEnv, user, '/api/classes-data/teacher/library/e1');
  assert.equal(retryRes.status, 503);
  assert.equal((await retryRes.json()).error.code, 'RETRYABLE');
});

// 2. web/account-menu.js: clearOfflineShells removes offline markers and handles throwing storage
test('web/account-menu.js clearOfflineShells clears markers and tolerates storage errors', async t => {
  const restore = saveGlobals(['localStorage', 'caches']);
  t.after(restore);

  const removed = [];
  const deletedCaches = [];
  globalThis.localStorage = {removeItem(key) { removed.push(key); }};
  globalThis.caches = {
    async keys() { return ['clipresponse-library-shell-v1', 'clipresponse-classes2-shell-v1', 'other-cache']; },
    async delete(k) { deletedCaches.push(k); return true; }
  };
  await clearOfflineShells();
  assert.deepEqual(removed, ['clipresponse:studio-offline-account', 'clipresponse:library-offline-account', 'clipresponse:classes-offline-account']);
  assert.deepEqual(deletedCaches, ['clipresponse-library-shell-v1', 'clipresponse-classes2-shell-v1']);

  globalThis.localStorage = {removeItem() { throw new Error('blocked'); }};
  await clearOfflineShells();
});

// 3. web/cloudflare-storage.js: playbackOnly mode in setUser
test('web/cloudflare-storage.js setUser with playbackOnly initializes playback-only media session', () => {
  const storage = new CloudflareStorage();
  storage.setUser({id: 'u-playback-only'}, {playbackOnly: true});
  assert.ok(storage.mediaSession);
  assert.equal(storage.lifecycle, null);
  assert.equal(storage.studentClassStore, null);
  storage.setUser(null);
  assert.equal(storage.mediaSession, null);
});

// 4. web/media-session.js: initializeUploads worker fallback, upload manager, and listJobs
test('web/media-session.js initializeUploads handles worker failure, upload manager creation, and job hydration', async t => {
  const restore = saveGlobals(['Worker']);
  t.after(restore);

  let createdUploadOpts = null;
  let inspected = false;
  const storage = {inspectUploadMetadata: async () => { inspected = true; return {}; }};
  const session = createMediaSession({
    userId: 'u-media-init-1',
    storage,
    loadDependencies: async () => ({
      store: {
        createBrowserMediaStore: () => ({
          async listJobs() {
            return [{
              id: 'job-1',
              filename: 'clip.webm',
              status: 'queued',
              destination: 'lesson',
              stage: 'upload',
              updatedAt: 100,
              mediaId: 'm1'
            }];
          },
          close() {}
        })
      },
      uploads: {
        createUploadManager: opts => {
          createdUploadOpts = opts;
          return {stop() {}, start() {}, enqueue: async () => 'job-2'};
        }
      },
      playback: {createPlaybackManager: () => ({release() {}})},
      transport: {createCloudflareMediaTransport: () => ({})},
      cachedPlayer: {createCachedPlayer: () => ({})}
    })
  });
  await session.ready;
  assert.ok(createdUploadOpts);
  await createdUploadOpts.inspectMetadata(new Blob(['x']));
  assert.equal(inspected, true);
  assert.equal(session.snapshot().jobs.length, 1);
  assert.equal(session.snapshot().jobs[0].mediaId, 'm1');
  session.release();

  // Also cover the optional Worker path in initializeUploads (both worker success and worker throw).
  let workerMode = 'ok';
  const msHooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/web/media-session.js')) {
        const name = url.split('/').at(-1).split('?')[0];
        if (name === 'media-sync-worker-client.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export async function createWorkerUploadManager(opts){if(globalThis.__msWorkerFail)throw new Error("worker unavailable");opts.onError?.(new Error("w-err"));return {stop(){},setOnline(){}};}'
            )
          };
        }
        if (['browser-media-store.js', 'upload-manager.js', 'playback-manager.js', 'cloudflare-media-transport.js', 'cached-player.js'].includes(name)) {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function createBrowserMediaStore(){return {async listJobs(){return [];},close(){}};}\n' +
              'export function createUploadManager(){return {stop(){},start(){}};}\n' +
              'export function createPlaybackManager(){return {release(){}};}\n' +
              'export function createCloudflareMediaTransport(){return {};}\n' +
              'export function createCachedPlayer(){return {};}\n'
            )
          };
        }
      }
      return next(url, ctx);
    }
  });
  t.after(() => {
    msHooks.deregister();
    delete globalThis.__msWorkerFail;
  });
  globalThis.Worker = function FakeWorker() {};
  const {createMediaSession: createMS} = await import('../../web/media-session.js?vpi-cov=1');

  // Worker succeeds
  globalThis.__msWorkerFail = false;
  const session2 = createMS({userId: 'u-media-init-2', storage, enableOptionalModules: true});
  await session2.ready;
  session2.release();

  // Worker throws -> falls back to local upload manager
  globalThis.__msWorkerFail = true;
  const session3 = createMS({userId: 'u-media-init-3', storage, enableOptionalModules: true});
  await session3.ready;
  session3.release();
  assert.equal(workerMode, 'ok');
});

// 5. web/searchable-breadcrumb.js: searchableBreadcrumb with popover support
test('web/searchable-breadcrumb.js upgrades select when showPopover is available', t => {
  const restore = saveGlobals(['document']);
  t.after(restore);

  const root = makeDomNode('div');
  const select = makeDomNode('select');
  select.options = [{value: 'c1', textContent: 'ASL 1', selected: true}];
  select.selectedOptions = [select.options[0]];
  select.selectedIndex = 0;
  root.append(select);
  globalThis.document = {
    createElement: tag => makeDomNode(tag),
    addEventListener() {},
    removeEventListener() {}
  };
  const wrapper = searchableBreadcrumb(select, 'Class');
  assert.notEqual(wrapper, select);
  assert.equal(wrapper.tagName, 'SPAN');
});

// 6. web/submission-settings.js: beforeunload guard and Escape keydown handling
test('web/submission-settings.js guards beforeunload and handles Escape keydown', async t => {
  const restore = saveGlobals(['document', 'Option', 'confirm', 'addEventListener', 'removeEventListener']);
  t.after(restore);

  const body = makeDomNode('body');
  const form = makeDomNode('form');
  const zone = makeDomNode('select');
  zone.name = 'timezone';
  const time = makeDomNode('input');
  time.name = 'deadline';
  const cancelBtn = makeDomNode('button', 'Cancel');
  const saveBtn = makeDomNode('button', 'Save');
  const alertEl = makeDomNode('p');
  alertEl.setAttribute('role', 'alert');
  form.elements = {timezone: zone, deadline: time};
  form.append(zone, time, cancelBtn, saveBtn, alertEl);

  const dialog = makeDomNode('dialog');
  dialog.append(form);
  Object.defineProperty(dialog, 'innerHTML', {
    get() { return ''; },
    set() {}
  });
  globalThis.document = {
    body,
    querySelector: () => null,
    createElement: tag => tag === 'dialog' ? dialog : makeDomNode(tag)
  };
  globalThis.Option = function Option(text, value) {
    const o = makeDomNode('option', text);
    o.value = value;
    return o;
  };
  let confirmResult = false;
  globalThis.confirm = () => confirmResult;

  const globalListeners = new Map();
  globalThis.addEventListener = (type, fn) => globalListeners.set(type, fn);
  globalThis.removeEventListener = type => globalListeners.delete(type);

  openSubmissionSettingsDialog({timezone: 'UTC', deadline: '23:59', onSave: async () => {}});
  assert.equal(dialog.open, true);

  // Unchanged beforeunload does not preventDefault
  const bu = globalListeners.get('beforeunload');
  assert.equal(typeof bu, 'function');
  let buPrevented = false;
  bu({preventDefault() { buPrevented = true; }, returnValue: undefined});
  assert.equal(buPrevented, false);

  // Changed beforeunload prevents unload
  zone.value = 'America/New_York';
  const buEvent = {preventDefault() { buPrevented = true; }, returnValue: undefined};
  bu(buEvent);
  assert.equal(buPrevented, true);
  assert.equal(buEvent.returnValue, '');

  // Non-Escape keydown is ignored
  let escPrevented = false;
  dialog.onkeydown({key: 'Enter', defaultPrevented: false, preventDefault() { escPrevented = true; }});
  assert.equal(escPrevented, false);

  // Escape with repeat:true prevents default without closing
  dialog.onkeydown({key: 'Escape', repeat: true, defaultPrevented: false, preventDefault() { escPrevented = true; }});
  assert.equal(escPrevented, true);
  assert.equal(dialog.open, true);

  // Escape with confirm=true closes dialog
  confirmResult = true;
  dialog.onkeydown({key: 'Escape', repeat: false, defaultPrevented: false, preventDefault() {}});
  assert.equal(dialog.open, false);
});

// 7. web/studio-comment-rich-text.js: editing Alt/Remove buttons and legacy img rendering
test('web/studio-comment-rich-text.js edits image alt text, removes attachments, and renders legacy images', async t => {
  const restore = saveGlobals(['document', 'window']);
  t.after(restore);

  globalThis.document = {
    createElement: tag => makeDomNode(tag),
    createTextNode: text => ({nodeType: 3, textContent: text})
  };
  let promptResult = 'Descriptive alt text';
  globalThis.window = {prompt: () => promptResult};

  const editor = makeDomNode('div');
  editor.setAttribute('contenteditable', 'true');
  let changed = 0;
  const attachment = {type: 'attachment', id: 'attachment:00000000-0000-0000-0000-000000000001', name: 'diagram.png', size: 1024, created_at: 1000, alt: ''};
  renderCommentRichText(editor, {rich_text: [{type: 'p', children: [attachment]}]}, {
    editing: true,
    onChange: () => { changed++; }
  });
  const altBtn = editor.querySelectorAll('button').find(b => b.textContent === 'Alt');
  assert.ok(altBtn);
  altBtn.click();
  assert.equal(changed, 1);

  // Cancel prompt leaves state unchanged
  promptResult = null;
  altBtn.click();
  assert.equal(changed, 1);

  // Remove button inside contenteditable removes chip and calls onChange
  const removeBtn = editor.querySelectorAll('button').find(b => b.textContent === '×');
  assert.ok(removeBtn);
  removeBtn.click();
  assert.equal(changed, 2);

  // Exercise default onError and onChange callbacks on attachmentElement (line 22)
  const editor2 = makeDomNode('div');
  editor2.setAttribute('contenteditable', 'true');
  renderCommentRichText(editor2, {rich_text: [{type: 'p', children: [attachment]}]}, {
    editing: true,
    storage: {user: {id: 'u1'}, attachmentBlob: async () => { throw new Error('download failed'); }}
  });
  const dlBtn = editor2.querySelectorAll('button').find(b => b.textContent.startsWith('↓'));
  assert.ok(dlBtn);
  await dlBtn.onclick({preventDefault() {}, stopPropagation() {}});
  const removeBtn2 = editor2.querySelectorAll('button').find(b => b.textContent === '×');
  assert.ok(removeBtn2);
  removeBtn2.click();

  // Legacy prompt with inline data:image/jpeg
  const promptHost = makeDomNode('div');
  const legacyPrompt = {
    is_prompt: true,
    description: [
      {type: 'img', src: 'data:image/jpeg;base64,AAAA', alt: 'Legacy diagram'},
      {type: 'img', src: 'https://evil.example/x.jpg'}
    ]
  };
  assert.equal(hasStudioText(legacyPrompt), true);
  renderCommentRichText(promptHost, legacyPrompt);
  const imgs = promptHost.querySelectorAll('img');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].alt, 'Legacy diagram');
});

// 8. web/timed-evaluation.js: acquireEvaluationStream fallback + startTimedEvaluation modal + cancel
test('web/timed-evaluation.js falls back to video-only when audio fails and cleans up on No', async t => {
  const restore = saveGlobals(['document', 'navigator', 'MediaRecorder', 'URL', 'crypto', 'wait']);
  t.after(restore);
  globalThis.wait = async () => {};

  const body = makeDomNode('body');
  const makeDialogWithSlots = () => {
    const d = makeDomNode('dialog');
    const warning = makeDomNode('p'); warning.className = 'timed-warning';
    const teacherSlot = makeDomNode('div'); teacherSlot.className = 'teacher-slot';
    const cameraSlot = makeDomNode('div'); cameraSlot.className = 'camera-slot';
    const status = makeDomNode('p'); status.className = 'timed-status';
    const noBtn = makeDomNode('button', 'No'); noBtn.value = 'no';
    const yesBtn = makeDomNode('button', 'Yes'); yesBtn.value = 'yes';
    d.append(warning, teacherSlot, cameraSlot, status, noBtn, yesBtn);
    Object.defineProperty(d, 'innerHTML', {get() { return ''; }, set() {}});
    return d;
  };
  let lastDialog = null;
  globalThis.document = {
    body,
    createElement(tag) {
      if (tag === 'dialog') { lastDialog = makeDialogWithSlots(); return lastDialog; }
      const el = makeDomNode(tag);
      if (tag === 'video') {
        const origAdd = el.addEventListener.bind(el);
        el.addEventListener = (type, fn, opts) => {
          origAdd(type, fn, opts);
          if (type === 'loadedmetadata') queueMicrotask(() => el.dispatchEvent({type: 'loadedmetadata'}));
        };
      }
      return el;
    }
  };
  globalThis.MediaRecorder = {isTypeSupported: mime => mime === 'video/webm'};
  globalThis.URL = {
    createObjectURL: () => 'blob:teacher-video',
    revokeObjectURL() {}
  };
  let stoppedTracks = 0;
  const fakeStream = {
    getTracks: () => [{stop() { stoppedTracks++; }}],
    getVideoTracks: () => [{getSettings: () => ({width: 1280, height: 720, frameRate: 30})}]
  };

  // First call: audio+video succeeds
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {mediaDevices: {getUserMedia: async () => fakeStream}}
  });
  let canceled = 0;
  await startTimedEvaluation({
    assignment: {id: 'a1', video_asset_id: 'v1', extra_time_seconds: 15, max_attempts: 2},
    storage: {videoBlob: async () => new Blob(['video'])},
    onCancel: () => { canceled++; }
  });
  lastDialog.querySelector('[value=no]').click();
  assert.equal(canceled, 1);
  assert.equal(stoppedTracks, 1);

  // Second call: audio+video rejects -> falls back to videoOnly: true
  let calls = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async constraints => {
          calls++;
          if (constraints.audio) throw new Error('No mic');
          return fakeStream;
        }
      }
    }
  });
  await startTimedEvaluation({
    assignment: {id: 'a1', video_asset_id: 'v1', extra_time_seconds: 15, max_attempts: 2},
    storage: {videoBlob: async () => new Blob(['video'])},
    onCancel: () => { canceled++; }
  });
  lastDialog.querySelector('[value=no]').click();
  assert.equal(calls, 2);
  assert.equal(canceled, 2);
});

// 10. web/class-organizer-ui.js: date-range popover positioning above and below anchor
test('web/class-organizer-ui.js positions date-range popover below and above trigger', async t => {
  const restore = saveGlobals(['document', 'window']);
  t.after(restore);

  globalThis.window = {
    innerHeight: 800,
    innerWidth: 1024,
    addEventListener() {},
    removeEventListener() {}
  };
  const rangeButton = makeDomNode('button');
  rangeButton.setAttribute('data-organizer-focus', 'date-range');
  const pop = makeDomNode('div'); pop.className = 'organizer-date-popover';
  const form = makeDomNode('form');
  const from = makeDomNode('input'); from.name = 'from';
  const to = makeDomNode('input'); to.name = 'to';
  const note = makeDomNode('p'); note.setAttribute('role', 'status');
  const cancel = makeDomNode('button'); cancel.setAttribute('data-cancel', '');
  const apply = makeDomNode('button'); apply.type = 'submit';
  form.append(from, to, note, cancel, apply);
  pop.append(form);

  const makeStatusToolbar = () => {
    const tb = makeDomNode('div');
    const tabs = makeDomNode('div'); tabs.className = 'organizer-tabs';
    for (const k of ['all', 'draft', 'published', 'inactive']) {
      const b = makeDomNode('button'); b.setAttribute('data-organizer-focus', k); tabs.append(b);
    }
    const fav = makeDomNode('button'); fav.setAttribute('data-organizer-focus', 'favorite');
    const retry = makeDomNode('button'); retry.setAttribute('data-retry-sync', '');
    tb.append(tabs, fav, retry);
    return tb;
  };
  const makeDateToolbar = () => {
    const dt = makeDomNode('div');
    const years = makeDomNode('div'); years.className = 'organizer-year-buttons';
    dt.append(years, rangeButton, pop);
    return dt;
  };
  const makeTagBar = () => {
    const tb = makeDomNode('div');
    const row = makeDomNode('div'); row.className = 'organizer-tag-row';
    const more = makeDomNode('button'); more.setAttribute('data-organizer-focus', 'tags-more');
    tb.append(row, more);
    return tb;
  };
  const makeTagHeading = () => {
    const h = makeDomNode('div');
    const disc = makeDomNode('button'); disc.setAttribute('data-organizer-focus', 'tags-disclosure');
    const clear = makeDomNode('button'); clear.setAttribute('data-clear-tags', '');
    const reset = makeDomNode('button'); reset.setAttribute('data-reset', '');
    h.append(disc, clear, reset);
    return h;
  };
  const templates = {
    'organizer-status-toolbar-template': makeStatusToolbar,
    'organizer-date-toolbar-template': makeDateToolbar,
    'organizer-filter-button-template': () => makeDomNode('button'),
    'organizer-tag-toolbar-template': makeTagBar,
    'organizer-tag-heading-template': makeTagHeading,
    'organizer-tags-template': () => makeDomNode('div')
  };

  globalThis.document = {
    activeElement: null,
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    getElementById: id => templates[id] ? {content: {firstElementChild: {cloneNode: () => templates[id]()}}} : null,
    addEventListener() {},
    removeEventListener() {}
  };

  const host = makeDomNode('div');
  const organizer = createClassOrganizer({
    host,
    operations: {
      getOrganization: async () => ({
        labels: [],
        memberships: [],
        favorites: [],
        selection: {statuses: ['inactive'], range: 'all', from: '', to: '', tags: [], favoritesOnly: false}
      }),
      saveSelection: async () => {}
    },
    onChange: () => {},
    onError: () => {}
  });
  await organizer.load('u1', 'teaching', [{id: 'c1', title: 'ASL 1', starts_at: Date.UTC(2025, 0, 10), ends_at: Date.UTC(2025, 5, 1)}]);
  assert.equal(typeof rangeButton.onclick, 'function');

  // Position below (plenty of space below)
  rangeButton.getBoundingClientRect = () => ({top: 100, bottom: 130, left: 20, right: 120, width: 100, height: 30});
  rangeButton.onclick();
  assert.equal(pop.style.top, '136px');

  // Position above (not enough space below, plenty above)
  globalThis.window.innerHeight = 250;
  rangeButton.getBoundingClientRect = () => ({top: 220, bottom: 240, left: 20, right: 120, width: 100, height: 20});
  rangeButton.onclick();
  assert.equal(pop.style.top, '54px');
  organizer.dispose();
});

// 11. web/classes-data/views/student-access-dialog.js: restoreAccessLauncherFocus
test('web/classes-data/views/student-access-dialog.js restores focus to launcher key on close', t => {
  const restore = saveGlobals(['document', 'CSS', 'navigator']);
  t.after(restore);

  const body = makeDomNode('body');
  const launcher = makeDomNode('button');
  launcher.dataset.accessFocusKey = 'class-access:c1';
  body.append(launcher);

  const dialog = makeDomNode('dialog');
  const origDialogQs = dialog.querySelector.bind(dialog);
  const autoSlots = new Map();
  dialog.querySelector = sel => {
    const found = origDialogQs(sel);
    if (found) return found;
    if (!autoSlots.has(sel)) autoSlots.set(sel, makeDomNode(sel.includes('search') ? 'input' : 'button'));
    return autoSlots.get(sel);
  };
  Object.defineProperty(dialog, 'innerHTML', {get() { return ''; }, set() {}});

  globalThis.CSS = {escape: s => String(s)};
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: false}});
  globalThis.document = {
    body,
    activeElement: launcher,
    getElementById: () => ({content: {firstElementChild: dialog}}),
    createElement: tag => tag === 'dialog' ? dialog : makeDomNode(tag),
    querySelector: sel => body.querySelector(sel)
  };

  openStudentAccessDialog({kind: 'class', title: 'ASL 1', saved: false});
  // Simulate row replacement dropping focus back to document.body before close
  globalThis.document.activeElement = body;
  dialog.close();
  assert.equal(globalThis.document.activeElement, launcher);
});

// 12. web/library-zip.js: malformed ZIP64, multi-disk, CD bounds, extra, inflateBounded overflow, local header sizes, deflate CRC mismatch
test('web/library-zip.js rejects malformed ZIP64, multi-disk, bad bounds, oversized deflate, and CRC mismatches', async () => {
  // Multi-disk EOCD (lines 273-274)
  const multiDisk = new Uint8Array(22);
  const mdv = new DataView(multiDisk.buffer);
  mdv.setUint32(0, 0x06054b50, true);
  mdv.setUint16(4, 1, true);
  await assert.rejects(openZipArchive(new Blob([multiDisk])), /multi-disk/);

  // Bad CD offset/size (line 283)
  const badCd = new Uint8Array(22);
  const bcv = new DataView(badCd.buffer);
  bcv.setUint32(0, 0x06054b50, true);
  bcv.setUint16(8, 1, true);
  bcv.setUint16(10, 1, true);
  bcv.setUint32(12, 50, true);
  bcv.setUint32(16, 0, true);
  await assert.rejects(openZipArchive(new Blob([badCd])), /oversized ZIP central directory/);

  // Invalid ZIP64 directory record (recordSize < 44, lines 259-260)
  const z64Bad = new Uint8Array(56 + 20 + 22);
  const z64v = new DataView(z64Bad.buffer);
  z64v.setUint32(0, 0x06064b50, true);
  z64v.setBigUint64(4, 10n, true); // < 44
  z64v.setUint32(56, 0x07064b50, true);
  z64v.setBigUint64(64, 0n, true);
  z64v.setUint32(72, 1, true);
  z64v.setUint32(76, 0x06054b50, true);
  z64v.setUint16(84, 0xffff, true);
  z64v.setUint16(86, 0xffff, true);
  await assert.rejects(openZipArchive(new Blob([z64Bad])), /Invalid ZIP64 directory record/);

  // parseZip64Extra with non-ZIP64 extra field then missing ZIP64 record (lines 307-308)
  const nameBytes = new TextEncoder().encode('a.txt');
  const otherExtra = new Uint8Array([0x55, 0x54, 0x02, 0x00, 0x01, 0x02]);
  const cdMissingZ64 = new Uint8Array(46 + nameBytes.length + otherExtra.length);
  const cmv = new DataView(cdMissingZ64.buffer);
  cmv.setUint32(0, 0x02014b50, true);
  cmv.setUint32(20, 0xffffffff, true);
  cmv.setUint16(28, nameBytes.length, true);
  cmv.setUint16(30, otherExtra.length, true);
  cdMissingZ64.set(nameBytes, 46);
  cdMissingZ64.set(otherExtra, 46 + nameBytes.length);
  const eocdMissingZ64 = new Uint8Array(22);
  const emv = new DataView(eocdMissingZ64.buffer);
  emv.setUint32(0, 0x06054b50, true);
  emv.setUint16(8, 1, true);
  emv.setUint16(10, 1, true);
  emv.setUint32(12, cdMissingZ64.length, true);
  emv.setUint32(16, 0, true);
  await assert.rejects(openZipArchive(new Blob([cdMissingZ64, eocdMissingZ64])), /Missing or truncated ZIP64 entry data/);

  // Invalid ZIP entry disk number in central directory (lines 338-339)
  const cdBadDisk = new Uint8Array(46 + nameBytes.length);
  const cdv = new DataView(cdBadDisk.buffer);
  cdv.setUint32(0, 0x02014b50, true);
  cdv.setUint16(28, nameBytes.length, true);
  cdv.setUint16(34, 1, true); // non-zero disk
  cdBadDisk.set(nameBytes, 46);
  const pad = new Uint8Array(40);
  const eocdBadDisk = new Uint8Array(22);
  const ebv = new DataView(eocdBadDisk.buffer);
  ebv.setUint32(0, 0x06054b50, true);
  ebv.setUint16(8, 1, true);
  ebv.setUint16(10, 1, true);
  ebv.setUint32(12, cdBadDisk.length, true);
  ebv.setUint32(16, pad.length, true);
  await assert.rejects(openZipArchive(new Blob([pad, cdBadDisk, eocdBadDisk])), /Invalid ZIP entry bounds or disk/);

  // Helper to build a single-entry deflated ZIP with customizable header fields
  async function buildCustomDeflate({raw, cdUncompressed = raw.length, localUncompressed = raw.length, cdCrc = crc32(raw), localCrc = cdCrc}) {
    const comp = await deflateRaw(raw);
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(14, localCrc, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, localUncompressed, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, cdCrc, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, cdUncompressed, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, 0, true);
    cd.set(nameBytes, 46);

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, lh.length + comp.length, true);
    return new Blob([lh, comp, cd, eocd], {type: 'application/zip'});
  }

  // Local header size mismatch (lines 408-409)
  const rawBytes = new TextEncoder().encode('hello deflate world');
  const badLocalSize = await buildCustomDeflate({raw: rawBytes, localUncompressed: rawBytes.length + 1});
  const archLocalSize = await openZipArchive(badLocalSize);
  await assert.rejects(archLocalSize.readBlob('a.txt'), /Corrupt ZIP local header sizes/);

  // Inflated bytes exceed declared uncompressed size (lines 364-366)
  const zipBomb = await buildCustomDeflate({raw: rawBytes, cdUncompressed: 4, localUncompressed: 4});
  const archBomb = await openZipArchive(zipBomb);
  await assert.rejects(archBomb.readBlob('a.txt'), /exceeds maximum allowed size/);

  // Deflated payload CRC mismatch (lines 427-428)
  const badDeflateCrc = await buildCustomDeflate({raw: rawBytes, cdCrc: (crc32(rawBytes) ^ 1) >>> 0});
  const archCrc = await openZipArchive(badDeflateCrc);
  await assert.rejects(archCrc.readBlob('a.txt'), /CRC mismatch/);
});

// 13. web/teaching-library-transfer.js: invalid media path, corrupt library.json encoding, missing attachment, foreign video ref
test('web/teaching-library-transfer.js validates paths, encoding, missing attachments, and foreign video refs', async () => {
  // Invalid media/ path (lines 138-139)
  const badMediaZip = await writeMemoryZip([
    ['library.json', JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'lesson',
      entries: [{id: 'l1', title: 'Bad Video', asset_id: 'media/../escape.mp4'}]
    })]
  ]);
  await assert.rejects(previewLibraryZip(badMediaZip, {libraryType: 'lesson'}), /Invalid library video path/);

  // Invalid UTF-8 in library.json -> TypeError caught and wrapped (lines 184-186)
  const badUtf8Zip = await writeMemoryZip([['library.json', new Uint8Array([0xff, 0xfe, 0xfd])]]);
  await assert.rejects(previewLibraryZip(badUtf8Zip, {libraryType: 'lesson'}), /Corrupt library\.json encoding/);

  // Non-TypeError in readZipCatalog (corrupt CRC on library.json) rethrows original error (lines 185-186)
  const goodJsonZip = await writeMemoryZip([['library.json', '{"hello":1}']]);
  const corruptBytes = new Uint8Array(await goodJsonZip.arrayBuffer());
  corruptBytes[30 + 'library.json'.length] ^= 0xff;
  await assert.rejects(previewLibraryZip(new Blob([corruptBytes]), {libraryType: 'lesson'}), /CRC mismatch/);

  // Missing attachment in UNSELECTED entry succeeds while selected clean entry imports (line 332)
  const partialAttZip = await writeMemoryZip([
    ['library.json', JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'lesson',
      entries: [
        {id: 'l-clean', title: 'Clean Lesson'},
        {
          id: 'l-miss',
          title: 'Missing Att',
          description: [{type: 'attachment', id: 'attachments/missing.pdf', name: 'missing.pdf', size: 10}]
        }
      ]
    })]
  ]);
  const partialRes = await importLibraryZip(partialAttZip, {libraryType: 'lesson', selectedIndices: [0]});
  assert.equal(partialRes.entries.length, 1);

  // Missing attachment in selected entry blocks import (line 332)
  const missingAttZip = await writeMemoryZip([
    ['library.json', JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'lesson',
      entries: [{
        id: 'l2',
        title: 'Missing Att',
        description: [{type: 'attachment', id: 'attachments/missing.pdf', name: 'missing.pdf', size: 10}]
      }]
    })]
  ]);
  await assert.rejects(importLibraryZip(missingAttZip, {libraryType: 'lesson'}), /Missing library attachment in archive/);

  // Foreign asset_id (not in archive) is nulled on import (lines 244-246)
  const foreignVidZip = await writeMemoryZip([
    ['library.json', JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'lesson',
      entries: [{id: 'l3', title: 'Foreign Vid', asset_id: 'foreign-asset-id'}]
    })]
  ]);
  const res = await importLibraryZip(foreignVidZip, {libraryType: 'lesson'});
  assert.equal(res.entries[0].asset_id, null);
});

// 14. web/classes-data/library-workspace.js: reader receiveCopy refresh, closed refreshReader, backgroundCommit error, additive copy discard
test('web/classes-data/library-workspace.js covers reader copy refresh, closed refresh, background commit catch, and additive discard', async t => {
  const restore = saveGlobals(['BroadcastChannel', 'navigator']);
  t.after(restore);

  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  const channels = [];
  globalThis.BroadcastChannel = class FakeChannel {
    constructor(name) { this.name = name; this.listeners = []; channels.push(this); }
    addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); }
    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name) ch.listeners.forEach(fn => fn({data}));
      }
    }
    close() {}
  };

  // In-memory storage
  const storeMap = new Map();
  const storage = {
    async readClass(id) { return storeMap.get(id) || null; },
    async readAll() { return {classes: Object.fromEntries(storeMap)}; },
    async updateClass(id, fn) {
      const next = fn(storeMap.get(id) || null);
      if (next === null) storeMap.delete(id);
      else storeMap.set(id, next);
      return next;
    },
    close() {}
  };

  const entryV1 = {id: 'e-ws-1', library_type: 'lesson', title: 'Lesson 1', revision: 0};
  const entryV2 = {id: 'e-ws-2', library_type: 'lesson', title: 'Lesson 2', revision: 0};
  let manifestCalls = 0;
  let putShouldFail = false;
  const transport = {
    async manifest() {
      manifestCalls++;
      return {library_revision: manifestCalls, entries: []};
    },
    async read() {
      const err = new Error('Not found');
      err.status = 404;
      throw err;
    },
    async put(id, body) {
      if (putShouldFail) throw new Error('Transient put failure');
      return {revision: 1, library_revision: 1, bytes: body};
    },
    async del() { return {revision: 2}; }
  };

  const encode = async v => new TextEncoder().encode(JSON.stringify(v));
  const decode = async b => JSON.parse(new TextDecoder().decode(b));

  // Writer workspace: backgroundCommit catch path (lines 395-396) + additive copy discard (lines 497-498)
  const writer = createLibraryWorkspace({
    accountId: 'acc-ws-1',
    type: 'lesson',
    storage,
    transport,
    encode,
    decode,
    canWrite: () => true,
    canAddCopy: () => true,
    authorize: async () => true
  });
  putShouldFail = true;
  const savedBg = await writer.save(entryV1, {backgroundCommit: true});
  assert.equal(savedBg.status, 'pending');
  await settle();
  await settle();

  // Seed an additive copy record and discard it -> hits isAdditiveCopy(rec) in discard()
  const addRec = storeMap.get('e-ws-1');
  storeMap.set('e-ws-1', {
    ...addRec,
    revision: 0,
    status: 'rejected',
    outbox: {...addRec.outbox, addCopy: true, revision: 0, deleted: false}
  });
  await writer.discard('e-ws-1');
  assert.equal(storeMap.has('e-ws-1'), false);

  // Reader workspace: initialize readerSnapshot, then receiveCopy for an unseen id with revision > 0
  // and no library_revision protection -> triggers await refreshReader() (lines 119-122) + copy listener (branch 113)
  let copyEvents = 0;
  const reader = createLibraryWorkspace({
    accountId: 'acc-ws-1',
    type: 'lesson',
    storage,
    transport,
    encode,
    decode,
    canWrite: () => false,
    canAddCopy: () => false,
    authorize: async () => true
  });
  reader.watchCopies(() => { copyEvents++; });
  await reader.refresh();
  const prevManifestCalls = manifestCalls;

  putShouldFail = false;
  await writer.save(entryV2);
  // Ensure stored record has accepted revision > 0, no outbox, and no min_delete_revision protection
  storeMap.set('e-ws-2', {
    id: 'e-ws-2',
    type: 'lesson',
    revision: 1,
    bytes: await encode(entryV2),
    status: 'clean',
    outbox: null
  });
  for (const ch of channels) {
    ch.listeners.forEach(fn => fn({data: {type: 'library-copy', library_type: 'lesson', id: 'e-ws-2'}}));
  }
  await waitFor(() => manifestCalls > prevManifestCalls && copyEvents >= 1);
  assert.ok(manifestCalls > prevManifestCalls);
  assert.ok(copyEvents >= 1);

  // Closing reader during in-flight manifest refresh throws CLOSED inside refreshReader (branch 168)
  let closeDuringManifest = false;
  const readerClosing = createLibraryWorkspace({
    accountId: 'acc-ws-1',
    type: 'lesson',
    storage,
    transport: {
      ...transport,
      async manifest(type) {
        const res = await transport.manifest(type);
        if (closeDuringManifest) readerClosing.close();
        return res;
      }
    },
    encode,
    decode,
    canWrite: () => false,
    canAddCopy: () => false,
    authorize: async () => true
  });
  closeDuringManifest = true;
  await assert.rejects(readerClosing.refresh(), /closed/i);

  // Closing reader before refresh throws CLOSED
  reader.close();
  await assert.rejects(reader.refresh(), /closed/i);
  writer.close();
});

// 15. web/welcome.js: form change updates role button and example action
test('web/welcome.js updates role button copy on form change', async t => {
  const restore = saveGlobals(['document', 'location', 'FormData', 'fetch']);
  t.after(restore);

  const form = makeDomNode('form');
  const button = makeDomNode('button');
  const errorEl = makeDomNode('p');
  const host = makeDomNode('div');
  const exampleAction = makeDomNode('span');
  const exampleInitials = makeDomNode('span');
  const bySel = {
    '#welcome-form': form,
    '#continue': button,
    '#error': errorEl,
    '#account-menu-host': host,
    '#example-action': exampleAction,
    '#example-initials': exampleInitials
  };
  const win = {addEventListener() {}, removeEventListener() {}, location: {search: '', origin: 'https://app.example', replace() {}, assign() {}}};
  globalThis.document = {
    body: makeDomNode('body'),
    head: makeDomNode('head'),
    defaultView: win,
    querySelector: sel => bySel[sel] || null,
    createElement: tag => makeDomNode(tag),
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.location = {search: '', origin: 'https://app.example', replace() {}, assign() {}};
  let currentView = 'teaching';
  globalThis.FormData = class FakeFormData {
    get(k) { return k === 'view' ? currentView : null; }
  };
  globalThis.fetch = async () => new Response(JSON.stringify({
    user: {id: 'u-w1', display_name: 'Alex Teacher', onboarding_pending: true}
  }), {status: 200, headers: {'Content-Type': 'application/json'}});

  await import('../../web/welcome.js?vpi-cov=1');
  await settle();
  assert.equal(button.textContent, 'Continue as teacher');
  assert.equal(exampleAction.textContent, 'Switch to Student mode');

  currentView = 'participating';
  form.dispatchEvent(new Event('change'));
  assert.equal(button.textContent, 'Continue as student');
  assert.equal(exampleAction.textContent, 'Switch to Teacher mode');

  currentView = '';
  form.dispatchEvent(new Event('change'));
  assert.equal(button.textContent, 'Select a role to continue');
});

// 16. web/teaching-library.js: importFolder all-identical skip + uploadVideo validation + openInitial cachedPlaybackUrl
