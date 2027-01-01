import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {
  exportLibraryZip,
  previewLibraryZip,
  importLibraryZip,
  stageLibraryVideoLocally
} from '../../web/teaching-library-transfer.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createLibraryMediaResolver} from '../../web/classes-data/library-pending-media.js';
import {exportBranchToLibrary} from '../../shared/classes-data/library-model.js';

function memorySink() {
  const chunks = [];
  return {
    sink: {
      async write(data) {
        chunks.push(data instanceof Blob ? data : new Blob([data]));
      },
      async close() {},
      async abort() { chunks.length = 0; }
    },
    blob() {
      return new Blob(chunks, {type: 'application/zip'});
    }
  };
}

function memoryClassStorage() {
  const classes = new Map();
  let meta = {library_revision: 0};
  return {
    async readAll() {
      return {meta: {...meta}, classes: Object.fromEntries([...classes.entries()].map(([k, v]) => [k, structuredClone(v)]))};
    },
    async readClass(id) {
      return classes.has(id) ? structuredClone(classes.get(id)) : null;
    },
    async updateClass(id, fn) {
      const next = fn(classes.has(id) ? structuredClone(classes.get(id)) : null);
      if (next === null) classes.delete(id);
      else classes.set(id, structuredClone(next));
      return next ? structuredClone(next) : null;
    },
    async updateMeta(fn) {
      meta = fn({...meta});
      return {...meta};
    },
    close() {}
  };
}

const jsonEncode = async entry => new TextEncoder().encode(JSON.stringify(entry));
const jsonDecode = async bytes => JSON.parse(new TextDecoder().decode(bytes));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

function createFakeLocalMediaStorage(ownerId = 'teacher-1') {
  const localMedia = new Map();
  const jobs = new Map();
  const waiters = new Map();
  let seq = 0;

  const store = {
    async getMedia(id, owner) {
      if (String(owner) !== String(ownerId)) return null;
      return localMedia.get(id) || null;
    },
    async listJobs(owner) {
      if (String(owner) !== String(ownerId)) return [];
      return [...jobs.values()];
    }
  };

  const mediaSession = {
    ready: Promise.resolve(),
    store,
    async awaitSynced(jobId) {
      const waiter = waiters.get(jobId);
      if (!waiter) throw new Error('Unknown job: ' + jobId);
      return waiter.promise;
    }
  };

  const storage = {
    user: {id: ownerId},
    records: new Map(),
    mediaSession,
    attachmentUploads: {wake() {}},
    async videoBlob(id) {
      return new Blob(['VIDEO:' + id], {type: 'video/mp4'});
    },
    async attachmentBlob(node) {
      return new Blob(['ATT:' + node.name], {type: 'text/plain'});
    },
    async saveVideo(file) {
      const n = ++seq;
      const mediaId = 'med-' + n;
      const localId = 'local:' + mediaId;
      const jobId = 'job-' + n;
      const w = deferred();
      localMedia.set(mediaId, {id: mediaId, owner: ownerId, kind: 'video-upload', blob: file, assetId: null});
      jobs.set(jobId, {id: jobId, mediaId, owner: ownerId, status: 'queued', assetId: null});
      waiters.set(jobId, w);
      storage.records.set(localId, {id: localId, job_id: jobId, filename: file.name});
      return {id: localId, job_id: jobId, local: true};
    },
    async saveAttachment(file) {
      const n = ++seq;
      const attId = 'attachment:00000000-0000-4000-8000-' + String(n).padStart(12, '0');
      const node = {type: 'attachment', id: attId, name: file.name, size: file.size, created_at: 1700000000000 + n};
      localMedia.set(attId, {id: attId, owner: ownerId, kind: 'attachment-upload', status: 'queued', blob: file, metadata: {attachment: node}});
      return node;
    },
    completeVideoUpload(jobId, serverAssetId) {
      const job = jobs.get(jobId);
      assert.ok(job, 'expected staged video job ' + jobId);
      job.status = 'synced';
      job.assetId = serverAssetId;
      const media = localMedia.get(job.mediaId);
      if (media) media.assetId = serverAssetId;
      waiters.get(jobId).resolve({asset_id: serverAssetId});
    },
    completeAttachmentUpload(attId) {
      const rec = localMedia.get(attId);
      assert.ok(rec, 'expected staged attachment ' + attId);
      rec.status = 'synced';
      globalThis.window?.dispatchEvent?.(new Event('still-media-cache-changed'));
    },
    stagedMediaCount() {
      return localMedia.size;
    },
    stagedJobs() {
      return [...jobs.values()];
    }
  };
  return storage;
}

