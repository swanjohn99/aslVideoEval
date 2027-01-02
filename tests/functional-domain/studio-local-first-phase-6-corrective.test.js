import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../../web/browser-media-store.js';
import {
  collectLocalMediaRefs,
  createPendingMediaResolver,
  dispatchMediaSyncEvent,
  MEDIA_SYNC_EVENTS
} from '../../web/local-media.js';
import {
  acceptInstructionVideo,
  markInstructionIntentPersisted,
  recoverInstructionMediaIntents,
  releaseUnusedInstructionMediaPins
} from '../../web/classes-data/instructional-media-sync.js';
import {buildAddInstructionPatch} from '../../web/studio-authoring-mutations.js';
import {createClassStore, createIndexedClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from '../../web/classes-data/library-pending-media.js';
import {validateComment, createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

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
  const store = createBrowserMediaStore({indexedDB: idb, accountId, dbName: 'media-corr-' + accountId});
  const uploads = new Map();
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
      if (uploads.has(jobId)) return uploads.get(jobId).promise;
      const job = await store.getJob(jobId, accountId);
      if (job?.status === 'synced') return job;
      const d = createDeferred();
      uploads.set(jobId, d);
      return d.promise;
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
    async completeUpload(jobId, mediaId, assetId) {
      await store.completeJob(jobId, {asset_id: assetId, asset: {id: assetId}}, accountId);
      uploads.get(jobId)?.resolve({asset_id: assetId});
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {accountId, jobId, mediaId, assetId}, eventTarget);
    }
  };
}

async function hasDomainPin(store, accountId, mediaId) {
  const rec = await store.getMedia(mediaId, accountId);
  const pins = rec?.pins || [];
  return Array.isArray(pins) && pins.some(pin => isProtectedDomainPin(pin) && String(pin).startsWith(DOMAIN_MEDIA_PIN_PREFIX));
}

function makeVideoBlob(label = 'clip') {
  return new Blob([label], {type: 'video/webm'});
}

