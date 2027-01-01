import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {activityRow} from '../../web/background-activity.js';
import {createLibraryWorkspace, libraryNamespace} from '../../web/classes-data/library-workspace.js';
import {createIndexedClassStorage, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {validateLibraryEntry, exportBranchToLibrary} from '../../shared/classes-data/library-model.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {libraryStudioDisabledReason, loadLibraryAuthoringTarget} from '../../web/classes-data/library-authoring-source.js';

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
  focus() {}
  querySelector(sel) {
    if (!this.fields.has(sel)) {
      const child = new FakeElement(sel);
      child.ownerDocument = this.ownerDocument;
      this.fields.set(sel, child);
    }
    return this.fields.get(sel);
  }
}

test('background-activity-ui covers libraryWritesAvailable, online resume, and retry library-copy', async t => {
  const prevFetch = globalThis.fetch;
  const prevIndexedDB = globalThis.indexedDB;
  const prevWindow = globalThis.window;
  const prevBroadcast = globalThis.BroadcastChannel;
  const prevWorker = globalThis.Worker;
  globalThis.Worker = class {
    async postMessage({bytes}) {
      const {gunzipSync} = await import('node:zlib');
      this.onmessage?.({data: {result: JSON.parse(gunzipSync(Buffer.from(bytes)).toString('utf8'))}});
    }
    terminate() {}
  };
  t.after(() => {
    if (prevWorker === undefined) delete globalThis.Worker; else globalThis.Worker = prevWorker;
  });

  const fakeDb = new FakeIndexedDB();
  const baseOpen = fakeDb.open.bind(fakeDb);
  fakeDb.open = (name, version) => {
    const req = baseOpen(name, version);
    Object.defineProperty(req, 'onupgradeneeded', {
      configurable: true,
      get() { return this._ou; },
      set(fn) {
        this._ou = ev => fn?.(ev || {oldVersion: 0, newVersion: version || 1, target: req});
      }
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
              store.put = (item, key) => origPut(key !== undefined && item?.key === undefined ? {...item, key} : item);
              store.openCursor = () => {
                const creq = {};
                const allReq = store.getAll();
                allReq.onsuccess = () => {
                  const rows = allReq.result || [];
                  let i = 0;
                  const step = () => {
                    if (i >= rows.length) { creq.result = null; creq.onsuccess?.(); return; }
                    const row = rows[i++];
                    creq.result = {key: row.id, value: row, continue() { queueMicrotask(step); }};
                    creq.onsuccess?.();
                  };
                  queueMicrotask(step);
                };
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
                      creq.result = {value: row, delete() { store.delete([row.accountId, row.id]); }, continue() { queueMicrotask(step); }};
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
  globalThis.indexedDB = fakeDb;
  const windowEvents = new EventTarget();
  globalThis.window = {
    addEventListener: (...a) => windowEvents.addEventListener(...a),
    removeEventListener: (...a) => windowEvents.removeEventListener(...a),
    dispatchEvent: e => windowEvents.dispatchEvent(e)
  };
  const channels = new Map();
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.target = new EventTarget();
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    addEventListener(...a) { this.target.addEventListener(...a); }
    postMessage(data) {
      for (const peer of channels.get(this.name) || []) {
        if (peer !== this) peer.target.dispatchEvent(Object.assign(new Event('message'), {data}));
      }
    }
    close() { channels.get(this.name)?.delete(this); }
  }
  globalThis.BroadcastChannel = FakeBroadcastChannel;

  let writesAvailable = true;
  let authOk = true;
  let statusOk = true;
  globalThis.fetch = async url => {
    if (String(url).includes('/api/lifecycle/capabilities')) {
      return {
        ok: statusOk,
        json: async () => ({lifecycle_mode: 'preview', writes_available: writesAvailable, schema_version: 1, maintenance_reason: null})
      };
    }
    if (String(url).includes('/api/auth/status')) {
      return {ok: authOk, json: async () => ({user: {id: 'teacher-1'}})};
    }
    return {ok: false, status: 503, json: async () => ({error: {message: 'Offline'}})};
  };

  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevBroadcast === undefined) delete globalThis.BroadcastChannel; else globalThis.BroadcastChannel = prevBroadcast;
  });

  // activityRow line 30: library-copy retry metadata preserved.
  const row = activityRow('teacher-1', {
    id: 'library-copy:lesson:l-1',
    status: 'waiting',
    title: 'Copy',
    message: 'Pending',
    retry: 'library-copy',
    jobId: 'l-1',
    libraryType: 'lesson'
  });
  assert.equal(row.retry, 'library-copy');
  assert.equal(row.jobId, 'l-1');
  assert.equal(row.libraryType, 'lesson');

  const {mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
  const {libraryWritesAvailable, reportActivity} = await import('../../web/background-activity.js');
  statusOk = false;
  assert.equal(await libraryWritesAvailable(), false);
  statusOk = true;
  writesAvailable = true;
  assert.equal(await libraryWritesAvailable(), true);
  writesAvailable = false;
  assert.equal(await libraryWritesAvailable(), false);
  writesAvailable = true;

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
  await reportActivity('teacher-1', {
    id: 'library-copy:lesson:l-1',
    status: 'waiting',
    title: 'Add to lesson Library: Sample',
    message: 'Copy saved locally.',
    retry: 'library-copy',
    jobId: 'l-1',
    libraryType: 'lesson'
  });

  const dispose = mountBackgroundActivity(host, {accountId: 'teacher-1'});
  const list = host.querySelector('[data-activity-list]');
  for (let i = 0; i < 100 && !list.children[0]?.children.some(c => c.textContent === 'Retry'); i++) await new Promise(r => setTimeout(r, 10));
  windowEvents.dispatchEvent(new Event('online'));
  await new Promise(r => setTimeout(r, 20));
  const retryBtn = list.children[0]?.children.find(c => c.textContent === 'Retry');
  assert.ok(retryBtn, 'Expected Retry button for library-copy activity');
  // Seed a pending library-copy record in the library-lesson workspace store so
  // resumeLibraryCopies exercises its authorize() callback (lines 18-24).
  let authCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes('/api/auth/status')) { authCalls++; return {ok: true, json: async () => ({user: {id: 'teacher-1'}})}; }
    if (String(url).includes('/api/lifecycle/capabilities')) {
      return {ok: true, json: async () => ({lifecycle_mode: 'preview', writes_available: true, schema_version: 1, maintenance_reason: null})};
    }
    return origFetch(url);
  };
  const copyNs = libraryNamespace({origin: 'http://localhost', accountId: 'teacher-1', type: 'lesson'});
  const seededStorage = createIndexedClassStorage(copyNs, fakeDb, {recordStore: 'libraryEntries'});
  await seededStorage.updateClass('l-1', () => ({
    id: 'l-1',
    type: 'lesson',
    revision: 0,
    status: 'pending',
    attempted: true,
    accepted_bytes: null,
    bytes: new Uint8Array(gzipSync(Buffer.from(JSON.stringify({
      id: 'l-1', library_type: 'lesson', title: 'Sample', revision: 0, tags: [], favorite: false, comments: []
    })))),
    outbox: {id: 'l-1', type: 'lesson', revision: 0, save_id: 's-1', deleted: false, addCopy: true, title: 'Sample'}
  }));
  await retryBtn.onclick();
  for (let i = 0; i < 40 && !authCalls; i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(authCalls >= 1, 'Expected resumeLibraryCopies to call /api/auth/status (seeded=' + Boolean(await seededStorage.readClass('l-1')) + ')');
  dispose();
  assert.equal(host.hidden, true);
});