const canonicalVideo = (owner, id, instanceId, assetId) => ({
  id, owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status: 'published',
  content: {richText: [], videos: [{instanceId, assetId}]},
  parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1700000000000, updatedAt: 1700000000000
});
const canonicalRich = (owner, id, richText) => ({
  id, owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status: 'published',
  content: {richText, videos: []},
  parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1700000000000, updatedAt: 1700000000000
});

const SAMPLE_UNIT = {
  id: 'unit-export-1',
  library_type: 'unit',
  title: 'Unit 1: Fingerspelling',
  tags: ['ASL1'],
  favorite: true,
  revision: 1,
  items: [
    {
      id: 'lesson-1',
      slot_id: 'slot-lesson-1',
      type: 'lesson',
      title: 'Alphabet Demo',
      comments: [
        canonicalVideo({scope: 'library', libraryType: 'unit', entryId: 'unit-export-1', itemId: 'lesson-1'}, 'c-l1-v', 'vi-l1', 'r2-lesson-vid-1'),
        canonicalRich({scope: 'library', libraryType: 'unit', entryId: 'unit-export-1', itemId: 'lesson-1'}, 'c-l1-t', [
          {type: 'p', children: [{type: 'text', text: 'Practice slowly'}]},
          {type: 'attachment', id: 'attachment:00000000-0000-4000-8000-000000000099', name: 'handout.pdf', size: 12, created_at: 1700000000000}
        ])
      ]
    },
    {
      id: 'assign-1',
      slot_id: 'slot-assign-1',
      type: 'assignment',
      title: 'Fingerspell Quiz',
      expected_response_format: 'video',
      comments: [
        canonicalVideo({scope: 'library', libraryType: 'unit', entryId: 'unit-export-1', itemId: 'assign-1'}, 'c-a1-v', 'vi-a1', 'r2-assign-vid-2')
      ]
    }
  ]
};

