import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {mountClassLibrary} from '../../web/class-library-ui.js';
import {loadLibraryAuthoringTarget, libraryStudioDisabledReason} from '../../web/classes-data/library-authoring-source.js';
import {mountAuthoring} from '../../web/studio-authoring.js';

class FakeEl extends EventTarget {
  constructor(tag = 'div') {
    super();
    this.tag = tag;
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.dataset = {};
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.inert = false;
    this.disabled = false;
    this.isConnected = true;
    this.title = '';
    this.content = {firstElementChild: {cloneNode: () => new FakeEl(tag)}};
  }
  get childElementCount() { return this.children.length; }
  append(...nodes) { for (const n of nodes) if (n) { n._parent = this; this.children.push(n); } }
  after(node) { this.append(node); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  toggleAttribute(k, force) {
    const on = force === undefined ? !this.attrs.has(k) : Boolean(force);
    if (on) this.attrs.set(k, ''); else this.attrs.delete(k);
    return on;
  }
  hasAttribute(k) { return this.attrs.has(k); }
  replaceChildren(...nodes) { this.children = nodes.filter(Boolean); }
  focus() {}
  querySelector(sel) {
    if (sel === ':scope > [data-library-entry-id]') return this.children.filter(c => c.dataset?.libraryEntryId);
    if (!this.fields.has(sel)) this.fields.set(sel, new FakeEl(sel));
    return this.fields.get(sel);
  }
  querySelectorAll(sel) {
    if (sel === ':scope > [data-library-entry-id]') return this.children.filter(c => c.dataset?.libraryEntryId);
    const tags = sel.split(',');
    return this.children.flatMap(c => [...(tags.includes(c.tag) ? [c] : []), ...c.querySelectorAll(sel)]);
  }
}

test('loadLibraryAuthoringTarget allows readOnly without edit ownership and still guards editable loads', async () => {
  const entry = {id: 'l-1', library_type: 'lesson', title: 'Lesson 1', comments: []};
  const loaded = await loadLibraryAuthoringTarget({
    accountId: 't-1',
    workspace: {isReadOnly: () => true, get: async () => entry},
    entryId: 'l-1',
    readOnly: true,
    canEdit: () => false
  });
  assert.equal(loaded.node.id, 'l-1');
  assert.match(libraryStudioDisabledReason({readOnly: true}), /read-only/i);
  assert.match(libraryStudioDisabledReason({readOnly: false, blocked: true}), /pending/i);
  await assert.rejects(
    () => loadLibraryAuthoringTarget({
      accountId: 't-1',
      workspace: {isReadOnly: () => true, get: async () => entry},
      entryId: 'l-1',
      readOnly: false,
      canEdit: () => false
    }),
    /read-only/
  );
});

test('mountClassLibrary editButton guard blocks mutation clicks in read-only mode while View in Studio stays enabled', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  globalThis.document = {
    createElement: tag => new FakeEl(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => new FakeEl(id)}}})
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  const entry = {id: 'u-ro', library_type: 'unit', title: 'Unit RO', revision: 1, tags: [], favorite: false, items: [{id: 'l-ro', type: 'lesson', title: 'L', comments: []}]};
  const calls = [];
  const host = new FakeEl('main');
  mountClassLibrary(host, {
    workspace: {isReadOnly: () => true, list: async () => [entry], records: async () => [], refresh: async () => {}},
    type: 'unit',
    catalog: {addCopy: async () => { calls.push('copy'); return {status: 'saved'}; }},
    onOpenStudio: async () => { calls.push('studio'); }
  });
  await settle();
  const page = host.children.at(-1);
  assert.equal(page.querySelector('.teaching-library-toolbar').hasAttribute('data-read-only'), true);
  const buttons = page.querySelector('[data-entries]').children[0].querySelector('[data-outline]').querySelectorAll('button');
  const viewBtn = buttons.find(b => b.textContent === 'View in Studio');
  const favBtn = buttons.find(b => b.textContent.includes('Favorite'));
  assert.equal(viewBtn.disabled, false);
  assert.equal(viewBtn.dataset.studioOpen, 'true');
  assert.equal(favBtn.disabled, true);
  favBtn.onclick();
  await settle();
  assert.deepEqual(calls, []);
  await viewBtn.onclick();
  assert.deepEqual(calls, ['studio']);
});