function makeCourseTwoLessonsTwoAssignments(classId = 'c1') {
  return {
    id: classId,
    title: 'ASL 101 ' + classId,
    revision: 1,
    units: [{
      id: 'unit-1',
      title: 'Unit 1',
      items: [
        {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: [], annotations: []},
        {id: 'lesson-2', type: 'lesson', title: 'Lesson 2', publication_state: 'draft', comments: [], annotations: []},
        {id: 'assign-1', type: 'assignment', title: 'Assignment 1', publication_state: 'published', comments: [], annotations: []},
        {id: 'assign-2', type: 'assignment', title: 'Assignment 2', publication_state: 'published', comments: [], annotations: []}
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

function makeLibraryHarness({accountId = 'teacher-1', type = 'class', idb = new IDBFactory(), media = null, online = () => true, onCommit = null} = {}) {
  const server = new Map();
  let libRev = 0;
  const commits = [];
  const storage = createIndexedClassStorage({
    environment: 'staging-classes2',
    origin: 'http://localhost',
    accountId,
    fixture: 'library-corr-' + type,
    schema: 5
  }, idb, {recordStore: 'libraryEntries'});
  const workspace = createLibraryWorkspace({
    accountId,
    type,
    origin: 'http://localhost',
    storage,
    encode: jsonEncode,
    decode: jsonDecode,
    online,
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
        if (onCommit) {
          const custom = await onCommit(box, server, () => ++libRev);
          if (custom) return custom;
        }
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

function makeInstructionComment({id, owner, text = 'Watch carefully', videoRef = null, attachmentId = null}) {
  const richText = attachmentId
    ? [{type: 'attachment', id: attachmentId, name: 'diagram.png', size: 4, created_at: 1}]
    : createRichTextParagraph(text);
  const videos = videoRef ? [{instanceId: `vi-${id}`, assetId: videoRef}] : [];
  return validateComment({
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {richText, videos},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1,
    updatedAt: 1
  }, {allowedPurposes: ['instruction']});
}

function addVideoPatch(item, owner, accepted) {
  return buildAddInstructionPatch(
    item,
    {id: accepted.commentId, assetId: accepted.localRef, videoInstanceId: accepted.videoInstanceId},
    {owner, authorId: 'teacher-1'}
  ).patch;
}

// ---------------------------------------------------------------------------
// Scenario 1: Two lessons with pending videos in one class
// ---------------------------------------------------------------------------
test('Scenario 1: item-level cleanup and ack on Lesson 1 preserve Lesson 2 pending video pin across reload', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')});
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

  const src1 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const src2 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-2'};
  const a1 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('l1'), source: src1, item: {id: 'lesson-1', title: 'L1'}, commentId: 'cm-l1', videoInstanceId: 'vi-l1'});
  const a2 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('l2'), source: src2, item: {id: 'lesson-2', title: 'L2'}, commentId: 'cm-l2', videoInstanceId: 'vi-l2'});

  const p1 = addVideoPatch({id: 'lesson-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'lesson-1'}, a1);
  const p2 = addVideoPatch({id: 'lesson-2', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'lesson-2'}, a2);

  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, p1);
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: src1, attachmentToken: a1.clientRequestId});
  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-2', kind: 'lesson'}, p2);
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: src2, attachmentToken: a2.clientRequestId});

  // Item-level cleanup scoped strictly to lesson-1 must NOT release lesson-2's pin
  const itemReleased = await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    nodeId: 'lesson-1',
    activeDocs: [{id: 'lesson-1', comments: [], annotations: []}]
  });
  assert.equal(itemReleased, 1);
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a1.mediaId), false);
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a2.mediaId), true);

  // Document-level ack cleanup using current working doc must also retain lesson-2's pending video pin
  const savedWithoutL2 = makeCourseTwoLessonsTwoAssignments('c1');
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [savedWithoutL2, adapter.snapshot().dashboard.classes_teaching[0]]
  });
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a2.mediaId), true);

  // Eviction sweep cannot remove lesson-2's media blob while pinned
  await media.store.evictDisposableMedia({owner: 'teacher-1', targetBytes: 0, allowCompleted: true});
  assert.ok(await media.store.getMedia(a2.mediaId, 'teacher-1'), 'Lesson 2 media record must survive eviction');
  adapter.close();

  // Reload fresh adapter against same IDBFactory
  const reloaded = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await reloaded.load();
  const lesson2 = reloaded.snapshot().dashboard.classes_teaching[0].units[0].content_items.find(i => i.id === 'lesson-2');
  assert.equal(lesson2.comments[0].content.videos[0].assetId, a2.localRef);
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a2.mediaId), true);
  reloaded.close();
});