test('Unit Library export and import processes JSON and stages videos locally immediately, then uploads to server asynchronously', async () => {
  const sourceStorage = createFakeLocalMediaStorage('teacher-source');
  const out = memorySink();

  // 1. Export Unit Library to ZIP
  const exported = await exportLibraryZip([structuredClone(SAMPLE_UNIT)], {
    libraryType: 'unit',
    storage: sourceStorage,
    sink: out.sink
  });
  assert.deepEqual(exported, {entries: 1, videos: 2, attachments: 1});
  const zipFile = new File([out.blob()], 'clipresponse-unit-library.zip', {type: 'application/zip'});

  // 2. Preview ZIP
  const preview = await previewLibraryZip(zipFile, {libraryType: 'unit'});
  assert.equal(preview.libraryType, 'unit');
  assert.equal(preview.entries.length, 1);
  assert.equal(preview.videos, 2);
  assert.equal(preview.attachments, 1);

  // 3. Import into target account with local-first staging while uploads are still pending
  const targetStorage = createFakeLocalMediaStorage('teacher-target');
  const committedOnServer = [];
  const transport = {
    async manifest() { return {library_revision: committedOnServer.length, entries: []}; },
    async read() { throw new Error('unexpected read'); },
    async commit(box) {
      const doc = await jsonDecode(box.bytes);
      committedOnServer.push(doc);
      return {
        entry_id: box.id,
        library_type: box.type,
        revision: box.revision + 1,
        save_id: box.save_id,
        library_revision: committedOnServer.length
      };
    }
  };
  const ws = createLibraryWorkspace({
    accountId: 'teacher-target',
    type: 'unit',
    storage: memoryClassStorage(),
    transport,
    encode: jsonEncode,
    decode: jsonDecode,
    online: () => true,
    resolveMedia: createLibraryMediaResolver({storage: targetStorage})
  });

  const imported = await importLibraryZip(zipFile, {
    libraryType: 'unit',
    storage: targetStorage,
    uploadVideo: videoFile => stageLibraryVideoLocally(targetStorage, videoFile)
  });
  assert.equal(imported.entries.length, 1);
  assert.equal(imported.videos, 2);
  assert.equal(imported.attachments, 1);

  // Videos and attachment are already in local storage BEFORE server uploads finish
  assert.equal(targetStorage.stagedMediaCount(), 3);
  const prepared = exportBranchToLibrary(imported.entries[0], 'unit', {
    tags: imported.entries[0].tags,
    favorite: imported.entries[0].favorite
  });
  const saveResult = await ws.save(prepared, {backgroundCommit: true});
  assert.equal(saveResult.status, 'pending');

  // JSON entry is immediately available in local workspace with local: video IDs
  const localList = await ws.list();
  assert.equal(localList.length, 1);
  assert.equal(localList[0].title, 'Unit 1: Fingerspelling');
  assert.match(localList[0].items[0].comments[0].content.videos[0].assetId, /^local:/);
  assert.match(localList[0].items[1].comments[0].content.videos[0].assetId, /^local:/);
  assert.match(localList[0].items[0].comments[1].content.richText[1].id, /^attachment:00000000-0000-4000-8000-/);

  // Give microtasks a turn: server MUST NOT receive a premature PUT with local: videos or unsynced attachment
  await new Promise(r => setTimeout(r, 30));
  assert.equal(committedOnServer.length, 0, 'must not commit to server while local videos/attachments are still uploading');

  // 4. Complete async video + attachment uploads in the background
  const [job1, job2] = targetStorage.stagedJobs();
  const stagedAttId = localList[0].items[0].comments[1].content.richText[1].id;
  targetStorage.completeVideoUpload(job1.id, 'r2-server-vid-1');
  targetStorage.completeVideoUpload(job2.id, 'r2-server-vid-2');
  targetStorage.completeAttachmentUpload(stagedAttId);

  // Wait for background sync to commit the rewritten entry to the server
  const deadline = Date.now() + 3000;
  while (committedOnServer.length === 0 && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.equal(committedOnServer.length, 1, 'entry should commit to server once async uploads finish');
  assert.equal(committedOnServer[0].items[0].comments[0].content.videos[0].assetId, 'r2-server-vid-1');
  assert.equal(committedOnServer[0].items[1].comments[0].content.videos[0].assetId, 'r2-server-vid-2');
  assert.equal(committedOnServer[0].items[0].comments[1].content.richText[1].id, stagedAttId);

  const syncedRecords = await ws.records();
  assert.equal(syncedRecords[0].status, 'clean');
  assert.equal(syncedRecords[0].revision, 1);
  assert.equal(syncedRecords[0].outbox, null);
  ws.close();
});

test('Offline Unit Library import persists locally and syncs to server after reconnecting', async () => {
  const sourceStorage = createFakeLocalMediaStorage('teacher-source');
  const out = memorySink();
  await exportLibraryZip([structuredClone(SAMPLE_UNIT)], {
    libraryType: 'unit',
    storage: sourceStorage,
    sink: out.sink
  });
  const zipFile = new File([out.blob()], 'unit-offline.zip', {type: 'application/zip'});

  let isOnline = false;
  const targetStorage = createFakeLocalMediaStorage('teacher-offline');
  const committedOnServer = [];
  const transport = {
    async manifest() {
      return {
        library_revision: committedOnServer.length,
        entries: committedOnServer.map(doc => ({entry_id: doc.id, library_type: 'unit', revision: 1}))
      };
    },
    async read() { throw new Error('unexpected read'); },
    async commit(box) {
      const doc = await jsonDecode(box.bytes);
      committedOnServer.push(doc);
      return {
        entry_id: box.id,
        library_type: box.type,
        revision: box.revision + 1,
        save_id: box.save_id,
        library_revision: committedOnServer.length
      };
    }
  };
  const ws = createLibraryWorkspace({
    accountId: 'teacher-offline',
    type: 'unit',
    storage: memoryClassStorage(),
    transport,
    encode: jsonEncode,
    decode: jsonDecode,
    online: () => isOnline,
    resolveMedia: createLibraryMediaResolver({storage: targetStorage})
  });

  const imported = await importLibraryZip(zipFile, {
    libraryType: 'unit',
    storage: targetStorage,
    uploadVideo: videoFile => stageLibraryVideoLocally(targetStorage, videoFile)
  });
  const prepared = exportBranchToLibrary(imported.entries[0], 'unit', {tags: imported.entries[0].tags});
  const saved = await ws.save(prepared, {backgroundCommit: true});
  assert.equal(saved.status, 'pending');
  assert.equal((await ws.list()).length, 1);
  assert.equal(committedOnServer.length, 0);

  // Reconnect and finish media uploads, then refresh
  isOnline = true;
  const [job1, job2] = targetStorage.stagedJobs();
  const stagedAttId = prepared.items[0].comments[1].content.richText[1].id;
  targetStorage.completeVideoUpload(job1.id, 'r2-reconnected-1');
  targetStorage.completeVideoUpload(job2.id, 'r2-reconnected-2');
  targetStorage.completeAttachmentUpload(stagedAttId);

  await ws.refresh();
  assert.equal(committedOnServer.length, 1);
  assert.equal(committedOnServer[0].items[0].comments[0].content.videos[0].assetId, 'r2-reconnected-1');
  assert.equal(committedOnServer[0].items[1].comments[0].content.videos[0].assetId, 'r2-reconnected-2');
  ws.close();
});

test('mountLibraryClassesView does not silently drop Unit Library import when focus refresh is in flight', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevNode = globalThis.Node;

  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this.open = false;
      this.parentElement = null;
      this.classList = {add() {}, remove() {}, toggle() {}, contains: () => false};
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    toggleAttribute(k, f) { if (f === false) this.attributes.delete(k); else this.attributes.set(k, ''); }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'object') { n.parentElement = this; this.children.push(n); }
      }
    }
    before(...nodes) { this.parentElement?.append(...nodes); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const attrMatch = sel.match(/^\[([a-z0-9-]+)\]$/i);
      const out = [];
      const walk = node => {
        for (const c of node.children || []) {
          if (attrMatch && c.attributes?.has(attrMatch[1])) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    contains() { return false; }
    addEventListener() {}
    removeEventListener() {}
    click() { this.onclick?.(); }
  }

  const root = new FakeEl('body');
  const main = new FakeEl('main');
  root.append(main);
  globalThis.Node = FakeEl;
  globalThis.confirm = () => true;
  globalThis.document = {
    body: root,
    createElement: tag => new FakeEl(tag),
    createTextNode: text => ({textContent: text}),
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
  };

  const doubles = {
    'hierarchy-ui.js': `
      export const openNodeEditor = () => {};
      export const createRowMenu = () => ({querySelector: () => ({children: []})});
      export const createAddNodeMenu = () => ({});
      export const createNodeNameControl = () => ({querySelector: () => null, append() {}});
      export const createLinkedSourceBadge = () => ({});
    `,
    'class-library-ui.js': `
      export const editLibraryTree = e => e;
      export const openLibraryPicker = () => {};
      export const resolveEntryForExport = async e => e;
    `,
    'class-organizer-ui.js': `
      export const createClassOrganizer = () => ({
        async load() {},
        sortFor: () => 'name',
        classes: () => [],
        rowRenderContext: () => '',
        favorite: () => ({setAttribute() {}, disabled: false}),
        associations: () => ({}),
        dispose() {}
      });
    `,
    'class-browser.js': `
      export const browserSortHeader = () => ({});
      export const decorateMenuIcons = () => {};
      export const renderBrowserRows = () => {};
      export const decorateTeacherContentRow = () => {};
    `,
    'release-guard.js': 'export const refreshWithReleaseCheck = fn => fn();'
  };

  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/library-classes-controller.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });

  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
    if (prevNode === undefined) delete globalThis.Node; else globalThis.Node = prevNode;
  });

  // Export a real Unit Library ZIP first
  const sourceStorage = createFakeLocalMediaStorage('teacher-source');
  const out = memorySink();
  await exportLibraryZip([structuredClone(SAMPLE_UNIT)], {
    libraryType: 'unit',
    storage: sourceStorage,
    sink: out.sink
  });
  const zipFile = new File([out.blob()], 'unit-race.zip', {type: 'application/zip'});

  const {mountLibraryClassesView} = await import('../../web/classes-data/library-classes-controller.js?race=1');

  const savedEntries = [];
  const refreshGate = deferred();
  let refreshCalls = 0;
  const workspace = {
    isReadOnly: () => false,
    async list() { return structuredClone(savedEntries); },
    async records() { return savedEntries.map(e => ({id: e.id, status: 'pending', attempted: false, outbox: {id: e.id}})); },
    async refresh() {
      refreshCalls++;
      if (refreshCalls === 2) await refreshGate.promise;
    },
    async save(entry, options) {
      savedEntries.push({entry: structuredClone(entry), options});
      return {status: 'pending', record: {id: entry.id}};
    },
    watchCopies: () => () => {},
    watchUpdates: () => () => {}
  };

  const targetStorage = createFakeLocalMediaStorage('teacher-target');
  const ctrl = mountLibraryClassesView({
    main,
    workspace,
    storage: targetStorage,
    type: 'unit',
    routeType: 'composition',
    accountId: 'teacher-target'
  });

  // Wait for initial mount refresh to complete
  const refreshBtn = root.querySelector('[data-refresh]');
  assert.ok(refreshBtn, 'refresh button should exist');
  while (refreshCalls < 1 || refreshBtn.disabled || ctrl.isBusy()) await new Promise(r => setTimeout(r, 10));

  // Simulate window focus triggering refresh() right as the file picker closes
  const focusRefresh = ctrl.refresh();
  assert.equal(ctrl.isBusy(), false, 'focus refresh should keep controller non-blocking');
  assert.equal(refreshBtn.disabled, true, 'focus refresh should be in flight');

  // Fire importInput.onchange WHILE focus refresh is still in flight
  const importInput = root.querySelector('[data-library-import-file]');
  assert.ok(importInput, 'import file input should exist');
  importInput.onchange({target: {files: [zipFile], value: 'unit-race.zip'}});

  // Release the in-flight focus refresh
  refreshGate.resolve();
  await focusRefresh;

  // Wait for queued import to finish
  const deadline = Date.now() + 3000;
  while (savedEntries.length === 0 && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 15));
  }

  assert.equal(savedEntries.length, 1, 'import must NOT be silently dropped when focus refresh was in flight');
  assert.equal(savedEntries[0].entry.title, 'Unit 1: Fingerspelling');
  assert.equal(savedEntries[0].options?.backgroundCommit, true);
  assert.match(savedEntries[0].entry.items[0].comments[0].content.videos[0].assetId, /^local:/);

  // Re-import the identical archive with linked unit/lesson resolved locally -> skips identical without saving again
  const linkedSource = structuredClone(SAMPLE_UNIT.items[0]);
  const linkedUnit = {
    ...structuredClone(SAMPLE_UNIT),
    id: 'unit-linked-local',
    items: [
      {id: 'link-slot', slot_id: 'sl-link', type: 'lesson', title: linkedSource.title, reuse_mode: 'link', library_id: 'src-lesson-1'},
      structuredClone(SAMPLE_UNIT.items[1])
    ]
  };
  let updateCb = null;
  const main2 = new FakeEl('main');
  root.append(main2);
  const ctrl2 = mountLibraryClassesView({
    main: main2,
    workspace: {
      isReadOnly: () => false,
      async list() { return [structuredClone(linkedUnit)]; },
      async records() { return []; },
      async refresh() {},
      async save() { throw new Error('identical entry must be skipped'); },
      watchCopies: () => () => {},
      watchUpdates: cb => { updateCb = cb; return () => {}; }
    },
    catalog: {
      workspace: () => ({
        async get(id) { return id === 'src-lesson-1' ? linkedSource : null; }
      })
    },
    storage: sourceStorage,
    type: 'unit',
    routeType: 'composition',
    accountId: 'teacher-target'
  });
  while (ctrl2.isBusy()) await new Promise(r => setTimeout(r, 10));
  const input2 = root.querySelectorAll('[data-library-import-file]').at(-1);
  input2.onchange({target: {files: [zipFile], value: 'unit-race.zip'}});
  await new Promise(r => setTimeout(r, 80));
  updateCb?.();
  await new Promise(r => setTimeout(r, 20));

  // Also exercise class-level resolveExistingLocally with a linked unit
  const classOut = memorySink();
  const sampleClass = {
    id: 'class-1',
    library_type: 'class',
    title: 'ASL Class',
    tags: ['ASL1'],
    favorite: false,
    revision: 1,
    units: [{id: 'cu1', slot_id: 'scu1', title: SAMPLE_UNIT.title, items: structuredClone(SAMPLE_UNIT.items)}]
  };
  await exportLibraryZip([sampleClass], {libraryType: 'class', storage: sourceStorage, sink: classOut.sink});
  const classZip = new File([classOut.blob()], 'class-linked.zip', {type: 'application/zip'});
  const linkedClass = {
    ...sampleClass,
    id: 'class-linked-1',
    units: [{id: 'lu1', slot_id: 'slu1', title: SAMPLE_UNIT.title, reuse_mode: 'link', library_id: 'src-unit-1'}]
  };
  const main3 = new FakeEl('main');
  root.append(main3);
  const ctrl3 = mountLibraryClassesView({
    main: main3,
    workspace: {
      isReadOnly: () => false,
      async list() { return [structuredClone(linkedClass)]; },
      async records() { return []; },
      async refresh() {},
      async save() { throw new Error('identical class must be skipped'); },
      watchCopies: () => () => {},
      watchUpdates: () => () => {}
    },
    catalog: {
      workspace: kind => ({
        async get(id) {
          if (kind === 'unit' && id === 'src-unit-1') return linkedUnit;
          if (kind === 'lesson' && id === 'src-lesson-1') return linkedSource;
          return null;
        }
      })
    },
    storage: sourceStorage,
    type: 'class',
    routeType: 'class',
    accountId: 'teacher-target'
  });
  while (ctrl3.isBusy()) await new Promise(r => setTimeout(r, 10));
  const input3 = root.querySelectorAll('[data-library-import-file]').at(-1);
  input3.onchange({target: {files: [classZip], value: 'class-linked.zip'}});
  await new Promise(r => setTimeout(r, 80));
  ctrl3.dispose();
  ctrl2.dispose();
  ctrl.dispose();
});

