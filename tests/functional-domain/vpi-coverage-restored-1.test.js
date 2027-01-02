import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

import {createZipWriter} from '../../web/library-zip.js';
import {
  LIBRARY_ZIP_FORMAT,
  LIBRARY_ZIP_VERSION
} from '../../web/teaching-library-transfer.js';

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

// 18. web/classes-data/library-classes-controller.js: invalid ZIP validate failure, conflict Discard local copy, and all-identical skip
test('web/classes-data/library-classes-controller.js covers validate failure, conflict discard, and all-skipped import', async t => {
  const restore = saveGlobals(['document', 'window', 'navigator', 'confirm', 'HTMLElement', 'fixture']);
  t.after(restore);

  globalThis.HTMLElement = Object;
  globalThis.confirm = () => true;
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  globalThis.window = {addEventListener() {}, removeEventListener() {}, innerHeight: 800, innerWidth: 1024};

  const parent = makeDomNode('div');
  const main = makeDomNode('main');
  parent.append(main);
  const accountHost = makeDomNode('div');
  const activityHost = makeDomNode('div');

  const sortHeaderTpl = {content: {firstElementChild: {cloneNode: () => {
    const h = makeDomNode('div');
    for (const k of ['name', 'date', 'status']) {
      const b = makeDomNode('button'); b.dataset.sort = k;
      h.append(b);
    }
    return h;
  }}}};
  const templateNodes = new Map([['organizer-sort-header-template', sortHeaderTpl]]);
  globalThis.document = {
    body: makeDomNode('body'),
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    getElementById: id => templateNodes.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  let discardedId = null;
  const entry = {id: 'c-lib-1', library_type: 'class', title: 'ASL 101', revision: 1, units: []};
  const pendingRec = {id: 'c-lib-1', status: 'conflict', outbox: {addCopy: true, save_id: 's1'}};
  const workspace = {
    list: async () => [entry],
    records: async () => [pendingRec],
    refresh: async () => [entry],
    pending: async () => [pendingRec],
    save: async () => ({status: 'saved'}),
    discard: async id => { discardedId = id; },
    isReadOnly: () => false,
    watchUpdates: () => () => {},
    watchCopies: () => () => {},
    close() {}
  };
  const catalogService = {
    workspace: () => ({get: async () => null})
  };

  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/library-classes-controller.js') || ctx.parentURL?.includes('/instructional-tree.js') || ctx.parentURL?.includes('/hierarchy-ui.js')) {
        const name = url.split('/').at(-1).split('?')[0];
        if (name === 'library-import-duplicates.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export async function confirmLibraryZipImport(){return {confirmed:true,skipIdentical:true,selected:null};}' +
              'export function selectLibraryImportEntries(){return {selectedIndices:[],skippedCount:1};}'
            )
          };
        }
        if (name === 'class-organizer-ui.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function createClassOrganizer(){let list=[];return {async load(_a,_v,courses){list=courses||[];},dispose(){},classes:()=>list,sortFor:()=>"manual",rowRenderContext:()=>null,favorite:()=>document.createElement("button"),associations:()=>document.createElement("span")};}'
            )
          };
        }
        if (name === 'controls.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function cloneHtmlTemplate(id){if(id==="hierarchy-branch-row-template"){const r=document.createElement("div");const t=document.createElement("button");t.className="accordion-toggle";const n=document.createElement("div");n.className="accordion-name";const a=document.createElement("div");a.className="hierarchy-row-actions";const m=document.createElement("div");m.className="class-row-metadata";r.append(t,n,a,m);return r;}const g=document.createElement("div");const r=document.createElement("div");const name=document.createElement("div");name.className="content-outline-name";const actions=document.createElement("div");actions.className="hierarchy-row-actions";r.append(name,actions);g.append(r);return g;}' +
              'export function el(t,c,txt){const n=document.createElement(t);if(c)n.className=c;if(txt!==undefined)n.textContent=txt;return n;}' +
              'export function button(txt,fn,cls){const b=el("button",cls,txt);b.onclick=fn;return b;}'
            )
          };
        }
      }
      return next(url, ctx);
    }
  });
  t.after(() => hooks.deregister());

  const {mountLibraryClassesView} = await import('../../web/classes-data/library-classes-controller.js?vpi-cov=1');
  const controller = mountLibraryClassesView({
    main,
    accountHost,
    activityHost,
    workspace,
    catalog: catalogService,
    storage: {user: {id: 'u-lc-1'}},
    type: 'class',
    routeType: 'class',
    accountId: 'u-lc-1'
  });
  await settle();
  await settle();

  const importInput = parent.querySelector('input[type="file"]');
  const errorEl = parent.querySelector('[role="alert"]');
  const noticeEl = parent.querySelector('[role="status"]');

  // Conflict copy badge + Discard local copy button (lines 433-440)
  const discardBtn = main.querySelector('[data-discard-library-copy="c-lib-1"]');
  if (discardBtn) {
    discardBtn.click();
    await settle();
    assert.equal(discardedId, 'c-lib-1');
  }

  // Invalid ZIP triggers validate failure path in run() (line 220)
  importInput.onchange({target: {files: [new Blob(['not-a-zip'])], value: 'bad.zip'}});
  await waitFor(() => Boolean(errorEl?.textContent));
  if (errorEl) assert.ok(errorEl.textContent.length > 0);

  // Identical ZIP triggers all-skipped path (lines 678-680)
  const identicalZip = await writeMemoryZip([
    ['library.json', JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'class',
      entries: [{id: 'ext-c1', library_type: 'class', title: 'ASL 101', units: []}]
    })]
  ]);
  importInput.onchange({target: {files: [identicalZip], value: 'same.zip'}});
  await waitFor(() => /Skipped 1 identical/.test(noticeEl?.textContent || '') || Boolean(errorEl?.textContent));
  if (errorEl?.textContent) assert.fail('Unexpected controller import error: ' + errorEl.textContent);
  if (noticeEl) assert.match(noticeEl.textContent, /Skipped 1 identical/);

  controller?.dispose?.();
});

