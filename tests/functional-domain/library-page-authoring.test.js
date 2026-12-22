import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {mountClassLibrary} from '../../web/class-library-ui.js';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.value = '';
    this.dataset = {};
    this.disabled = false;
    this.isConnected = true;
    this.title = '';
    this.textContent = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  insertBefore(node, ref) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(node);
    else this.children.splice(at, 0, node);
  }
  after(node) { this.append(node); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  removeAttribute(name) { this.attrs.delete(name); }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.attrs.has(name) : Boolean(force);
    if (on) this.attrs.set(name, '');
    else this.attrs.delete(name);
    return on;
  }
  hasAttribute(name) { return this.attrs.has(name); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector(selector) {
    if (!this.fields.has(selector)) this.fields.set(selector, new Element(selector));
    return this.fields.get(selector);
  }
  querySelectorAll(tags) {
    const allowed = tags.split(',');
    return this.children.flatMap(child => [
      ...(allowed.includes(child.tag) ? [child] : []),
      ...child.querySelectorAll(tags)
    ]);
  }
}

test('mountClassLibrary covers Edit in Studio success, error, fallback error, blocked pending save, read-only, and syncLocal lifecycle', async t => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: tag => new Element(tag),
    getElementById: id => ({
      content: {firstElementChild: {cloneNode: () => new Element(id)}}
    })
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });

  const entry = {
    library_type: 'unit',
    id: 'u-1',
    title: 'Unit Alpha',
    revision: 1,
    tags: [],
    favorite: false,
    items: [{id: 'l-1', type: 'lesson', title: 'Lesson One', comments: []}]
  };

  let readOnly = false;
  let records = [];
  let closedCount = 0;
  let launchImpl = async () => {};
  let listCalls = 0;
  const workspace = {
    isReadOnly: () => readOnly,
    list: async () => { listCalls++; return [entry]; },
    records: async () => records,
    refresh: async () => {}
  };

  const host = new Element('main');
  const browser = mountClassLibrary(host, {
    workspace,
    type: 'unit',
    catalog: {save: async () => {}},
    onOpenStudio: payload => launchImpl(payload),
    onClose: () => { closedCount++; }
  });
  await settle();

  const page = host.children.at(-1);
  const getEditBtn = () => page.querySelector('[data-entries]').children[0]
    .querySelector('[data-outline]').querySelectorAll('button')
    .find(node => node.textContent === 'Edit in Studio');

  // 1. Happy path: clicking invokes onOpenStudio, then re-enables and clears reason attributes.
  const launched = [];
  launchImpl = async payload => { launched.push(payload); };
  const btn = getEditBtn();
  btn.setAttribute('aria-description', 'stale');
  btn.title = 'stale';
  await btn.onclick();
  assert.equal(launched.length, 1);
  assert.equal(launched[0].entry.id, 'u-1');
  assert.equal(launched[0].node.id, 'l-1');
  assert.equal(btn.disabled, false);
  assert.equal(btn.title, '');
  assert.equal(btn.getAttribute('aria-description'), null);

  // 2. Error path with message and without message (fallback).
  launchImpl = async () => { throw Error('Lock busy'); };
  await btn.onclick();
  assert.equal(page.querySelector('[data-status]').textContent, 'Lock busy');
  launchImpl = async () => { throw {}; };
  await btn.onclick();
  assert.equal(page.querySelector('[data-status]').textContent, 'Could not open Studio.');

  // 3. Blocked pending save keeps Edit in Studio disabled with pending reason.
  records = [{id: 'u-1', status: 'pending', outbox: {save_id: 's-1'}, attempted: true}];
  await browser.syncLocal();
  const blockedBtn = getEditBtn();
  assert.equal(blockedBtn.disabled, true);
  assert.match(blockedBtn.title, /pending/i);
  assert.match(blockedBtn.getAttribute('aria-description') || '', /pending/i);
  await blockedBtn.onclick();
  assert.equal(launched.length, 1);

  // 4. Read-only mode renders enabled View in Studio without read-only disabled reason and marks toolbar data-read-only.
  records = [];
  readOnly = true;
  await browser.syncLocal();
  assert.equal(page.querySelector('.teaching-library-toolbar').hasAttribute('data-read-only'), true);
  assert.equal(getEditBtn(), undefined);
  const getViewBtn = () => page.querySelector('[data-entries]').children[0]
    .querySelector('[data-outline]').querySelectorAll('button')
    .find(node => node.textContent === 'View in Studio');
  const roBtn = getViewBtn();
  assert.equal(roBtn.disabled, false);
  assert.equal(roBtn.dataset.studioOpen, 'true');
  assert.equal(roBtn.title, '');
  assert.equal(roBtn.getAttribute('aria-description'), null);

  // Flip readOnly during an in-flight editable launch to cover the finally read-only transition.
  readOnly = false;
  await browser.syncLocal();
  const liveBtn = getEditBtn();
  launchImpl = async () => { readOnly = true; };
  await liveBtn.onclick();
  assert.equal(liveBtn.textContent, 'View in Studio');
  assert.equal(liveBtn.disabled, false);
  assert.equal(liveBtn.title, '');
  assert.equal(liveBtn.getAttribute('aria-description'), null);

  // 5. syncLocal no-ops after closing.
  readOnly = false;
  const beforeCloseCalls = listCalls;
  page.querySelector('[data-close]').onclick();
  assert.equal(closedCount, 1);
  await browser.syncLocal();
  assert.equal(listCalls, beforeCloseCalls);
});