test('library-pending-media and library-workspace handle missing jobs, failed-job retry, async attachment sync/failure, and watchUpdates', async () => {
  const {createLibraryCatalog} = await import('../../web/classes-data/library-catalog.js');

  // 1. No mediaSession with local video -> not ready
  const noSessionResolver = createLibraryMediaResolver({storage: {user: {id: 't1'}, mediaSession: null}});
  const noSessionEntry = {id: 'l1', library_type: 'lesson', title: 'L', asset_id: 'local:m1', comments: []};
  assert.equal((await noSessionResolver(noSessionEntry, {wait: false})).ready, false);
  assert.equal((await noSessionResolver({id: 'l2', library_type: 'lesson', title: 'L2', asset_id: null, comments: []}, {wait: false})).ready, true);

  // 2. Failed video job gets retried when wait=true; missing job throws 422
  let retriedJobId = null;
  const retryResolver = createLibraryMediaResolver({
    storage: {
      user: {id: 't1'},
      records: new Map(),
      mediaSession: {
        ready: Promise.resolve(),
        store: {
          async getMedia() { return null; },
          async listJobs() { return [{id: 'j-fail', mediaId: 'm-retry', status: 'failed'}]; }
        },
        async retry(id) { retriedJobId = id; },
        async awaitSynced() { return {asset_id: 'r2-retried'}; }
      }
    }
  });
  const retried = await retryResolver({id: 'l3', library_type: 'lesson', title: 'L3', asset_id: 'local:m-retry'}, {wait: true});
  assert.equal(retriedJobId, 'j-fail');
  assert.equal(retried.ready, true);
  assert.equal(retried.entry.asset_id, 'r2-retried');

  await assert.rejects(
    retryResolver({id: 'l4', library_type: 'lesson', title: 'L4', asset_id: 'local:missing-job'}, {wait: true}),
    /upload job is unavailable/i
  );

  // 3. Async attachment sync via waitForAttachmentSync + still-media-cache-changed event
  const prevWin = globalThis.window;
  const listeners = new Set();
  globalThis.window = {
    addEventListener(type, fn) { if (type === 'still-media-cache-changed') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'still-media-cache-changed') listeners.delete(fn); },
    dispatchEvent() { for (const fn of [...listeners]) { listeners.delete(fn); fn(); } }
  };
  try {
    let attState = {id: 'attachment:async-1', kind: 'attachment-upload', status: 'queued', metadata: {}};
    const asyncAttStorage = {
      user: {id: 't1'},
      attachmentUploads: {wake() {}},
      mediaSession: {
        ready: Promise.resolve(),
        store: {
          async getMedia(id) { return id === 'attachment:async-1' ? attState : null; },
          async listJobs() { return []; }
        }
      }
    };
    const asyncAttResolver = createLibraryMediaResolver({storage: asyncAttStorage});
    const attEntry = {id: 'l-att', library_type: 'lesson', title: 'Att Lesson', description: [{type: 'attachment', id: 'attachment:async-1', name: 'f.txt', size: 4, created_at: 1}]};
    assert.equal((await asyncAttResolver(attEntry, {wait: false})).ready, false);
    const waitPromise = asyncAttResolver(attEntry, {wait: true});
    await new Promise(r => setTimeout(r, 15));
    attState = {...attState, status: 'synced'};
    globalThis.window.dispatchEvent(new Event('still-media-cache-changed'));
    assert.equal((await waitPromise).ready, true);

    // 4. Queued attachment that fails asynchronously during scheduleMediaFlush -> marks workspace record rejected
    let failAttState = {id: 'attachment:bad-1', kind: 'attachment-upload', status: 'queued', metadata: {}};
    const failedAttStorage = {
      user: {id: 't1'},
      attachmentUploads: {wake() {}},
      mediaSession: {
        ready: Promise.resolve(),
        store: {
          async getMedia(id) { return id === 'attachment:00000000-0000-4000-8000-000000000088' ? failAttState : null; },
          async listJobs() { return []; }
        }
      }
    };
    let updateNotified = 0;
    const ws = createLibraryWorkspace({
      accountId: 't1',
      type: 'lesson',
      storage: memoryClassStorage(),
      transport: {
        async manifest() { return {library_revision: 0, entries: []}; },
        async read() { throw new Error('unused'); },
        async commit() { throw new Error('must not commit failed attachment'); }
      },
      encode: jsonEncode,
      decode: jsonDecode,
      online: () => true,
      resolveMedia: createLibraryMediaResolver({storage: failedAttStorage})
    });
    const unwatch = ws.watchUpdates(() => { updateNotified++; });
    const badEntry = exportBranchToLibrary({
      title: 'Bad Attachment Lesson',
      comments: [canonicalRich({scope: 'library', libraryType: 'lesson', entryId: 'bad-1', itemId: 'bad-1'}, 'c-bad', [
        {type: 'attachment', id: 'attachment:00000000-0000-4000-8000-000000000088', name: 'bad.pdf', size: 4, created_at: 1}
      ])]
    }, 'lesson');
    await ws.save(badEntry, {backgroundCommit: true});
    await new Promise(r => setTimeout(r, 25));
    failAttState = {...failAttState, status: 'failed', metadata: {attachmentFailure: {message: 'Attachment rejected by policy'}}};
    globalThis.window.dispatchEvent(new Event('still-media-cache-changed'));
    await new Promise(r => setTimeout(r, 50));
    const recs = await ws.records();
    assert.equal(recs[0].status, 'rejected');
    assert.ok(updateNotified >= 1);
    unwatch();
    ws.close();
  } finally {
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }

  // 5. createLibraryCatalog forwards resolveMedia cleanly
  const cat = createLibraryCatalog({accountId: 't1', canWrite: () => true, resolveMedia: retryResolver});
  assert.equal(typeof cat.workspace('unit').save, 'function');
  cat.close();
});