// ---------------------------------------------------------------------------
// Scenario 2: Two assignments with pending videos in one class
// ---------------------------------------------------------------------------
test('Scenario 2: cleanup and ack on Assignment 1 preserve Assignment 2 pending video pin', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  const src1 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const src2 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-2'};
  const a1 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('a1'), source: src1, item: {id: 'assign-1', title: 'A1'}, commentId: 'cm-a1', videoInstanceId: 'vi-a1'});
  const a2 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('a2'), source: src2, item: {id: 'assign-2', title: 'A2'}, commentId: 'cm-a2', videoInstanceId: 'vi-a2'});

  const p1 = addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, a1);
  const p2 = addVideoPatch({id: 'assign-2', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-2'}, a2);

  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'}, p1);
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: src1, attachmentToken: a1.clientRequestId});
  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-2', kind: 'assignment'}, p2);
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: src2, attachmentToken: a2.clientRequestId});

  // Scoped cleanup on assign-1 must leave assign-2 untouched
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    nodeId: 'assign-1',
    activeDocs: [{id: 'assign-1', comments: [], annotations: []}]
  });
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a1.mediaId), false);
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a2.mediaId), true);

  // Full document cleanup referencing only assign-2 in working keeps assign-2 pinned
  const docAfter = makeCourseTwoLessonsTwoAssignments('c1');
  docAfter.units[0].items.find(i => i.id === 'assign-2').comments = p2.comments;
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [docAfter]
  });
  assert.equal(await hasDomainPin(media.store, 'teacher-1', a2.mediaId), true);
  assert.equal(transport.commits.length, 0, 'No remote commit while local videos are unresolved');
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenario 3: Nested sibling instructional items within Class & Unit Library
// ---------------------------------------------------------------------------
test('Scenario 3: nested sibling cleanup in Class Library and Unit Library preserves sibling pin and reloads cleanly', async () => {
  const specs = [
    {
      type: 'class',
      entryId: 'cls-lib-1',
      nodeA: 'nested-l1',
      nodeB: 'nested-l2',
      doc: {
        id: 'cls-lib-1',
        library_type: 'class',
        title: 'Class Lib',
        revision: 0,
        units: [{
          id: 'u1',
          title: 'U1',
          items: [
            {id: 'nested-l1', type: 'lesson', title: 'L1', comments: [], annotations: []},
            {id: 'nested-l2', type: 'lesson', title: 'L2', comments: [], annotations: []}
          ]
        }]
      }
    },
    {
      type: 'unit',
      entryId: 'unit-lib-1',
      nodeA: 'nested-a1',
      nodeB: 'nested-a2',
      doc: {
        id: 'unit-lib-1',
        library_type: 'unit',
        title: 'Unit Lib',
        revision: 0,
        items: [
          {id: 'nested-a1', type: 'assignment', title: 'A1', comments: [], annotations: []},
          {id: 'nested-a2', type: 'assignment', title: 'A2', comments: [], annotations: []}
        ]
      }
    }
  ];

  for (const spec of specs) {
    const mediaIdb = new IDBFactory();
    const libIdb = new IDBFactory();
    const media = makeMediaHarness({idb: mediaIdb});
    const h = makeLibraryHarness({type: spec.type, idb: libIdb, media});
    await h.workspace.save(spec.doc);

    const srcA = {accountId: 'teacher-1', workspace: spec.type, documentId: spec.entryId, nodeId: spec.nodeA};
    const srcB = {accountId: 'teacher-1', workspace: spec.type, documentId: spec.entryId, nodeId: spec.nodeB};
    const accA = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('a'), source: srcA, item: {id: spec.nodeA, title: 'A'}, commentId: `cm-${spec.nodeA}`, videoInstanceId: `vi-${spec.nodeA}`});
    const accB = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('b'), source: srcB, item: {id: spec.nodeB, title: 'B'}, commentId: `cm-${spec.nodeB}`, videoInstanceId: `vi-${spec.nodeB}`});

    const pA = addVideoPatch({id: spec.nodeA, comments: [], annotations: []}, {scope: 'library', libraryType: spec.type, entryId: spec.entryId, itemId: spec.nodeA}, accA);
    const pB = addVideoPatch({id: spec.nodeB, comments: [], annotations: []}, {scope: 'library', libraryType: spec.type, entryId: spec.entryId, itemId: spec.nodeB}, accB);

    await saveLibraryAuthoringPatch({accountId: 'teacher-1', workspace: h.workspace, entryId: spec.entryId, nodeId: spec.nodeA, patch: pA, backgroundCommit: true});
    await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: srcA, attachmentToken: accA.clientRequestId});
    await saveLibraryAuthoringPatch({accountId: 'teacher-1', workspace: h.workspace, entryId: spec.entryId, nodeId: spec.nodeB, patch: pB, backgroundCommit: true});
    await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: srcB, attachmentToken: accB.clientRequestId});

    // Item-level cleanup on sibling A must preserve sibling B's pin
    await releaseUnusedInstructionMediaPins({
      session: media.session,
      ownerId: 'teacher-1',
      workspace: spec.type,
      documentId: spec.entryId,
      nodeId: spec.nodeA,
      activeDocs: [{id: spec.nodeA, comments: [], annotations: []}]
    });
    assert.equal(await hasDomainPin(media.store, 'teacher-1', accA.mediaId), false);
    assert.equal(await hasDomainPin(media.store, 'teacher-1', accB.mediaId), true);
    h.workspace.close();

    // Reload fresh Library workspace against same IDBFactory
    const h2 = makeLibraryHarness({type: spec.type, idb: libIdb, media});
    const entry = await h2.workspace.get(spec.entryId);
    const items = spec.type === 'class' ? entry.units[0].items : entry.items;
    const siblingB = items.find(i => i.id === spec.nodeB);
    assert.equal(siblingB.comments[0].content.videos[0].assetId, accB.localRef);
    assert.equal(await hasDomainPin(media.store, 'teacher-1', accB.mediaId), true);
    h2.workspace.close();
  }
});