test('library-page embedded Authoring wires mountAuthoring, media reuse/disposal, syncLocal, contention, listeners, and ownership loss', async t => {
  const listeners = new Map();
  let reloads = 0;
  let mediaCreated = 0;
  let mediaDisposed = 0;
  let authoringDisposed = 0;
  let authoringMounted = null;
  let nextMountResult = 'ok';
  let refreshCount = 0;
  let syncLocalCount = 0;
  let accountUserId = 'teacher-1';
  let sessionChange = null;
  let sessionActive = true;
  let sessionReleased = 0;
  let catalogClosed = 0;
  let options = null;
  let policy = null;
  const savedPatches = [];
  const authoringRoot = {hidden: true, inert: true};
  const mainRegion = {hidden: false, inert: false};
  const host = {
    querySelector: () => host,
    prepend() {},
    append() {},
    remove() {},
    classList: {toggle() {}}
  };

  Object.assign(globalThis, {
    window: {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      }
    },
    location: {
      search: '?type=lesson',
      reload() { reloads++; },
      assign() {},
      replace() {}
    },
    localStorage: {setItem() {}, getItem: () => 'teacher-1'},
    document: {
      title: '',
      getElementById: () => host,
      createElement: () => host,
      querySelector: sel => (sel === '[data-authoring]' ? authoringRoot : sel === 'main.cloud-main' ? mainRegion : null)
    },
    libPageFixture: {
      session: config => {
        sessionChange = config.onChange;
        return {
          acquire: async () => true,
          release: () => { sessionReleased++; },
          snapshot: () => ({state: sessionActive ? 'active' : 'lost', active: sessionActive})
        };
      },
      catalog: config => {
        policy = config;
        return {
          workspace: () => ({isReadOnly: () => !sessionActive}),
          cachedDeletionImpact: async () => ({}),
          close: () => { catalogClosed++; }
        };
      },
      mount: (_, config) => {
        options = config;
        return {
          refresh: () => { refreshCount++; },
          syncLocal: () => { syncLocalCount++; }
        };
      },
      getAccountStatus: async () => ({user: {id: accountUserId}}),
      loadTarget: async ({entryId, nodeId}) => ({
        entry: {id: entryId, library_type: 'lesson', title: 'L1'},
        kind: 'lesson',
        node: {id: nodeId, title: 'L1', comments: []},
        source: {accountId: 'teacher-1', workspace: 'lesson', documentId: entryId, nodeId},
        breadcrumb: 'L1'
      }),
      savePatch: async payload => {
        savedPatches.push(payload);
        return {item: {id: payload.nodeId, title: 'L1', comments: [{id: 'c-1', body: 'Saved'}]}};
      },
      createMedia: ({accountId}) => {
        mediaCreated++;
        return {
          user: {id: accountId},
          dispose: () => { mediaDisposed++; }
        };
      },
      mountAuthoring: async (root, config) => {
        if (nextMountResult === 'null') return null;
        authoringMounted = {
          root,
          config,
          dispose: () => { authoringDisposed++; }
        };
        return authoringMounted;
      }
    }
  });

  const doubles = {
    'background-activity-ui.js': 'export function mountBackgroundActivity(){} export async function libraryWritesAvailable(){return true;}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){}',
    'library-catalog.js': 'export const createLibraryCatalog=libPageFixture.catalog;',
    'active-app-session.js': 'export const createActiveAppSession=libPageFixture.session,mountActiveAppNotice=null;',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js': 'export const mountClassLibrary=libPageFixture.mount;',
    'teaching-library.js?v=20261127-extra-options': 'export const createTeachingLibrary=null;',
    'cloudflare-storage.js': 'export class CloudflareStorage {setUser(){}}',
    'submission-settings.js': 'export const getAccountStatus=libPageFixture.getAccountStatus;',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'studio-tab.js': 'export const bindStudioLink=null,openStudioTab=null;',
    'studio-authoring.js': 'export const mountAuthoring=libPageFixture.mountAuthoring;',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=libPageFixture.loadTarget,saveLibraryAuthoringPatch=libPageFixture.savePatch;'
  };
  const hooks = registerHooks({resolve(url, context, next) {
    const source = context.parentURL?.includes('/web/library-page.js') && doubles[url.split('/').at(-1)];
    return source ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source)} : next(url, context);
  }});
  t.after(() => hooks.deregister());

  await import('../../web/library-page.js?coverage=authoring');
  await settle();
  assert.ok(options);

  // Contention when mountAuthoring returns null clears controller and rejects.
  nextMountResult = 'null';
  await assert.rejects(
    () => options.onOpenStudio({entry: {id: 'e-1'}}),
    /already open for authoring in another tab/
  );

  // Happy path mounts, patches via saveLibraryAuthoringPatch, syncs local list.
  nextMountResult = 'ok';
  const session = await options.onOpenStudio({entry: {id: 'e-1'}, node: {id: 'e-1'}, returnFocus: host});
  assert.equal(session, authoringMounted);
  assert.equal(authoringMounted.config.backLabel, '← Back to Lesson Library');
  assert.equal(authoringMounted.config.readOnly, false);
  assert.ok(authoringMounted.config.editor.media);
  assert.deepEqual(authoringMounted.config.parentRegions, [mainRegion]);
  assert.equal(authoringMounted.config.editor.getItem().id, 'e-1');

  const updated = await authoringMounted.config.editor.savePatch({comments: [{id: 'c-1', body: 'Saved'}]}, {active: () => true});
  assert.equal(savedPatches.length, 1);
  assert.equal(updated.comments[0].body, 'Saved');
  assert.equal(authoringMounted.config.editor.getItem().comments[0].body, 'Saved');
  assert.equal(syncLocalCount, 1);

  // online/focus refresh is skipped while authoring session is active.
  for (const fn of listeners.get('online') || []) fn();
  for (const fn of listeners.get('focus') || []) fn();
  await settle();
  assert.equal(refreshCount, 0);

  // Back action closes embedded authoring; subsequent online/focus triggers browser.refresh.
  authoringMounted.config.actions.back();
  assert.equal(authoringDisposed, 1);
  for (const fn of listeners.get('online') || []) fn();
  for (const fn of listeners.get('focus') || []) fn();
  await settle();
  assert.equal(refreshCount, 2);

  // Lost ownership callback disposes authoring and reloads.
  await options.onOpenStudio({entry: {id: 'e-1'}});
  sessionChange({state: 'lost'});
  assert.equal(authoringDisposed, 2);
  assert.equal(reloads, 1);

  // storage account switch event disposes authoring and reloads.
  await options.onOpenStudio({entry: {id: 'e-1'}});
  for (const fn of listeners.get('storage') || []) fn({key: 'clipresponse:library-offline-account', newValue: 'other'});
  assert.equal(authoringDisposed, 3);
  assert.equal(reloads, 2);

  // authorize account mismatch disposes authoring and reloads.
  await options.onOpenStudio({entry: {id: 'e-1'}});
  accountUserId = 'other-user';
  assert.equal(await policy.authorize(false), false);
  assert.equal(authoringDisposed, 4);
  assert.equal(reloads, 3);

  // pagehide disposes authoring and releases parent lock.
  await options.onOpenStudio({entry: {id: 'e-1'}});
  for (const fn of listeners.get('pagehide') || []) fn();
  assert.equal(authoringDisposed, 5);
  assert.equal(catalogClosed, 1);
  assert.equal(sessionReleased, 1);
});
