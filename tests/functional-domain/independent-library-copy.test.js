import test from 'node:test';
import assert from 'node:assert/strict';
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

  const {libraryWritesAvailable, mountBackgroundActivity} = await import('../../web/background-activity-ui.js');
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
  const {reportActivity} = await import('../../web/background-activity.js');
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
    bytes: new TextEncoder().encode('{}'),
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

  // validateLibraryEntry & exportBranchToLibrary for class and unit (library-model.js:129,170,171,183,189,316)
  const cls = exportBranchToLibrary({title: 'Class 1', units: [{id: 'u1', slot_id: 's1', title: 'Unit 1', items: [{id: 'l1', slot_id: 'is1', type: 'lesson', title: 'L1', asset_id: null}]}]}, 'class');
  assert.equal(cls.library_type, 'class');
  assert.equal(validateLibraryEntry(cls).units.length, 1);
  const unit = exportBranchToLibrary({title: 'Unit 1', items: [{id: 'l1', slot_id: 'is1', type: 'lesson', title: 'L1', asset_id: 'a1'}]}, 'unit');
  assert.equal(unit.library_type, 'unit');
  assert.equal(validateLibraryEntry(unit).items.length, 1);

  // library-authoring-source.js lines 5, 44
  assert.match(libraryStudioDisabledReason({readOnly: true}), /read-only/);
  assert.match(libraryStudioDisabledReason({blocked: true}), /pending/);
  await assert.rejects(() => loadLibraryAuthoringTarget({accountId: 'a', workspace: {isReadOnly: () => false}, entryId: '', readOnly: false, canEdit: () => true}), /no longer exists/);
  const roLoaded = await loadLibraryAuthoringTarget({
    accountId: 'a',
    workspace: {isReadOnly: () => true, get: async () => ({id: 'l1', library_type: 'lesson', title: 'L1', comments: []})},
    entryId: 'l1',
    readOnly: true
  });
  assert.equal(roLoaded.node.id, 'l1');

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
    {comments: [{id: 'cm1', body: 'Note', comment_kind: 'text', timestamp: null, status: 'published', created_at: 1}]}
  );
  assert.equal(lessonPatch.unchanged, false);
  await assert.rejects(
    () => adapter.patchInstructionalContent(
      {classId: 'c1', unitId: 'u1', itemId: 'a1', kind: 'assignment'},
      {comments: [{id: 'cm2', body: 'Task', comment_kind: 'text', timestamp: null, status: 'published', created_at: 1}]}
    ),
    /Go online to verify student participation/
  );
  adapter.close();
  await settle();
});