test('library-workspace addCopy, watchCopies, resumeCopies, readerSnapshot update, and library-catalog.addCopy', async t => {
  const prevIndexedDB = globalThis.indexedDB;
  const prevBroadcast = globalThis.BroadcastChannel;
  const fakeDb = new FakeIndexedDB();
  globalThis.indexedDB = fakeDb;
  const peers = new Map();
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.target = new EventTarget();
      if (!peers.has(name)) peers.set(name, new Set());
      peers.get(name).add(this);
    }
    addEventListener(...a) { this.target.addEventListener(...a); }
    postMessage(data) {
      for (const peer of peers.get(this.name) || []) {
        if (peer !== this) peer.target.dispatchEvent(Object.assign(new Event('message'), {data}));
      }
    }
    close() { peers.get(this.name)?.delete(this); }
  }
  globalThis.BroadcastChannel = FakeBroadcastChannel;
  t.after(() => {
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
    if (prevBroadcast === undefined) delete globalThis.BroadcastChannel; else globalThis.BroadcastChannel = prevBroadcast;
  });

  const encode = async entry => new TextEncoder().encode(JSON.stringify(entry));
  const decode = async bytes => JSON.parse(new TextDecoder().decode(bytes));
  const ns = libraryNamespace({origin: 'https://app.test', accountId: 'teacher-copy', type: 'lesson'});
  const storage = createMemoryClassStorage();

  let isOnline = true;
  let commitResult = null;
  let commitError = null;
  let allowAddCopy = false;
  let authAllowed = true;
  const transport = {
    manifest: async () => ({library_revision: 1, entries: []}),
    read: async () => { throw Object.assign(Error('not found'), {status: 404}); },
    commit: async box => {
      if (commitError) throw commitError;
      return commitResult || {entry_id: box.id, save_id: box.save_id, library_type: box.type, revision: box.revision + 1, library_revision: 2};
    }
  };

  const ws = createLibraryWorkspace({
    accountId: 'teacher-copy',
    type: 'lesson',
    namespace: ns,
    storage,
    transport,
    encode,
    decode,
    online: () => isOnline,
    authorize: async () => authAllowed,
    canWrite: () => false,
    canAddCopy: () => allowAddCopy,
    saveId: () => 'save-copy-1'
  });
  t.after(() => ws.close());

  // Reader initializes snapshot from manifest (library_revision=1).
  await ws.refresh();
  const seenCopies = [];
  const unwatch = ws.watchCopies(id => seenCopies.push(id));

  const validLesson = {id: 'lesson-copy-1', library_type: 'lesson', title: 'Copied Lesson', tags: [], favorite: false, revision: 0};
  await assert.rejects(() => ws.addCopy(validLesson), /read-only/);
  allowAddCopy = true;
  await assert.rejects(() => ws.addCopy({...validLesson, revision: 1}), /Invalid Library copy/);

  // Account check failure during addCopy.
  authAllowed = false;
  await assert.rejects(() => ws.addCopy(validLesson), /same account/);
  authAllowed = true;

  // Offline addCopy queues locally and can be resumed once online.
  isOnline = false;
  const queued = await ws.addCopy(validLesson);
  assert.equal(queued.status, 'pending');
  assert.equal(seenCopies.includes('lesson-copy-1'), true);

  // Duplicate addCopy throws LOCAL_CHANGED.
  await assert.rejects(() => ws.addCopy(validLesson), /already exists/);

  // Go online and resumeCopies -> saves and propagates to reader snapshot!
  isOnline = true;
  await ws.resumeCopies('lesson-copy-1');
  const listed = await ws.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'lesson-copy-1');
  unwatch();

  // Conflict / rejected error path updates record status and reports activity.
  const lesson2 = {id: 'lesson-copy-2', library_type: 'lesson', title: 'Conflict Copy', tags: [], favorite: false, revision: 0};
  commitError = Object.assign(Error('Conflict'), {status: 409});
  const conflictRes = await ws.addCopy(lesson2);
  assert.equal(conflictRes.status, 'conflict');
  commitError = null;

  // Also cover library-catalog.addCopy lines 63-65.
  globalThis.catCopyFixture = {
    added: [],
    workspace: () => ({
      addCopy: async entry => { globalThis.catCopyFixture.added.push(entry); return {status: 'saved'}; },
      close() {}
    })
  };
  t.after(() => delete globalThis.catCopyFixture);
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/library-catalog.js') && url.endsWith('/library-workspace.js')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(
            'export const createLibraryWorkspace=globalThis.catCopyFixture.workspace; export const libraryLockPrefix=t=>"l:"+t;'
          )
        };
      }
      return next(url, ctx);
    }
  });
  t.after(() => hooks.deregister());
  const {createLibraryCatalog} = await import('../../web/classes-data/library-catalog.js?cat-copy=1');
  let canExport = false;
  const cat = createLibraryCatalog({accountId: 't', canExport: () => canExport});
  assert.throws(() => cat.addCopy({id: 'l-9', title: 'Title'}, 'lesson'), /read-only/);
  canExport = true;
  assert.deepEqual(await cat.addCopy({id: 'l-9', title: 'Title'}, 'lesson'), {status: 'saved'});
  assert.equal(globalThis.catCopyFixture.added[0].library_type, 'lesson');
  cat.close();
});