test('mountClassLibrary covers editable mutate, Detach, and read-only guard inside mutate', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  globalThis.document = {
    createElement: tag => new FakeEl(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => new FakeEl(id)}}})
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });
  let readOnly = false;
  const saved = [];
  const linkedLesson = {id: 'lk-1', slot_id: 's-1', type: 'lesson', title: 'Linked Lesson', library_id: 'src-1', reuse_mode: 'link'};
  const entry = {id: 'u-ed', library_type: 'unit', title: 'Unit ED', revision: 1, tags: [], favorite: false, items: [linkedLesson]};
  const host = new FakeEl('main');
  mountClassLibrary(host, {
    workspace: {
      isReadOnly: () => readOnly,
      list: async () => [entry],
      records: async () => [],
      refresh: async () => {},
      save: async next => { saved.push(next); }
    },
    type: 'unit',
    catalog: {
      entries: async () => [],
      workspace: () => ({get: async () => ({id: 'src-1', library_type: 'lesson', title: 'Source', revision: 1, tags: [], favorite: false, comments: []})})
    }
  });
  await settle();
  const page = host.children.at(-1);
  const buttons = page.querySelector('[data-entries]').children[0].querySelector('[data-outline]').querySelectorAll('button');
  const favBtn = buttons.find(b => b.textContent.includes('Favorite'));
  favBtn.onclick();
  await settle();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].favorite, true);
  const detachBtn = buttons.find(b => b.textContent === 'Detach');
  detachBtn.onclick();
  await settle();
  assert.equal(saved.length, 2);
  readOnly = true;
  favBtn.onclick();
  await settle();
  assert.equal(saved.length, 2);
});

test('mountClassLibrary sets pending disabled reason in finally when entry becomes blocked during Studio launch', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  globalThis.document = {
    createElement: tag => new FakeEl(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => new FakeEl(id)}}})
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });
  let records = [];
  let browser;
  const entry = {id: 'u-b', library_type: 'unit', title: 'Unit B', revision: 1, tags: [], favorite: false, items: [{id: 'l-b', type: 'lesson', title: 'L', comments: []}]};
  const host = new FakeEl('main');
  browser = mountClassLibrary(host, {
    workspace: {isReadOnly: () => false, list: async () => [entry], records: async () => records, refresh: async () => {}},
    type: 'unit',
    catalog: {},
    onOpenStudio: async () => {
      records = [{id: 'u-b', status: 'pending', outbox: {save_id: 's-1'}, attempted: true}];
      await browser.syncLocal();
    }
  });
  await settle();
  const editBtn = host.children.at(-1).querySelector('[data-entries]').children[0].querySelector('[data-outline]').querySelectorAll('button').find(b => b.textContent === 'Edit in Studio');
  await editBtn.onclick();
  assert.equal(editBtn.disabled, true);
  assert.match(editBtn.title, /pending/i);
  assert.match(editBtn.getAttribute('aria-description') || '', /pending/i);
  const hostOk = new FakeEl('main');
  mountClassLibrary(hostOk, {
    workspace: {isReadOnly: () => false, list: async () => [entry], records: async () => [], refresh: async () => {}},
    type: 'unit',
    catalog: {},
    onOpenStudio: async () => {}
  });
  await settle();
  const okBtn = hostOk.children.at(-1).querySelector('[data-entries]').children[0].querySelector('[data-outline]').querySelectorAll('button').find(b => b.textContent === 'Edit in Studio');
  await okBtn.onclick();
  assert.equal(okBtn.disabled, false);
  assert.equal(okBtn.title, '');
});

test('mountAuthoring readOnly mounts without acquiring edit lock, toggles data-read-only, and disposes cleanly', async () => {
  const root = new FakeEl('section');
  root.ownerDocument = {defaultView: {scrollX: 0, scrollY: 0, scrollTo() {}}};
  let lockRequests = 0;
  const session = await mountAuthoring(root, {
    source: {accountId: 't-1', workspace: 'library', documentId: 'l-1', nodeId: 'l-1'},
    item: {id: 'l-1', title: 'Lesson 1', comments: []},
    readOnly: true,
    canEdit: () => false,
    locks: {request: () => { lockRequests++; return Promise.resolve(); }},
    backLabel: '← Back',
    breadcrumb: 'Lesson 1',
    actions: {back() {}}
  });
  assert.ok(session);
  assert.equal(lockRequests, 0);
  assert.equal(session.active(), true);
  assert.equal(root.querySelector('.authoring-header').hasAttribute('data-read-only'), true);
  assert.equal(root.querySelector('[data-authoring-back]').disabled, false);
  assert.equal(session.readOnly, true);
  session.dispose();
  assert.equal(session.active(), false);
  assert.equal(root.hidden, true);
});

