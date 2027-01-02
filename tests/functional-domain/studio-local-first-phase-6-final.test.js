import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {collectLocalMediaRefs, dispatchMediaSyncEvent, MEDIA_SYNC_EVENTS} from '../../web/local-media.js';
import {acceptInstructionVideo} from '../../web/classes-data/instructional-media-sync.js';
import {buildAddInstructionPatch} from '../../web/studio-authoring-mutations.js';
import {createClassStore, createIndexedClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {resolveClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from '../../web/classes-data/library-pending-media.js';
import {createRichTextParagraph, validateComment} from '../../shared/classes-data/studio-records.js';

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

function makeFakeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    }
  };
}

async function waitFor(predicate, label = 'condition', maxTurns = 500) {
  for (let i = 0; i < maxTurns; i++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const jsonEncode = entry => new TextEncoder().encode(JSON.stringify(entry));
const jsonDecode = bytes => JSON.parse(new TextDecoder().decode(bytes));

const jsonPrepareSave = async record => ({
  class_id: record.class_id,
  base_revision: record.revision,
  save_id: crypto.randomUUID(),
  action: 'save',
  active: record.active === 0 ? 0 : 1,
  teacher_bytes: jsonEncode(record.working),
  student_bytes: null,
  student_asset_ids: [],
  student_asset_signature: null
});

function makeGate() {
  let active = true;
  return {
    acquire: async () => active,
    snapshot: () => ({active, state: active ? 'active' : 'lost'}),
    release() { active = false; },
    lose() { active = false; }
  };
}

function makeMediaHarness({accountId = 'teacher-1', idb = new IDBFactory(), eventTarget = makeFakeEventTarget()} = {}) {
  const store = createBrowserMediaStore({indexedDB: idb, accountId, dbName: 'media-final-' + accountId});
  const session = {
    userId: accountId,
    ready: Promise.resolve(),
    store,
    submissionJournal: store,
    async saveLocal({blob, kind = 'upload', context = {}}) {
      return store.saveLocal({blob, owner: accountId, kind, metadata: context});
    },
    async acceptMedia({mediaId, destination, target, mutation}) {
      return store.acceptMedia({mediaId, destination, target, mutation, owner: accountId});
    },
    async awaitSynced(jobId) {
      const job = await store.getJob(jobId, accountId);
      if (job?.status === 'synced') return job;
      return createDeferred().promise;
    },
    async retry(jobId) {
      await store.updateJob(jobId, {status: 'queued', stage: 'queued', lastError: null}, accountId);
      return {jobId};
    },
    subscribe() { return () => {}; }
  };
  return {
    idb,
    store,
    session,
    eventTarget,
    storage: {user: {id: accountId}, mediaSession: session, records: new Map()},
    async completeUpload(jobId, mediaId, assetId, {emitEvent = true} = {}) {
      await store.completeJob(jobId, {asset_id: assetId, asset: {id: assetId}}, accountId);
      if (emitEvent) {
        dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {accountId, jobId, mediaId, assetId}, eventTarget);
      }
    }
  };
}

function makeCourse(classId = 'c1') {
  return {
    id: classId,
    title: 'ASL 201 ' + classId,
    revision: 1,
    units: [{
      id: 'unit-1',
      title: 'Unit 1',
      items: [
        {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: [], annotations: []},
        {id: 'assign-1', type: 'assignment', title: 'Assignment 1', publication_state: 'published', comments: [], annotations: []}
      ]
    }]
  };
}

function makeClassTransport(savedCourses = {}, {onCommit, onReadParticipation} = {}) {
  const server = new Map();
  for (const [id, course] of Object.entries(savedCourses)) {
    server.set(id, {course: structuredClone(course), revision: course.revision || 1, active: 1, student_revision: 0});
  }
  const commits = [];
  return {
    server,
    commits,
    async readRevisions() {
      return [...server.entries()].map(([class_id, row]) => ({
        class_id, revision: row.revision, active: row.active, student_revision: row.student_revision, member_count: 0, updated_at: null
      }));
    },
    async readClass(classId) {
      const row = server.get(classId);
      return row ? {class_id: classId, revision: row.revision, active: row.active, student_revision: row.student_revision, course: structuredClone(row.course)} : null;
    },
    async readParticipation(classId, ids) {
      if (onReadParticipation) return onReadParticipation(classId, ids);
      return ids.map(id => ({id, retained: false, authorized: ['s1'], started: [], submitted: []}));
    },
    async commitClass(req) {
      commits.push(req);
      if (onCommit) {
        const custom = await onCommit(req, server);
        if (custom) return custom;
      }
      const nextRev = req.base_revision + 1;
      const decoded = jsonDecode(req.teacher_bytes);
      server.set(req.class_id, {course: decoded, revision: nextRev, active: req.active ?? 1, student_revision: 0});
      return {save_id: req.save_id, revision: nextRev, active: req.active ?? 1, student_revision: 0};
    }
  };
}

function makeLibraryHarness({accountId = 'teacher-1', type = 'lesson', idb = new IDBFactory(), media = null} = {}) {
  const server = new Map();
  let libRev = 0;
  const commits = [];
  const storage = createIndexedClassStorage({
    environment: 'staging-classes2',
    origin: 'http://localhost/final',
    accountId,
    fixture: 'library-final-' + type,
    schema: 5
  }, idb, {recordStore: 'libraryEntries'});
  const workspace = createLibraryWorkspace({
    accountId,
    type,
    origin: 'http://localhost/final',
    storage,
    encode: jsonEncode,
    decode: jsonDecode,
    online: () => true,
    resolveMedia: media ? createLibraryMediaResolver({storage: media.storage}) : null,
    mediaStorage: media?.storage || null,
    eventTarget: media?.eventTarget,
    transport: {
      async manifest() {
        return {
          library_revision: libRev,
          entries: [...server.entries()].map(([entry_id, r]) => ({entry_id, library_type: type, revision: r.revision}))
        };
      },
      async read(id) {
        const r = server.get(id);
        if (!r) throw Object.assign(Error('Not found'), {status: 404});
        return {revision: r.revision, type, bytes: jsonEncode(r.entry)};
      },
      async commit(box) {
        commits.push(box);
        const rev = box.revision + 1;
        const entry = box.deleted ? null : {...jsonDecode(box.bytes), revision: rev};
        if (box.deleted) server.delete(box.id);
        else server.set(box.id, {entry, revision: rev});
        return {entry_id: box.id, library_type: type, save_id: box.save_id, revision: rev, library_revision: ++libRev};
      },
      async readRevisions() {
        return {library_revision: libRev};
      }
    }
  });
  return {workspace, storage, server, commits};
}

function addVideoPatch(item, owner, accepted) {
  return buildAddInstructionPatch(
    item,
    {id: accepted.commentId, assetId: accepted.localRef, videoInstanceId: accepted.videoInstanceId},
    {owner, authorId: 'teacher-1'}
  ).patch;
}

function makeTextComment(id, owner, text) {
  return validateComment({
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {richText: createRichTextParagraph(text), videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1,
    updatedAt: 1
  }, {allowedPurposes: ['instruction']});
}

// ---------------------------------------------------------------------------
// 1. Confirmed split with indefinitely stalled participation verification
// ---------------------------------------------------------------------------
test('Final 1: splitConfirmed accepts and stages replacement locally even when readParticipation is stalled', async () => {
  const media = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/final-1'});
  const readGate = createDeferred();
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onReadParticipation: async (_classId, ids) => {
      await readGate.promise;
      return ids.map(id => ({id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []}));
    }
  });
  const classStore = createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: classStore,
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  try {
    const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
    const vid = await acceptInstructionVideo({
      storage: media.storage, file: new Blob(['split'], {type: 'video/webm'}),
      source: src, item: {id: 'assign-1', title: 'Assignment 1'}, commentId: 'cm-fs-1', videoInstanceId: 'vi-fs-1'
    });
    const patch = addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, vid);

    // Must return immediately with replacement even though readParticipation is indefinitely stalled
    const res = await adapter.patchInstructionalContent(
      {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
      patch,
      {splitConfirmed: true}
    );
    assert.equal(res.replaced, true);
    assert.equal(res.committed, false);
    assert.equal(res.pending, true);
    assert.equal(res.awaitingParticipationVerification, true);
    assert.equal(transport.commits.length, 0);
    assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Awaiting assignment participation verification');

    // Original saved assignment stays completely untouched while replacement is visible in working projection
    const stored = await classStore.readClass('c1');
    assert.equal(stored.saved.units[0].items.find(i => i.id === 'assign-1').comments.length, 0);
    assert.equal(stored.outbox.sync_ops[0].deferred_partition, true);
    assert.ok(stored.outbox.proposed.units[0].items.find(i => i.id === res.item.id));

    // Once upload finishes AND participation verification resolves, background sync dispatches canonical direct_split
    await media.completeUpload(vid.jobId, vid.mediaId, 'srv-fs-1');
    assert.equal(transport.commits.length, 0, 'Must still wait for participation verification');
    readGate.resolve();
    await waitFor(() => transport.commits.length === 1, 'canonical direct_split dispatched');
    const req = transport.commits[0];
    assert.equal(req.sync_ops[0].type, 'direct_split');
    assert.equal(req.sync_ops[0].deferred_partition, undefined);
    assert.deepEqual(req.sync_ops[0].started, ['s1']);
    assert.deepEqual(req.sync_ops[0].authorized, ['s1', 's2']);
    const payload = jsonDecode(req.teacher_bytes);
    assert.equal(collectLocalMediaRefs(payload).localVideos.size, 0);
    assert.equal(payload.units[0].items.find(i => i.id === res.item.id).comments[0].content.videos[0].assetId, 'srv-fs-1');
  } finally {
    readGate.resolve();
    adapter.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Pending split followed by another instructional edit
// ---------------------------------------------------------------------------
test('Final 2: follow-up instructional edit on staged pending split replacement merges into one atomic direct_split', async () => {
  const media = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/final-2'});
  const readGate = createDeferred();
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onReadParticipation: async (_classId, ids) => {
      await readGate.promise;
      return ids.map(id => ({id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []}));
    }
  });
  const classStore = createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: classStore,
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  try {
    const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
    const vid = await acceptInstructionVideo({
      storage: media.storage, file: new Blob(['v-split'], {type: 'video/webm'}),
      source: src, item: {id: 'assign-1', title: 'Assignment 1'}, commentId: 'cm-fs-2v', videoInstanceId: 'vi-fs-2v'
    });
    const firstPatch = addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, vid);
    const splitRes = await adapter.patchInstructionalContent(
      {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
      firstPatch,
      {splitConfirmed: true}
    );
    const repId = splitRes.item.id;
    assert.equal(splitRes.replaced, true);

    // Follow-up edit on replacement.id while split is still pending media + verification
    const note = makeTextComment('cm-fs-2t', {scope: 'class', classId: 'c1', itemId: repId}, 'Follow-up rubric note');
    const editRes = await adapter.patchInstructionalContent(
      {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: repId, kind: 'assignment'},
      {comments: [...splitRes.item.comments, note]}
    );
    assert.equal(editRes.pending, true);
    assert.equal(editRes.committed, false);
    assert.equal(editRes.item.comments.length, 2);
    assert.equal(transport.commits.length, 0);

    // Complete upload and unlock verification -> single atomic direct_split includes BOTH edits
    await media.completeUpload(vid.jobId, vid.mediaId, 'srv-fs-2v');
    readGate.resolve();
    await waitFor(() => transport.commits.length === 1, 'atomic direct_split with both edits');
    const payload = jsonDecode(transport.commits[0].teacher_bytes);
    const repOnServer = payload.units[0].items.find(i => i.id === repId);
    assert.equal(repOnServer.comments.length, 2);
    assert.equal(repOnServer.comments[0].content.videos[0].assetId, 'srv-fs-2v');
    assert.equal(repOnServer.comments[1].id, 'cm-fs-2t');
    assert.equal(payload.units[0].items.find(i => i.id === 'assign-1').comments.length, 0, 'Original assignment remains intact');
  } finally {
    readGate.resolve();
    adapter.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Pending replacement visibility after reload
// ---------------------------------------------------------------------------
test('Final 3: staged replacement assignment remains visible, playable, and editable in Studio after reload', async () => {
  const media = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/final-3'});
  const readGate = createDeferred();
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onReadParticipation: async (_classId, ids) => {
      await readGate.promise;
      return ids.map(id => ({id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []}));
    }
  });

  const adapter1 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter1.load();

  const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const vid = await acceptInstructionVideo({
    storage: media.storage, file: new Blob(['reload-split'], {type: 'video/webm'}),
    source: src, item: {id: 'assign-1', title: 'Assignment 1'}, commentId: 'cm-fs-3', videoInstanceId: 'vi-fs-3'
  });
  const splitRes = await adapter1.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, vid),
    {splitConfirmed: true}
  );
  const repId = splitRes.item.id;
  adapter1.close();

  // Reload fresh adapter while upload and participation verification remain stalled
  const reloadedStore = createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)});
  const adapter2 = createClassesAdapter({
    namespace: ns,
    store: reloadedStore,
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  try {
    await adapter2.load(); // Must NOT block on stalled readParticipation
    const snap = adapter2.snapshot();
    const resolved = resolveClassesAuthoringSource(
      {accountId: 'teacher-1', editable: true, dashboard: snap.dashboard, classStates: snap.classStates},
      {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: repId, kind: 'assignment', requireEdit: true}
    );
    assert.equal(resolved.readOnly, false);
    assert.equal(resolved.item.id, repId);
    assert.equal(resolved.item.comments[0].content.videos[0].assetId, vid.localRef);
    const storedAfterReload = await reloadedStore.readClass('c1');
    assert.equal(storedAfterReload.saved.units[0].items.some(i => i.id === repId), false, 'Server-accepted saved course must keep only original assignment');
    assert.equal(storedAfterReload.saved.units[0].items.find(i => i.id === 'assign-1').comments.length, 0);
  } finally {
    readGate.resolve();
    adapter2.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Upload completion BEFORE workspace persistence (no subsequent media event)
// ---------------------------------------------------------------------------
test('Final 4: video uploaded before workspace persistence syncs automatically with zero future media events', async () => {
  // Classes protected assignment
  const classMedia = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/final-4'});
  const transport = makeClassTransport({c1: makeCourse('c1')});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: classMedia.storage,
    eventTarget: classMedia.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  const srcClass = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const vidClass = await acceptInstructionVideo({
    storage: classMedia.storage, file: new Blob(['pre-uploaded'], {type: 'video/webm'}),
    source: srcClass, item: {id: 'assign-1', title: 'Assignment 1'}, commentId: 'cm-fs-4c', videoInstanceId: 'vi-fs-4c'
  });
  // Upload completes BEFORE patchInstructionalContent and emits NO event
  await classMedia.completeUpload(vidClass.jobId, vidClass.mediaId, 'srv-fs-4c', {emitEvent: false});
  await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, vidClass)
  );
  await waitFor(() => transport.commits.length === 1, 'Classes auto-commit without future media event');
  const classPayload = jsonDecode(transport.commits[0].teacher_bytes);
  assert.equal(collectLocalMediaRefs(classPayload).localVideos.size, 0);
  assert.equal(classPayload.units[0].items.find(i => i.id === 'assign-1').comments[0].content.videos[0].assetId, 'srv-fs-4c');
  adapter.close();

  // Library entry
  const libMedia = makeMediaHarness({idb: new IDBFactory()});
  const lib = makeLibraryHarness({type: 'lesson', idb: new IDBFactory(), media: libMedia});
  await lib.workspace.save({id: 'les-4', library_type: 'lesson', title: 'L4', revision: 0, comments: [], annotations: []});
  const srcLib = {accountId: 'teacher-1', workspace: 'lesson', documentId: 'les-4', nodeId: 'les-4'};
  const vidLib = await acceptInstructionVideo({
    storage: libMedia.storage, file: new Blob(['lib-pre'], {type: 'video/webm'}),
    source: srcLib, item: {id: 'les-4', title: 'L4'}, commentId: 'cm-fs-4l', videoInstanceId: 'vi-fs-4l'
  });
  await libMedia.completeUpload(vidLib.jobId, vidLib.mediaId, 'srv-fs-4l', {emitEvent: false});
  await saveLibraryAuthoringPatch({
    accountId: 'teacher-1', workspace: lib.workspace, entryId: 'les-4', nodeId: 'les-4',
    patch: addVideoPatch({id: 'les-4', comments: [], annotations: []}, {scope: 'library', libraryType: 'lesson', entryId: 'les-4', itemId: 'les-4'}, vidLib),
    backgroundCommit: true
  });
  await waitFor(async () => (await lib.workspace.get('les-4'))?.revision === 2, 'Library auto-commit without future media event');
  const savedLib = await lib.workspace.get('les-4');
  assert.equal(collectLocalMediaRefs(savedLib).localVideos.size, 0);
  assert.equal(savedLib.comments[0].content.videos[0].assetId, 'srv-fs-4l');
  lib.workspace.close();
});

// ---------------------------------------------------------------------------
// 5 & 6. Already-synchronized deduplicated video syncs automatically
// without manual Save, refresh, or another media event
// ---------------------------------------------------------------------------
test('Final 5 & 6: already-synchronized deduplicated video commits automatically across Classes split and Library', async () => {
  // Classes confirmed split with already-synced deduplicated media (resolved via asset alias, zero events)
  const classMedia = makeMediaHarness({idb: new IDBFactory()});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/final-5'});
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onReadParticipation: async (_classId, ids) => ids.map(id => ({
      id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []
    }))
  });
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: classMedia.storage,
    eventTarget: classMedia.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  const srcClass = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const vid1 = await acceptInstructionVideo({
    storage: classMedia.storage, file: new Blob(['dedupe'], {type: 'video/webm'}),
    source: srcClass, item: {id: 'assign-1', title: 'Assignment 1'}, commentId: 'cm-fs-5a', videoInstanceId: 'vi-fs-5a'
  });
  // completeJob writes both job completion and atomic assetAlias; emit NO event
  await classMedia.completeUpload(vid1.jobId, vid1.mediaId, 'srv-dedupe-5', {emitEvent: false});
  const aliases = await classMedia.store.listAssetAliases('teacher-1');
  assert.ok(aliases.some(a => a.assetId === 'srv-dedupe-5' && a.mediaId === vid1.mediaId), 'Deduplicated alias must exist');

  const splitRes = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, vid1),
    {splitConfirmed: true}
  );
  // No manual Save, no refresh, no media event -> must automatically dispatch canonical direct_split
  await waitFor(() => transport.commits.length === 1, 'confirmed split auto-sync without manual save or event');
  assert.equal(transport.commits[0].sync_ops[0].type, 'direct_split');
  const payload = jsonDecode(transport.commits[0].teacher_bytes);
  assert.equal(collectLocalMediaRefs(payload).localVideos.size, 0);
  assert.equal(payload.units[0].items.find(i => i.id === splitRes.item.id).comments[0].content.videos[0].assetId, 'srv-dedupe-5');
  adapter.close();

  // Library with already-synced deduplicated media, zero future events
  const libMedia = makeMediaHarness({idb: new IDBFactory()});
  const lib = makeLibraryHarness({type: 'assignment', idb: new IDBFactory(), media: libMedia});
  await lib.workspace.save({id: 'asg-5', library_type: 'assignment', title: 'A5', revision: 0, comments: [], annotations: []});
  const srcLib = {accountId: 'teacher-1', workspace: 'assignment', documentId: 'asg-5', nodeId: 'asg-5'};
  const vidLib = await acceptInstructionVideo({
    storage: libMedia.storage, file: new Blob(['dedupe-lib'], {type: 'video/webm'}),
    source: srcLib, item: {id: 'asg-5', title: 'A5'}, commentId: 'cm-fs-5l', videoInstanceId: 'vi-fs-5l'
  });
  await libMedia.completeUpload(vidLib.jobId, vidLib.mediaId, 'srv-dedupe-lib-5', {emitEvent: false});
  await saveLibraryAuthoringPatch({
    accountId: 'teacher-1', workspace: lib.workspace, entryId: 'asg-5', nodeId: 'asg-5',
    patch: addVideoPatch({id: 'asg-5', comments: [], annotations: []}, {scope: 'library', libraryType: 'assignment', entryId: 'asg-5', itemId: 'asg-5'}, vidLib),
    backgroundCommit: true
  });
  await waitFor(async () => (await lib.workspace.get('asg-5'))?.revision === 2, 'Library deduplicated auto-sync');
  const savedLib = await lib.workspace.get('asg-5');
  assert.equal(savedLib.comments[0].content.videos[0].assetId, 'srv-dedupe-lib-5');
  lib.workspace.close();
});