test('recovers regressed obligations in library-model, contracts, workspace-store, classes-adapter, and library-authoring-source', async () => {
  // canonicalJson string/boolean/null branches (contracts.js:76)
  assert.equal(canonicalJson({a: null, b: true, c: 'hi', d: 2}), '{"a":null,"b":true,"c":"hi","d":2}');

  // validateLibraryEntry & exportBranchToLibrary for class, unit, and lesson (library-model.js:129,170,171,183,189,316)
  const cls = exportBranchToLibrary({title: 'Class 1', units: [{id: 'u1', slot_id: 's1', title: 'Unit 1', items: [{id: 'l1', slot_id: 'is1', type: 'lesson', title: 'L1', asset_id: null}]}]}, 'class');
  assert.equal(cls.library_type, 'class');
  assert.equal(validateLibraryEntry(cls).units.length, 1);
  const unit = exportBranchToLibrary({title: 'Unit 1', items: [{id: 'l1', slot_id: 'is1', type: 'lesson', title: 'L1', asset_id: 'a1'}]}, 'unit');
  assert.equal(unit.library_type, 'unit');
  assert.equal(validateLibraryEntry(unit).items.length, 1);
  const lessonWithAsset = exportBranchToLibrary({
    title: 'Lesson 1',
    comments: [{
      id: 'inst-1',
      owner: {scope: 'class', classId: 'c1', itemId: 'l1'},
      authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status: 'published',
      content: {richText: [], videos: [{instanceId: 'vi-1', assetId: 'asset-1'}]},
      parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1000, updatedAt: 1000
    }]
  }, 'lesson');
  assert.equal(lessonWithAsset.library_type, 'lesson');
  assert.equal(validateLibraryEntry(lessonWithAsset).comments[0].content.videos[0].assetId, 'asset-1');
  const lessonNullAsset = exportBranchToLibrary({title: 'Lesson Null', comments: []}, 'lesson');
  assert.deepEqual(validateLibraryEntry(lessonNullAsset).comments, []);

  // library-authoring-source.js lines 5, 44
  assert.match(libraryStudioDisabledReason({readOnly: true}), /read-only/);
  assert.match(libraryStudioDisabledReason({blocked: true}), /pending/);
  await assert.rejects(() => loadLibraryAuthoringTarget({accountId: 'a', workspace: {isReadOnly: () => false}, entryId: '', canEdit: () => true}), /no longer exists/);

  // workspace-store.js line 192 & classes-adapter.js lines 661-662 (unprotected lesson patch vs protected assignment patch)
  const {createClassStore} = await import('../../web/classes-data/workspace-store.js');
  const ns = teacherClassNamespace({origin: 'https://app.test', accountId: 't1'});
  const store = createClassStore(ns, {storage: createMemoryClassStorage()});
  await store.hydrate();
  const course = {
    id: 'c1',
    title: 'ASL 1',
    units: [{
      id: 'u1',
      title: 'Unit 1',
      items: [
        {id: 'l1', type: 'lesson', title: 'Lesson 1', comments: []},
        {id: 'a1', type: 'assignment', title: 'Assign 1', comments: []}
      ]
    }]
  };
  await store.installCleanClass('c1', course, {revision: 1});
  const adapter = createClassesAdapter({
    namespace: ns,
    accountId: 't1',
    store,
    transport: {
      load: async () => ({dashboard: {classes_teaching: [course]}, revisions: {c1: 1}}),
      readClass: async () => ({course, revision: 1, active: 1, student_revision: 0}),
      saveClass: async (id, body) => ({class_id: id, revision: 2, save_id: body.save_id})
    },
    online: () => false,
    gate: {
      acquire: async () => true,
      snapshot: () => ({active: true, state: 'active'}),
      release() {}
    }
  });
  await adapter.load();
  const lessonPatch = await adapter.patchInstructionalContent(
    {classId: 'c1', unitId: 'u1', itemId: 'l1', kind: 'lesson'},
    {comments: [{
      id: 'cm1', owner: {scope: 'class', classId: 'c1', itemId: 'l1'},
      authorId: 't1', authorRole: 'teacher', purpose: 'instruction', status: 'published',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Note'}]}], videos: []},
      parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
    }]}
  );
  assert.equal(lessonPatch.unchanged, false);
  await assert.rejects(
    () => adapter.patchInstructionalContent(
      {classId: 'c1', unitId: 'u1', itemId: 'a1', kind: 'assignment'},
      {comments: [{
        id: 'cm2', owner: {scope: 'class', classId: 'c1', itemId: 'a1'},
        authorId: 't1', authorRole: 'teacher', purpose: 'instruction', status: 'published',
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Task'}]}], videos: []},
        parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
      }]}
    ),
    /Go online to verify student participation/
  );
  adapter.close();
  await settle();
});