// ---------------------------------------------------------------------------
// Scenario 4: Older acknowledgement with a newer pending video (Classes & Library)
// ---------------------------------------------------------------------------
test('Scenario 4: older acknowledgement releases old video pin while retaining newer pending video pin', async () => {
  // Classes: older commit finishes while a newer working document references a newer pending video
  const classMedia = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/sc4'});
  const commitGate = createDeferred();
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')}, {
    onCommit: async () => { await commitGate.promise; return null; }
  });
  const classStore = createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: classStore,
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: classMedia.storage,
    eventTarget: classMedia.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  try {
    const srcL1 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
    const oldVid = await acceptInstructionVideo({storage: classMedia.storage, file: makeVideoBlob('old'), source: srcL1, item: {id: 'lesson-1', title: 'L1'}, commentId: 'cm-old', videoInstanceId: 'vi-old'});
    await classMedia.completeUpload(oldVid.jobId, oldVid.mediaId, 'srv-old');
    const pOld = addVideoPatch({id: 'lesson-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'lesson-1'}, oldVid);
    await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, pOld);
    await markInstructionIntentPersisted({session: classMedia.session, ownerId: 'teacher-1', source: srcL1, attachmentToken: oldVid.clientRequestId});
    await waitFor(() => transport.commits.length === 1, 'old video commit dispatched');

    // A newer video accepted while the older commit is in flight has NOT been persisted into working yet:
    // its pin must survive the older commit's onAcknowledged cleanup.
    const newVid = await acceptInstructionVideo({storage: classMedia.storage, file: makeVideoBlob('new'), source: srcL1, item: {id: 'lesson-1', title: 'L1'}, commentId: 'cm-new', videoInstanceId: 'vi-new'});
    const pNew = addVideoPatch({id: 'lesson-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'lesson-1'}, newVid);
    const newerWorking = makeCourseTwoLessonsTwoAssignments('c1');
    newerWorking.units[0].items.find(i => i.id === 'lesson-1').comments = pNew.comments;

    commitGate.resolve();
    await waitFor(() => adapter.snapshot().classStates.c1.revision === 2, 'old commit acknowledged');
    assert.equal(await hasDomainPin(classMedia.store, 'teacher-1', newVid.mediaId), true, 'Newer pending video pin must survive older ack');

    // Once newVid IS persisted into newerWorking, ack cleanup with older saved doc + newer working doc
    // must release oldVid and retain newVid.
    await markInstructionIntentPersisted({session: classMedia.session, ownerId: 'teacher-1', source: srcL1, attachmentToken: newVid.clientRequestId});
    const oldAckDoc = makeCourseTwoLessonsTwoAssignments('c1');
    oldAckDoc.revision = 2;
    oldAckDoc.units[0].items.find(i => i.id === 'lesson-1').comments = [{
      ...pOld.comments[0],
      content: {richText: [], videos: [{instanceId: oldVid.videoInstanceId, assetId: 'srv-old'}]}
    }];
    await releaseUnusedInstructionMediaPins({
      session: classMedia.session,
      ownerId: 'teacher-1',
      workspace: 'classes',
      documentId: 'c1',
      activeDocs: [oldAckDoc, newerWorking]
    });
    assert.equal(await hasDomainPin(classMedia.store, 'teacher-1', oldVid.mediaId), false, 'Older acknowledged video pin should release once unreferenced');
    assert.equal(await hasDomainPin(classMedia.store, 'teacher-1', newVid.mediaId), true, 'Newer pending video pin must stay protected');
  } finally {
    commitGate.resolve();
    adapter.close();
  }

  // Library: older commit finishes while a newer working edit with a pending video exists locally
  const libMedia = makeMediaHarness({idb: new IDBFactory()});
  const libIdb = new IDBFactory();
  const libGate = createDeferred();
  const lib = makeLibraryHarness({
    type: 'lesson',
    idb: libIdb,
    media: libMedia,
    onCommit: async (box, server, nextLibRev) => {
      if (lib.commits.length === 1) await libGate.promise;
      const rev = box.revision + 1;
      const entry = {...jsonDecode(box.bytes), revision: rev};
      server.set(box.id, {entry, revision: rev});
      return {entry_id: box.id, library_type: 'lesson', save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });
  try {
    await lib.workspace.save({id: 'les-1', library_type: 'lesson', title: 'Lesson Lib', revision: 0, comments: [], annotations: []}, {backgroundCommit: true});
    await waitFor(() => lib.commits.length === 1, 'initial library save committed');

    const srcLib = {accountId: 'teacher-1', workspace: 'lesson', documentId: 'les-1', nodeId: 'les-1'};
    const libNew = await acceptInstructionVideo({storage: libMedia.storage, file: makeVideoBlob('ln'), source: srcLib, item: {id: 'les-1', title: 'Lesson Lib'}, commentId: 'cm-lib-new', videoInstanceId: 'vi-lib-new'});
    const pLibNew = addVideoPatch({id: 'les-1', comments: [], annotations: []}, {scope: 'library', libraryType: 'lesson', entryId: 'les-1', itemId: 'les-1'}, libNew);

    libGate.resolve();
    await waitFor(async () => (await lib.workspace.get('les-1'))?.revision === 1, 'older library commit acknowledged');
    assert.equal(await hasDomainPin(libMedia.store, 'teacher-1', libNew.mediaId), true, 'Newer Library pending video pin must survive older ack');

    await markInstructionIntentPersisted({session: libMedia.session, ownerId: 'teacher-1', source: srcLib, attachmentToken: libNew.clientRequestId});
    const oldAckLibDoc = {id: 'les-1', library_type: 'lesson', title: 'Lesson Lib', revision: 1, comments: [], annotations: []};
    const newerWorkingLibDoc = {id: 'les-1', library_type: 'lesson', title: 'Lesson Lib', revision: 1, comments: pLibNew.comments, annotations: []};
    await releaseUnusedInstructionMediaPins({
      session: libMedia.session,
      ownerId: 'teacher-1',
      workspace: 'lesson',
      documentId: 'les-1',
      activeDocs: [oldAckLibDoc, newerWorkingLibDoc]
    });
    assert.equal(await hasDomainPin(libMedia.store, 'teacher-1', libNew.mediaId), true, 'Newer Library persisted video pin must stay protected');
  } finally {
    libGate.resolve();
    lib.workspace.close();
  }
});

// ---------------------------------------------------------------------------
// Scenario 5: Online but indefinitely stalled participation verification
// ---------------------------------------------------------------------------
test('Scenario 5: stalled online participation verification does not block local acceptance or alter saved course', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const readGate = createDeferred();
  let started = [];
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')}, {
    onReadParticipation: async (_classId, ids) => {
      await readGate.promise;
      return ids.map(id => ({id, retained: started.length > 0, authorized: ['s1'], started, submitted: []}));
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
    online: () => true,
    backgroundAutosave: true
  });
  await adapter.load();

  const cm = makeInstructionComment({
    id: 'cm-stalled',
    owner: {scope: 'class', classId: 'c1', itemId: 'assign-1'},
    text: 'Protected edit while verification stalls'
  });

  // Must return immediately despite indefinitely held-open readParticipation
  const res = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    {comments: [cm]}
  );
  assert.equal(res.awaitingParticipationVerification, true);
  assert.equal(res.committed, false);
  assert.equal(res.replaced, false);
  assert.equal(transport.commits.length, 0);
  const workingItem = adapter.snapshot().dashboard.classes_teaching[0].units[0].content_items.find(i => i.id === 'assign-1');
  assert.equal(workingItem.comments[0].id, 'cm-stalled');
  const storedBefore = await classStore.readClass('c1');
  assert.equal(storedBefore.saved.units[0].items.find(i => i.id === 'assign-1').comments.length, 0, 'rec.saved must stay untouched');
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Awaiting assignment participation verification');

  // Once verification resolves with started student, preserve local work as conflict without overwriting server
  started = ['s1'];
  readGate.resolve();
  await waitFor(() => adapter.snapshot().classStates.c1.conflict?.code === 'ASSIGNMENT_LOCKED', 'background verification conflict');
  assert.equal(transport.commits.length, 0);
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Preserved for review');
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenario 6: Assignment split with an unresolved video
// ---------------------------------------------------------------------------
test('Scenario 6: confirmed direct_split with unresolved local video stages durably and dispatches only after upload completes', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')}, {
    onReadParticipation: async (_classId, ids) => ids.map(id => ({
      id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []
    }))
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

  const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const acc = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('split-vid'), source: src, item: {id: 'assign-1', title: 'A1'}, commentId: 'cm-split-v', videoInstanceId: 'vi-split-v'});
  const p = addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, acc);

  const splitRes = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    p,
    {splitConfirmed: true}
  );
  assert.equal(splitRes.replaced, true);
  assert.equal(splitRes.pendingMedia, true);
  assert.equal(splitRes.committed, false);
  assert.equal(transport.commits.length, 0, 'Must NOT dispatch direct_split with unresolved local video');

  const staged = await classStore.readClass('c1');
  assert.equal(staged.outbox.pending_media, true);
  assert.equal(staged.outbox.sync_ops[0].type, 'direct_split');
  adapter.close();

  // Reload fresh adapter before upload finishes: still zero commits
  const reloaded = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await reloaded.load();
  assert.equal(reloaded.snapshot().classStates.c1.pendingMedia, true);
  assert.equal(transport.commits.length, 0);

  // Now finish upload -> background commit resolves local ref and dispatches atomic direct_split
  await media.completeUpload(acc.jobId, acc.mediaId, 'srv-split-vid');
  await waitFor(() => transport.commits.length === 1, 'direct_split commit dispatched');
  const req = transport.commits[0];
  assert.equal(req.sync_ops[0].type, 'direct_split');
  const payload = jsonDecode(req.teacher_bytes);
  assert.equal(collectLocalMediaRefs(payload).localVideos.size, 0, 'No local: refs may enter remote request');
  const replacementItem = payload.units[0].items.find(i => i.id === splitRes.item.id);
  assert.equal(replacementItem.comments[0].content.videos[0].assetId, 'srv-split-vid');
  reloaded.close();
});