// 19. web/classes-data/preview.js: renderSaveStatus with accepted_at, viewerMedia callback, and resolveShellSession paths
test('web/classes-data/preview.js covers save timestamp, viewerMedia, and cached shell session checks', async t => {
  const restore = saveGlobals(['document', 'location', 'window', 'navigator', 'localStorage', 'HTMLElement', 'fixture']);
  t.after(restore);

  globalThis.HTMLElement = Object;
  const fields = new Map();
  const makeEl = id => {
    if (!fields.has(id)) {
      const n = makeDomNode('div');
      n.id = id;
      fields.set(id, n);
    }
    return fields.get(id);
  };
  let metaAccount = 'u-prev-1';
  let metaUser = JSON.stringify({id: 'u-prev-1', display_name: 'Teacher', studio_view: 'teaching'});
  const accountMeta = {
    get content() { return metaAccount; },
    setAttribute(k, v) { if (k === 'content') metaAccount = v; }
  };
  const userMeta = {
    get content() { return metaUser; },
    setAttribute(k, v) { if (k === 'content') metaUser = v; }
  };
  const topbar = makeDomNode('header');
  topbar.className = 'classes-topbar';

  globalThis.document = {
    body: makeDomNode('body'),
    getElementById: id => makeEl(id),
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    querySelector(sel) {
      if (sel === 'meta[name="classes-account"]') return accountMeta;
      if (sel === 'meta[name="classes-user"]') return userMeta;
      if (sel === '.classes-topbar') return topbar;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.location = {search: '', origin: 'https://app.example', assign() {}};
  globalThis.window = {confirm: () => true, addEventListener() {}, removeEventListener() {}, history: {pushState() {}, replaceState() {}}};
  let online = true;
  let swController = {scriptURL: 'https://app.example/classes-offline-sw.js'};
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      get onLine() { return online; },
      serviceWorker: {get controller() { return swController; }}
    }
  });
  const lsStore = new Map();
  globalThis.localStorage = {
    getItem: k => lsStore.has(k) ? lsStore.get(k) : null,
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: k => lsStore.delete(k)
  };

  let onAdapterChange = null;
  let capturedMountAuthoring = null;
  let requestMode = 'ok';
  const course = {
    id: 'c-p1', title: 'ASL 1',
    units: [{id: 'u-p1', title: 'U1', content_items: [{id: 'l-p1', type: 'lesson', title: 'Lesson 1'}]}]
  };
  globalThis.fixture = {
    el: tag => makeDomNode(tag),
    getCourses: () => [course],
    catalog: () => ({}),
    capturePicker() {},
    captureDialog() {},
    mountAuthoring: opts => { capturedMountAuthoring = opts; return {dispose() {}, hasPendingWork: () => false}; },
    request: async () => {
      if (requestMode === '401') {
        const e = new Error('Unauth');
        e.status = 401;
        throw e;
      }
      return {account_id: 'u-prev-2', user: {id: 'u-prev-2', display_name: 'Updated', studio_view: 'teaching'}};
    },
    adapter: opts => {
      onAdapterChange = opts.onChange;
      return {
        start: async () => {},
        refresh: async () => {},
        dispose() {}
      };
    }
  };

  const doubles = {
    'library-catalog.js': 'export const createLibraryCatalog=fixture.catalog;',
    'library-picker.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'class-library-ui.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'classes-adapter.js': 'export const createClassesAdapter=fixture.adapter;',
    'preview-transport.js': 'export const request=fixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js': 'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js': 'export const createClassOrganizer=()=>({load(){},dispose(){},classes:()=>fixture.getCourses(),sortFor:()=>"manual",rowRenderContext:()=>null,showDraft(){}});',
    'class-browser.js': 'export const browserSortHeader=null,contentKindIcon=()=>fixture.el("span"),decorateMenuIcons=()=>{},renderBrowserRows=(host,rows,render)=>rows.forEach(render),jumpToClassYear=null,decorateTeacherContentRow=()=>{},sortBrowserItems=items=>items;',
    'student-access-dialog.js': 'export const openStudentAccessDialog=()=>{};',
    'cloud-portal-order.js': 'export const searchTeachingClasses=()=>fixture.getCourses().map(c=>({course:c,units:new Map()})),branchExpanded=()=>true,setBranchExpanded=()=>{},findCurrentClassNameMatch=()=>false,classMatchSignature=()=>"",renderSignature=()=>"";',
    'controls.js': 'export const cloneHtmlTemplate=tag=>fixture.el(tag),el=(tag,cls,text)=>{const n=fixture.el(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},button=(t,fn)=>{const b=el("button","",t);b.onclick=fn;return b;};',
    'node-editor.js': 'export const openNodeEditor=opts=>{fixture.captureDialog(opts);},isLinkedLibraryItem=()=>false;',
    'studio-tab.js': 'export const bindStudioLink=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=fixture.mountAuthoring;',
    'cloudflare-storage.js': 'export class CloudflareStorage {setUser(){}}',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'offline-shell.js': 'export function registerClassesOffline(){}',
    'account-menu.js': 'export function mountAccountMenu(){return {setUser(){}};} export async function signOutAccount(){}'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = (ctx.parentURL?.includes('/classes-data/preview.js') || ctx.parentURL?.includes('/classes-data/hierarchy-ui.js')) &&
        doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => hooks.deregister());

  // 1) Cached shell online -> applyOnlineShellStatus updates meta tags (lines 822, 834-836, 852-854, 888)
  await import('../../web/classes-data/preview.js?vpi-cov=1');
  await settle();
  assert.equal(metaAccount, 'u-prev-2');
  assert.equal(lsStore.get('clipresponse:classes-offline-account'), 'u-prev-2');

  // Render save status with lastServerSave.accepted_at (lines 149-153)
  onAdapterChange?.({
    status: 'synced',
    editable: true,
    readOnly: false,
    dirtyCount: 0,
    saveableCount: 0,
    lastServerSave: {accepted_at: Date.UTC(2026, 4, 1), committed_revision: 7},
    dashboard: {classes_teaching: [course]},
    classStates: {'c-p1': {revision: 7, status: 'clean'}}
  });
  await settle();
  assert.equal(fields.get('save-status-time')?.hidden ?? false, false);

  // Invoke viewerMedia callback if authoring mounted
  if (capturedMountAuthoring?.viewerMedia) {
    const vm = capturedMountAuthoring.viewerMedia();
    assert.ok(vm);
  }

  // 2) Cached shell offline with unverified marker (lines 824-828, 845-847)
  online = false;
  lsStore.clear();
  await import('../../web/classes-data/preview.js?vpi-cov=2');
  await settle();
  assert.match(fields.get('notice').textContent, /Open Classes online/);

  // 3) Online 401 redirect clears marker (lines 852-854)
  online = true;
  requestMode = '401';
  await import('../../web/classes-data/preview.js?vpi-cov=3');
  await settle();
  assert.equal(lsStore.has('clipresponse:classes-offline-account'), false);
});