test('mountClassLibrary covers watchCopies incremental reconciliation, pending badges, card actions, and unwatch', async t => {
  const {mountClassLibrary} = await import('../../web/class-library-ui.js');
  const prevDoc = globalThis.document;
  const prevPrompt = globalThis.prompt;
  const prevConfirm = globalThis.confirm;
  class El {
    constructor(tag) { this.tag = tag; this.children = []; this.fields = new Map(); this.attrs = new Map(); this.dataset = {}; this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.open = false; this.classList = {add(){}, remove(){}, toggle(){}, contains: () => false}; }
    get childElementCount() { return this.children.length; }
    append(...nodes) { for (const n of nodes) { if (n && typeof n === 'object') { n._parent = this; this.children.push(n); } } }
    prepend(...nodes) { for (let i = nodes.length - 1; i >= 0; i--) { const n = nodes[i]; if (n && typeof n === 'object') { n._parent = this; this.children.unshift(n); } } }
    after(node) { this.append(node); }
    remove() { if (this._parent) this._parent.children = this._parent.children.filter(c => c !== this); }
    insertBefore(node, ref) {
      node._parent = this;
      const i = this.children.indexOf(node);
      if (i >= 0) this.children.splice(i, 1);
      const at = ref ? this.children.indexOf(ref) : -1;
      if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    replaceChildren(...nodes) { this.children = nodes.map(n => { n._parent = this; return n; }); }
    querySelector(sel) {
      if (this.fields.has(sel)) return this.fields.get(sel);
      const attrMatch = /^\[([a-z0-9-]+)\]$/.exec(sel);
      if (attrMatch) {
        const attrName = attrMatch[1];
        const dataKey = attrName.startsWith('data-') ? attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()) : null;
        const find = node => {
          for (const c of node.children || []) {
            if (c.attrs?.has(attrName) || (dataKey && Object.hasOwn(c.dataset || {}, dataKey))) return c;
            const nested = find(c);
            if (nested) return nested;
          }
          return null;
        };
        const found = find(this);
        if (found) return found;
      }
      const c = new El(sel); c._parent = this; this.fields.set(sel, c);
      return c;
    }
    querySelectorAll(sel) {
      if (sel === ':scope > [data-library-entry-id]') return this.children.filter(c => c.dataset?.libraryEntryId);
      const tags = sel.split(',');
      return this.children.flatMap(c => [...(tags.includes(c.tag) ? [c] : []), ...c.querySelectorAll(sel)]);
    }
  }
  globalThis.document = {
    createElement: tag => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => new El(id)}}})
  };
  let promptReply = 'Renamed Unit';
  globalThis.prompt = () => promptReply;
  globalThis.confirm = () => true;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  let rows = [];
  let recs = [];
  let onCopy = null;
  let unwatched = 0;
  const saved = [];
  const removed = [];
  const workspace = {
    isReadOnly: () => false,
    list: async () => rows,
    records: async () => recs,
    refresh: async () => {},
    save: async entry => { saved.push(entry); },
    remove: async entry => { removed.push(entry); },
    watchCopies: fn => { onCopy = fn; return () => { unwatched++; }; }
  };

  // Start empty -> background copy arrives removing non-entry placeholder and inserting card with Sync pending.
  const host = new El('main');
  mountClassLibrary(host, {workspace, type: 'unit', catalog: {addCopy: async () => ({status: 'saved'})}, deletionImpact: async () => ({class_count: 1, assignment_occurrence_count: 2})});
  await settle();
  const page = host.children.at(-1);
  const entriesEl = page.querySelector('[data-entries]');
  assert.equal(entriesEl.children.length, 1);

  const e1 = {id: 'u-1', library_type: 'unit', title: 'Alpha', revision: 0, tags: [], items: []};
  rows = [e1];
  recs = [{id: 'u-1', status: 'pending', attempted: false, outbox: {addCopy: true}}];
  onCopy('u-1');
  await settle(); await settle();
  assert.equal(entriesEl.children.length, 1);
  const firstCard = entriesEl.children[0];
  assert.equal(firstCard.dataset.libraryEntryId, 'u-1');
  assert.match(firstCard.querySelector('[data-title]').textContent, /Sync pending/);

  // Second background copy preserves firstCard DOM node and shows Needs attention badge.
  const e2 = {id: 'u-2', library_type: 'unit', title: 'Beta', revision: 0, tags: [], items: []};
  rows = [e1, e2];
  recs = [
    {id: 'u-1', status: 'pending', attempted: false, outbox: {addCopy: true}},
    {id: 'u-2', status: 'conflict', attempted: false, error: 'Conflict', outbox: {addCopy: true}}
  ];
  onCopy('u-2');
  await settle(); await settle();
  assert.equal(entriesEl.children[0], firstCard);
  assert.match(entriesEl.children[1].querySelector('[data-title]').textContent, /Needs attention/);

  // Removing e2 via copyId reconcile removes its old card cleanly.
  rows = [e1];
  recs = [{id: 'u-1', status: 'pending', attempted: false, outbox: {addCopy: true}}];
  onCopy('u-2');
  await settle(); await settle();
  assert.equal(entriesEl.children.length, 1);

  // Exercise expand/collapse toggle, rename, and delete callbacks.
  const toggleBtn = firstCard.querySelector('[data-entry-toggle]');
  if (toggleBtn) {
    toggleBtn.onclick();
    toggleBtn.onclick();
  } else {
    const details = firstCard.querySelector('details');
    details.open = true; details.ontoggle();
    details.open = false; details.ontoggle();
  }
  promptReply = '  ';
  firstCard.querySelector('[data-rename]').onclick();
  await settle();
  assert.match(page.querySelector('[data-status]').textContent, /required/);
  promptReply = 'Alpha Renamed';
  firstCard.querySelector('[data-rename]').onclick();
  await settle();
  assert.equal(saved[0].title, 'Alpha Renamed');
  firstCard.querySelector('[data-delete]').onclick();
  await settle();
  assert.equal(removed[0].id, 'u-1');

  // Close calls unwatchCopies.
  page.querySelector('[data-close]').onclick();
  assert.equal(unwatched, 1);

  // Picker mode copy & link also call unwatchCopies.
  let chosen = [];
  const pHost = new El('main');
  rows = [{id: 'u-p', library_type: 'unit', title: 'Pick', revision: 1, tags: [], items: []}];
  recs = [];
  mountClassLibrary(pHost, {workspace, type: 'unit', catalog: {}, onChoose: async (entry, mode) => { chosen.push([entry.id, mode]); return true; }});
  await settle();
  const pCard = pHost.children.at(-1).querySelector('[data-entries]').children[0];
  pCard.querySelector('[data-copy]').onclick();
  await settle();
  assert.equal(unwatched, 2);
  pCard.querySelector('[data-link]').onclick();
  await settle();
  assert.deepEqual(chosen, [['u-p', 'copy']]);
});