test('library-page.js openLibraryAuthoring passes readOnly=true and null editor when workspace is read-only', async t => {
  const prevDoc = globalThis.document, prevLoc = globalThis.location, prevWin = globalThis.window, prevNav = globalThis.navigator, prevFix = globalThis.fixture;
  let capturedMount = null;
  let capturedOpenStudio = null;
  const makeEl = () => ({textContent: '', hidden: false, classList: {toggle() {}}, append() {}, prepend() {}, querySelector: () => makeEl(), addEventListener() {}});
  Object.assign(globalThis, {
    document: {title: '', getElementById: () => makeEl(), querySelector: () => makeEl(), createElement: makeEl},
    location: {search: '?type=unit', origin: 'https://example.invalid', reload() {}, assign() {}, replace() {}},
    window: {addEventListener() {}},
    fixture: {
      captureOpenStudio: fn => { capturedOpenStudio = fn; },
      captureMount: opts => { capturedMount = opts; }
    }
  });
  Object.defineProperty(globalThis, 'navigator', {value: {onLine: true}, configurable: true});
  const doubles = {
    'background-activity.js': 'export const libraryWritesAvailable=async()=>true;',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){} export async function recoverLibraryInstructions(){}',
    'library-workspace.js': 'export const libraryLockPrefix=()=>"lib";',
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:async()=>false,snapshot:()=>({active:false,state:"blocked"}),release(){}}),mountActiveAppNotice=()=>{};',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js': 'export const mountClassLibrary=(host,opts)=>{fixture.captureOpenStudio(opts.onOpenStudio);return {refresh:async()=>{},syncLocal:async()=>{}};};',
    'library-classes-controller.js': 'export const mountLibraryClassesView=opts=>{fixture.captureOpenStudio(opts.onOpenStudio);return {refresh:async()=>{},syncLocal:async()=>{},dispose(){}};};',
    'library-catalog.js': 'export const createLibraryCatalog=()=>({workspace:()=>({isReadOnly:()=>true}),cachedDeletionImpact:async()=>null,close(){}});',
    'teaching-library.js': 'export const createTeachingLibrary=()=>({});',
    'cloudflare-storage.js': 'export class CloudflareStorage{setUser(){} request(){}}',
    'submission-settings.js': 'export const getAccountStatus=async()=>({user:{id:"t-1"}});',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'library-route.js': 'export const libraryType=()=>"unit",libraryUrl=t=>"/library?type="+t;',
    'response-library-adapter.js': 'export const createStandaloneResponseRequest=()=>()=>{};',
    'studio-tab.js': 'export const bindStudioLink=()=>{},openStudioTab=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=async(root,opts)=>{fixture.captureMount(opts);return {active:()=>true,dispose(){}};};',
    'studio-authoring-preload.js': 'export const scheduleAuthoringPreload=()=>()=>{};',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=async({entryId}={})=>{if(entryId==="missing")throw Error("Library entry no longer exists.");return {kind:"lesson",node:{id:"l-1",title:"L"},source:{accountId:"t-1",workspace:"library",documentId:"u-1",nodeId:"l-1"},breadcrumb:"U / L"};},saveLibraryAuthoringPatch=async()=>null;'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/library-page.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevNav === undefined) delete globalThis.navigator; else Object.defineProperty(globalThis, 'navigator', {value: prevNav, configurable: true});
    if (prevFix === undefined) delete globalThis.fixture; else globalThis.fixture = prevFix;
  });
  await import('../../web/library-page.js?cov-ro=1');
  await settle();
  await capturedOpenStudio({entry: {id: 'u-1'}});
  assert.equal(capturedMount.readOnly, true);
  assert.equal(capturedMount.editor, null);
  assert.equal(capturedMount.actions.addToLibrary, null);
  await capturedOpenStudio({entry: {id: 'u-1'}, node: {id: 'l-1'}});
  assert.equal(capturedMount.readOnly, true);
  await assert.rejects(() => capturedOpenStudio({entry: {id: 'missing'}}), /no longer exists/);
});