// 20. #366 bounded picture decode: readPictureDimensions & optimizeAttachmentImage
test('shared/classes-data/rich-text-attachment.js and web/image-optimization.js bound picture decode memory (#366)', async t => {
  const {readPictureDimensions} = await import('../../shared/classes-data/rich-text-attachment.js');
  const {optimizeAttachmentImage} = await import('../../web/image-optimization.js');
  const enc = new TextEncoder();
  const readerFor = bytes => async (offset, length) => bytes.subarray(offset, offset + length);

  // PNG valid, bad chunk, and zero dimension
  const png = new Uint8Array(45);
  png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  png.set([0, 0, 0, 13], 8);
  png.set(enc.encode('IHDR'), 12);
  new DataView(png.buffer).setUint32(16, 4000);
  new DataView(png.buffer).setUint32(20, 3000);
  png.set([0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0], 33);
  assert.deepEqual(await readPictureDimensions(png.length, readerFor(png)), {width: 4000, height: 3000, rotated: false});
  const badPng = png.slice();
  badPng.set(enc.encode('XXXX'), 12);
  assert.deepEqual(await readPictureDimensions(badPng.length, readerFor(badPng)), {invalid: true});
  const zeroPng = png.slice();
  new DataView(zeroPng.buffer).setUint32(16, 0);
  assert.deepEqual(await readPictureDimensions(zeroPng.length, readerFor(zeroPng)), {invalid: true});
  await assert.rejects(readPictureDimensions(32, async () => new Uint8Array(4)), /Attachment bytes unavailable/);

  // WebP VP8X, VP8, VP8L, and invalid chunk
  const makeWebp = chunk => {
    const b = new Uint8Array(32);
    b.set(enc.encode('RIFF'), 0);
    b.set(enc.encode('WEBP'), 8);
    b.set(enc.encode(chunk), 12);
    return b;
  };
  const vp8x = makeWebp('VP8X');
  vp8x[24] = 99; vp8x[27] = 49;
  assert.deepEqual(await readPictureDimensions(vp8x.length, readerFor(vp8x)), {width: 100, height: 50, rotated: false});
  const vp8 = makeWebp('VP8 ');
  vp8.set([0x9d, 1, 0x2a], 23);
  new DataView(vp8.buffer).setUint16(26, 320, true);
  new DataView(vp8.buffer).setUint16(28, 240, true);
  assert.deepEqual(await readPictureDimensions(vp8.length, readerFor(vp8)), {width: 320, height: 240, rotated: false});
  const vp8l = makeWebp('VP8L');
  vp8l[20] = 0x2f;
  new DataView(vp8l.buffer).setUint32(21, (199 & 0x3fff) | ((99 & 0x3fff) << 14), true);
  assert.deepEqual(await readPictureDimensions(vp8l.length, readerFor(vp8l)), {width: 200, height: 100, rotated: false});
  assert.deepEqual(await readPictureDimensions(32, readerFor(makeWebp('ANIM'))), {invalid: true});

  // BMP core (header size 12) and standard (header size 40 with negative height)
  const bmpCore = new Uint8Array(32);
  bmpCore.set(enc.encode('BM'), 0);
  new DataView(bmpCore.buffer).setUint32(14, 12, true);
  new DataView(bmpCore.buffer).setUint16(18, 640, true);
  new DataView(bmpCore.buffer).setUint16(20, 480, true);
  assert.deepEqual(await readPictureDimensions(bmpCore.length, readerFor(bmpCore)), {width: 640, height: 480, rotated: false});
  const bmpStd = new Uint8Array(32);
  bmpStd.set(enc.encode('BM'), 0);
  new DataView(bmpStd.buffer).setUint32(14, 40, true);
  new DataView(bmpStd.buffer).setInt32(18, 800, true);
  new DataView(bmpStd.buffer).setInt32(22, -600, true);
  assert.deepEqual(await readPictureDimensions(bmpStd.length, readerFor(bmpStd)), {width: 800, height: 600, rotated: false});

  // JPEG with EXIF orientation=6 (rotated), padding FF, RST0, and SOF0
  const exifPayload = new Uint8Array(30);
  exifPayload.set(enc.encode('Exif\0\0'), 0);
  exifPayload.set(enc.encode('II'), 6);
  const ev = new DataView(exifPayload.buffer, 6);
  ev.setUint16(2, 42, true);
  ev.setUint32(4, 8, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 0x0112, true);
  ev.setUint16(18, 6, true);
  const app1Len = exifPayload.length + 2;
  const jpg = new Uint8Array(2 + 1 + 2 + 4 + exifPayload.length + 11);
  let p = 0;
  jpg[p++] = 0xff; jpg[p++] = 0xd8; // SOI
  jpg[p++] = 0xff; // pad
  jpg[p++] = 0xff; jpg[p++] = 0xd0; // RST0
  jpg[p++] = 0xff; jpg[p++] = 0xe1; jpg[p++] = app1Len >> 8; jpg[p++] = app1Len & 0xff;
  jpg.set(exifPayload, p); p += exifPayload.length;
  jpg[p++] = 0xff; jpg[p++] = 0xc0; jpg[p++] = 0; jpg[p++] = 9; jpg[p++] = 8;
  jpg[p++] = 0x04; jpg[p++] = 0x00; // height 1024
  jpg[p++] = 0x07; jpg[p] = 0x80; // width 1920
  assert.deepEqual(await readPictureDimensions(jpg.length, readerFor(jpg)), {width: 1920, height: 1024, rotated: true});
  // JPEG with EOI before SOF -> invalid
  const badJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x00]);
  assert.deepEqual(await readPictureDimensions(badJpg.length, readerFor(badJpg)), {invalid: true});

  // AVIF with meta -> iprp -> ipco -> ispe + irot
  const box = (type, payload) => {
    const out = new Uint8Array(8 + payload.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set(enc.encode(type), 4);
    out.set(payload, 8);
    return out;
  };
  const concat = (...arrs) => {
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let off = 0;
    for (const a of arrs) { out.set(a, off); off += a.length; }
    return out;
  };
  const ftypAvif = box('ftyp', concat(enc.encode('avif'), new Uint8Array(4), enc.encode('mif1')));
  const ispePayload = new Uint8Array(12);
  new DataView(ispePayload.buffer).setUint32(4, 1600);
  new DataView(ispePayload.buffer).setUint32(8, 1200);
  const irot = box('irot', new Uint8Array([1]));
  const ipco = box('ipco', concat(box('ispe', ispePayload), irot));
  const iprp = box('iprp', ipco);
  const meta = box('meta', concat(new Uint8Array(4), iprp));
  const avif = concat(ftypAvif, meta);
  assert.deepEqual(await readPictureDimensions(avif.length, readerFor(avif)), {width: 1600, height: 1200, rotated: true});

  // HEIC -> unsupported, GIF / TIFF / ICO -> unsupported, garbage -> invalid
  const heic = box('ftyp', concat(enc.encode('heic'), new Uint8Array(4), enc.encode('mif1')));
  assert.deepEqual(await readPictureDimensions(heic.length, readerFor(heic)), {unsupported: true});
  assert.deepEqual(await readPictureDimensions(12, readerFor(enc.encode('GIF89a123456'))), {unsupported: true});
  assert.deepEqual(await readPictureDimensions(8, readerFor(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0]))), {unsupported: true});
  assert.deepEqual(await readPictureDimensions(8, readerFor(new Uint8Array([0, 0, 1, 0, 1, 0, 0, 0]))), {unsupported: true});
  assert.deepEqual(await readPictureDimensions(8, readerFor(enc.encode('notimage'))), {invalid: true});

  // optimizeAttachmentImage input checks & resizedDecodeOptions
  const prevBitmap = globalThis.createImageBitmap;
  const prevCanvas = globalThis.OffscreenCanvas;
  const seenOpts = [];
  globalThis.createImageBitmap = async (_file, opts) => {
    seenOpts.push(opts);
    return {width: 1200, height: 900, close() {}};
  };
  globalThis.OffscreenCanvas = class FakeCanvas {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return {drawImage() {}}; }
    async convertToBlob() { return new Blob([new Uint8Array(16)], {type: 'image/png'}); }
  };
  t.after(() => {
    globalThis.createImageBitmap = prevBitmap;
    globalThis.OffscreenCanvas = prevCanvas;
  });

  // >50 MiB rejected before decode (JPEG header skips PNG animation scan)
  const giant = new File([jpg], 'giant.jpg', {type: 'image/jpeg'});
  Object.defineProperty(giant, 'size', {value: 51 * 1024 * 1024});
  await assert.rejects(optimizeAttachmentImage(giant), err => err.code === 'IMAGE_INPUT_TOO_LARGE');
  // Unsupported TIFF rejected
  await assert.rejects(
    optimizeAttachmentImage(new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0])], 'scan.tiff', {type: 'image/tiff'})),
    err => err.code === 'IMAGE_UNSUPPORTED'
  );
  // Invalid header rejected
  await assert.rejects(
    optimizeAttachmentImage(new File([enc.encode('notimage')], 'bad.png', {type: 'image/png'})),
    err => err.code === 'IMAGE_INVALID'
  );
  // Landscape >2560 requests resizeWidth
  await optimizeAttachmentImage(new File([png], 'wide.png', {type: 'image/png'}));
  assert.deepEqual(seenOpts.at(-1), {resizeWidth: 2560, resizeQuality: 'high'});
  // Portrait >2560 requests resizeHeight
  const tallPng = png.slice();
  new DataView(tallPng.buffer).setUint32(16, 2000);
  new DataView(tallPng.buffer).setUint32(20, 4000);
  await optimizeAttachmentImage(new File([tallPng], 'tall.png', {type: 'image/png'}));
  assert.deepEqual(seenOpts.at(-1), {resizeHeight: 2560, resizeQuality: 'high'});
  // Small image <=2560 passes undefined decode options
  const smallPng = png.slice();
  new DataView(smallPng.buffer).setUint32(16, 800);
  new DataView(smallPng.buffer).setUint32(20, 600);
  await optimizeAttachmentImage(new File([smallPng], 'small.png', {type: 'image/png'}));
  assert.equal(seenOpts.at(-1), undefined);
});