// ---------------------------------------------------------------------------
// Scenario 7: Assignment split with unresolved embedded attachments
// ---------------------------------------------------------------------------
test('Scenario 7: confirmed direct_split with unsynced attachment blocks dispatch until attachment syncs', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const attId = 'attachment:11111111-2222-3333-4444-555555555555';
  await media.store.saveLocal({
    id: attId, blob: new Blob(['png!'], {type: 'image/png'}), owner: 'teacher-1', kind: 'attachment-upload', metadata: {attachment: true}
  });
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')}, {
    onReadParticipation: async (_classId, ids) => ids.map(id => ({
      id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []
    }))
  });
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter.load();

  const cm = makeInstructionComment({
    id: 'cm-split-att',
    owner: {scope: 'class', classId: 'c1', itemId: 'assign-1'},
    attachmentId: attId
  });
  const splitRes = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    {comments: [cm]},
    {splitConfirmed: true}
  );
  assert.equal(splitRes.replaced, true);
  assert.equal(splitRes.pendingMedia, true);
  assert.equal(transport.commits.length, 0, 'Must NOT dispatch direct_split with unsynced attachment');

  await media.store.markAttachmentSynced(attId, 'teacher-1');
  dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.CACHE_CHANGED, {accountId: 'teacher-1', mediaId: attId}, media.eventTarget);
  await waitFor(() => transport.commits.length === 1, 'direct_split dispatched after attachment synced');
  assert.equal(transport.commits[0].sync_ops[0].type, 'direct_split');
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenario 8: Student participation changes during media upload
// ---------------------------------------------------------------------------
test('Scenario 8: student starting during staged split upload triggers SPLIT_CONFLICT and preserves replacement', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  let started = ['s1'];
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')}, {
    onReadParticipation: async (_classId, ids) => ids.map(id => ({
      id, retained: true, authorized: ['s1', 's2'], started, submitted: []
    }))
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

  const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const acc = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('sv'), source: src, item: {id: 'assign-1', title: 'A1'}, commentId: 'cm-sc8', videoInstanceId: 'vi-sc8'});
  const p = addVideoPatch({id: 'assign-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'assign-1'}, acc);

  const splitRes = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    p,
    {splitConfirmed: true}
  );
  assert.equal(splitRes.pendingMedia, true);
  assert.equal(transport.commits.length, 0);

  // Before upload finishes, s2 starts the assignment!
  started = ['s1', 's2'];
  await media.completeUpload(acc.jobId, acc.mediaId, 'srv-sc8');
  await waitFor(() => adapter.snapshot().classStates.c1.conflict?.code === 'SPLIT_CONFLICT', 'SPLIT_CONFLICT detected');
  assert.equal(transport.commits.length, 0, 'Stale sync_ops must never be dispatched');
  const stored = await classStore.readClass('c1');
  assert.equal(stored.outbox.status, 'conflict');
  assert.equal(stored.outbox.failure.code, 'SPLIT_CONFLICT');
  assert.ok(stored.outbox.proposed.units[0].items.find(i => i.id === splitRes.item.id), 'Replacement preserved in outbox.proposed');
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenario 9: Interrupted acceptance followed by unrelated media cleanup
// ---------------------------------------------------------------------------
test('Scenario 9: unpersisted crash-recovery intent survives unrelated item & document cleanup and recovers cleanly', async () => {
  const mediaIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const srcInterrupted = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-2'};
  const srcOther = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};

  // Simulate crash right after acceptInstructionVideo (before workspace write & before markInstructionIntentPersisted)
  const interrupted = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('crash'), source: srcInterrupted, item: {id: 'lesson-2', title: 'L2'}, commentId: 'cm-crash', videoInstanceId: 'vi-crash'});
  const other = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('other'), source: srcOther, item: {id: 'lesson-1', title: 'L1'}, commentId: 'cm-other', videoInstanceId: 'vi-other'});
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: srcOther, attachmentToken: other.clientRequestId});

  // Unrelated item-level cleanup on lesson-1 releases other's pin only
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    nodeId: 'lesson-1',
    activeDocs: [{id: 'lesson-1', comments: [], annotations: []}]
  });
  assert.equal(await hasDomainPin(media.store, 'teacher-1', other.mediaId), false);
  assert.equal(await hasDomainPin(media.store, 'teacher-1', interrupted.mediaId), true);

  // Document-level cleanup without includeUnpersisted MUST preserve interrupted acceptance awaiting initial workspace write
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [makeCourseTwoLessonsTwoAssignments('c1')]
  });
  assert.equal(await hasDomainPin(media.store, 'teacher-1', interrupted.mediaId), true, 'Unpersisted crash intent pin must survive document cleanup');

  // Recover into lesson-2
  let recoveredPatch = null;
  const result = await recoverInstructionMediaIntents({
    storage: media.storage,
    source: srcInterrupted,
    getItem: async () => ({id: 'lesson-2', comments: [], annotations: []}),
    applyPatch: async patch => { recoveredPatch = patch; }
  });
  assert.equal(result.recovered, 1);
  assert.equal(recoveredPatch.comments[0].id, 'cm-crash');
  assert.equal(recoveredPatch.comments[0].content.videos[0].assetId, interrupted.localRef);
});