test('preview.js reportLibraryCopy pending/error statuses and embedded authoring addToLibrary action', async t => {
  const nodes = [], fields = new Map();
  let copyResult = {status: 'pending'};
  let mountedActions = null;
  function element() {
    const node = {
      dataset: {}, value: '', textContent: '', hidden: false, classList: {add() {}, toggle() {}},
      append() {}, prepend() {}, before() {}, replaceWith() {}, remove() {}, setAttribute() {},
      querySelector: () => element(), querySelectorAll: () => [], get firstElementChild() { return element(); }
    };
    nodes.push(node);
    return node;
  }
  const lesson = {id: 'l-p', title: 'Lesson P', kind: 'lesson', type: 'lesson'};
  const unit = {id: 'u-p', title: 'Unit P', items: [lesson], content_items: [lesson]};
  const course = {id: 'c-p', title: 'Class P', units: [unit]};
  const state = {editable: true, dashboard: {classes_teaching: [course]}, classStates: {'c-p': {revision: 1, status: 'clean'}}};
  const prevDoc = globalThis.document, prevLoc = globalThis.location, prevWin = globalThis.window, prevPrompt = globalThis.prompt, prevFix = globalThis.fixture;
  Object.assign(globalThis, {
    document: {
      getElementById(id) {
        if (id === 'account-menu-host') return null;
        if (!fields.has(id)) fields.set(id, element());
        return fields.get(id);
      },
      createElement: element,
      querySelector: sel => sel === '[data-authoring]' ? element() : null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    location: {search: '', origin: 'https://example.invalid'},
    window: {addEventListener() {}},
    prompt: () => course.title,
    fixture: {
      element, course,
      request: async () => ({account_id: 'teacher', writes_available: true}),
      adapter: ({onChange}) => ({load: () => onChange(state), librarySource: () => course, close() {}}),
      catalog: () => ({async addCopy() { return copyResult; }, close() {}}),
      captureActions: actions => { mountedActions = actions; }
    }
  });
  const doubles = {
    'library-catalog.js': 'export const createLibraryCatalog=fixture.catalog;',
    'classes-adapter.js': 'export const createClassesAdapter=fixture.adapter;',
    'preview-transport.js': 'export const request=fixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js': 'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js': 'export const createClassOrganizer=()=>({load(){},dispose(){},classes:()=>[fixture.course],sortFor:()=>"manual"});',
    'class-browser.js': 'export const browserSortHeader=null,contentKindIcon=fixture.element,decorateMenuIcons=()=>{},renderBrowserRows=(host,rows,render)=>rows.forEach(render),jumpToClassYear=null,decorateTeacherContentRow=()=>{};',
    'cloud-portal-order.js': 'export const searchTeachingClasses=()=>[{course:fixture.course,units:new Map()}],branchExpanded=()=>true,setBranchExpanded=null,findCurrentClassNameMatch=null;',
    'controls.js': 'export const cloneHtmlTemplate=fixture.element,el=(tag,cls,text)=>{const n=fixture.element();if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},button=(t,fn)=>{const b=el("button","",t);b.onclick=fn;return b;};',
    'node-editor.js': 'export const openNodeEditor=null,isLinkedLibraryItem=()=>false;',
    'studio-tab.js': 'export const bindStudioLink=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=async(root,options)=>{fixture.captureActions(options.actions);return {active:()=>true,dispose(){}};};',
    'cloudflare-storage.js': 'export class CloudflareStorage{setUser(){}}',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'offline-shell.js': 'export function registerClassesOffline(){}'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const parent = ctx.parentURL || '';
      const matchedParent = parent.includes('/preview.js') ||
        parent.includes('/instructional-tree.js') ||
        parent.includes('/instructional-actions.js') ||
        parent.includes('/hierarchy-ui.js');
      const src = matchedParent && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    if (prevFix === undefined) delete globalThis.fixture; else globalThis.fixture = prevFix;
  });
  await import('../../web/classes-data/preview.js?cov-copy=1');
  await settle();
  const edit = nodes.find(n => n.textContent === 'Edit in Studio');
  edit.onclick();
  await settle();
  assert.equal(typeof mountedActions?.addToLibrary, 'function');
  copyResult = {status: 'pending'};
  await mountedActions.addToLibrary();
  assert.match(fields.get('notice').textContent, /sync pending/i);
  copyResult = {status: 'error', error: Error('Needs retry')};
  await assert.rejects(() => mountedActions.addToLibrary(), /Needs retry/);
});