// ---------------------------------------------------------------------------
// Scenario 10: Reload and recovery across pending class media and unpersisted intent
// ---------------------------------------------------------------------------
test('Scenario 10: full reload recovers both persisted pending media and interrupted unpersisted intent', async () => {
  const mediaIdb = new IDBFactory();
  const classIdb = new IDBFactory();
  const media = makeMediaHarness({idb: mediaIdb});
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/sc10'});
  const transport = makeClassTransport({c1: makeCourseTwoLessonsTwoAssignments('c1')});
  const resolver = createPendingMediaResolver({storage: media.storage});

  const adapter1 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    resolveMedia: resolver,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter1.load();

  const src1 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const src2 = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-2'};
  const v1 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('v1'), source: src1, item: {id: 'lesson-1', title: 'L1'}, commentId: 'cm-r1', videoInstanceId: 'vi-r1'});
  const v2 = await acceptInstructionVideo({storage: media.storage, file: makeVideoBlob('v2'), source: src2, item: {id: 'lesson-2', title: 'L2'}, commentId: 'cm-r2', videoInstanceId: 'vi-r2'});

  // v1 persisted into class doc; v2 interrupted before workspace write
  const p1 = addVideoPatch({id: 'lesson-1', comments: [], annotations: []}, {scope: 'class', classId: 'c1', itemId: 'lesson-1'}, v1);
  await adapter1.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, p1);
  await markInstructionIntentPersisted({session: media.session, ownerId: 'teacher-1', source: src1, attachmentToken: v1.clientRequestId});
  adapter1.close();

  // Reload fresh adapter and run recovery for lesson-2
  const adapter2 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    resolveMedia: createPendingMediaResolver({storage: media.storage}),
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter2.load();
  await recoverInstructionMediaIntents({
    storage: media.storage,
    source: src2,
    getItem: async () => adapter2.snapshot().dashboard.classes_teaching[0].units[0].content_items.find(i => i.id === 'lesson-2'),
    applyPatch: async patch => adapter2.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-2', kind: 'lesson'}, patch)
  });

  // Upload both videos and confirm atomic commit with zero local: refs
  await media.completeUpload(v1.jobId, v1.mediaId, 'srv-r1');
  await media.completeUpload(v2.jobId, v2.mediaId, 'srv-r2');
  await waitFor(() => transport.commits.length >= 1 && jsonDecode(transport.commits.at(-1).teacher_bytes).units[0].items.find(i => i.id === 'lesson-2').comments.length === 1, 'both videos committed');
  const finalPayload = jsonDecode(transport.commits.at(-1).teacher_bytes);
  assert.equal(collectLocalMediaRefs(finalPayload).localVideos.size, 0);
  assert.equal(finalPayload.units[0].items.find(i => i.id === 'lesson-1').comments[0].content.videos[0].assetId, 'srv-r1');
  assert.equal(finalPayload.units[0].items.find(i => i.id === 'lesson-2').comments[0].content.videos[0].assetId, 'srv-r2');
  adapter2.close();
});