test('library-page.js authorize(true) delegates to libraryWritesAvailable', async t => {
  const prevDoc = globalThis.document, prevLoc = globalThis.location, prevWin = globalThis.window, prevNav = globalThis.navigator, prevFix = globalThis.fixture;
  let capturedAuth = null;
  let writesAllowed = true;
  const makeEl = () => ({textContent: '', hidden: false, classList: {toggle() {}}, append() {}, prepend() {}, querySelector: () => makeEl(), addEventListener() {}});
  Object.assign(globalThis, {
    document: {title: '', getElementById: () => makeEl(), querySelector: () => makeEl(), createElement: makeEl},
    location: {search: '?type=unit', origin: 'https://example.invalid', reload() {}, assign() {}, replace() {}},
    window: {addEventListener() {}},
    fixture: {
      captureAuth: fn => { capturedAuth = fn; },
      writes: async () => writesAllowed
    }
  });
  Object.defineProperty(globalThis, 'navigator', {value: {onLine: true}, configurable: true});
  const doubles = {
    'background-activity.js': 'export const libraryWritesAvailable=()=>fixture.writes();',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){} export async function recoverLibraryInstructions(){}',
    'library-workspace.js': 'export const libraryLockPrefix=()=>"lib";',
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:async()=>true,snapshot:()=>({active:true}),release(){}}),mountActiveAppNotice=()=>{};',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js': 'export const mountClassLibrary=()=>({refresh:async()=>{},syncLocal:async()=>{}});',
    'library-classes-controller.js': 'export const mountLibraryClassesView=()=>({refresh:async()=>{},syncLocal:async()=>{},dispose(){}});',
    'library-catalog.js': 'export const createLibraryCatalog=opts=>{fixture.captureAuth(opts.authorize);return {workspace:()=>({}),cachedDeletionImpact:async()=>null,close(){}};};',
    'teaching-library.js': 'export const createTeachingLibrary=()=>({});',
    'cloudflare-storage.js': 'export class CloudflareStorage{setUser(){} request(){}}',
    'submission-settings.js': 'export const getAccountStatus=async()=>({user:{id:"t-1"}});',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'library-route.js': 'export const libraryType=()=>"unit",libraryUrl=t=>"/library?type="+t;',
    'response-library-adapter.js': 'export const createStandaloneResponseRequest=()=>()=>{};',
    'studio-tab.js': 'export const bindStudioLink=()=>{},openStudioTab=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=async()=>null;',
    'studio-authoring-preload.js': 'export const scheduleAuthoringPreload=()=>()=>{};',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=async()=>null,saveLibraryAuthoringPatch=async()=>null;'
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
  await import('../../web/library-page.js?cov-auth=1');
  await settle();
  assert.equal(await capturedAuth(true), true);
  writesAllowed = false;
  assert.equal(await capturedAuth(true), false);
});
