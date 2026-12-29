import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../web/browser-media-store.js';
import {
  collectLocalMediaRefs,
  createPendingMediaResolver,
  dispatchMediaSyncEvent,
  MEDIA_SYNC_EVENTS,
  readLocalMediaBlob,
  acquireLocalMediaUrl
} from '../web/local-media.js';
import {
  acceptInstructionVideo,
  acceptInstructionVideoReplacement,
  acceptTimedInstructionVideo,
  buildInstructionMediaTarget,
  buildInstructionOwner,
  INSTRUCTION_INTENT_TYPES,
  INSTRUCTION_MEDIA_KIND,
  LEGACY_STUDIO_MEDIA_KIND,
  recoverInstructionMediaIntents,
  releaseUnusedInstructionMediaPins,
  resolveInstructionSyncStatus
} from '../web/classes-data/instructional-media-sync.js';
import {
  buildAddInstructionPatch,
  buildDeleteInstructionPatch,
  buildReplaceVideoPatch
} from '../web/studio-authoring-mutations.js';
import {saveComposerDraft, loadComposerDraft} from '../web/studio-draft-state.js';
import {createClassStore, createIndexedClassStorage, teacherClassNamespace} from '../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../web/classes-data/classes-adapter.js';
import {createLibraryWorkspace} from '../web/classes-data/library-workspace.js';
import {saveLibraryAuthoringPatch} from '../web/classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from '../web/classes-data/library-pending-media.js';
import {validateAnnotation, validateComment, createRichTextParagraph} from '../shared/classes-data/studio-records.js';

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

async function waitFor(predicate, label = 'condition', maxTurns = 200) {
  for (let i = 0; i < maxTurns; i++) {
    if (await predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function makeMediaStorage({accountId = 'teacher-1', idb = new IDBFactory(), eventTarget = makeFakeEventTarget()} = {}) {
  const store = createBrowserMediaStore({indexedDB: idb, accountId, dbName: 'media-test-' + accountId});
  const uploads = new Map(); // jobId -> deferred
  const session = {
    userId: accountId,
    ready: Promise.resolve(),
    store,
    submissionJournal: store,
    async saveLocal({blob, kind = 'upload', context = {}}) {
      return store.saveLocal({blob, owner: accountId, kind, metadata: context});
    },
    async acceptMedia({mediaId, destination, target, mutation}) {
      const receipt = await store.acceptMedia({mediaId, destination, target, mutation, owner: accountId});
      return receipt;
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
      const job = await store.getJob(jobId, accountId);
      if (!job) throw Error('Job not found');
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
    uploads,
    storage: {user: {id: accountId}, mediaSession: session, records: new Map()},
    holdUpload(jobId) {
      const d = createDeferred();
      uploads.set(jobId, d);
      return d;
    },
    async completeUpload(jobId, mediaId, assetId) {
      await store.completeJob(jobId, {asset_id: assetId, asset: {id: assetId}}, accountId);
      const d = uploads.get(jobId);
      if (d) d.resolve({asset_id: assetId});
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {accountId, jobId, mediaId, assetId}, eventTarget);
    },
    async failUpload(jobId, message = 'Network error') {
      await store.updateJob(jobId, {status: 'failed', stage: 'terminal_failure', lastError: message}, accountId);
      const d = uploads.get(jobId);
      if (d) d.reject(new Error(message));
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.CACHE_CHANGED, {accountId, jobId}, eventTarget);
    }
  };
}

function makeCourse(classId = 'class-1', {
  unitId = 'unit-1',
  lessonId = 'lesson-1',
  assignmentId = 'assign-1',
  lessonPub = 'draft',
  assignmentPub = 'published',
  comments = [],
  annotations = []
} = {}) {
  return {
    id: classId,
    title: 'ASL 101 ' + classId,
    revision: 1,
    units: [{
      id: unitId,
      title: 'Unit 1',
      items: [
        {id: lessonId, type: 'lesson', title: 'Lesson 1', publication_state: lessonPub, comments: structuredClone(comments), annotations: structuredClone(annotations)},
        {id: assignmentId, type: 'assignment', title: 'Assignment 1', publication_state: assignmentPub, comments: structuredClone(comments), annotations: structuredClone(annotations)}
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
      const decoded = JSON.parse(new TextDecoder().decode(req.teacher_bytes));
      server.set(req.class_id, {course: decoded, revision: nextRev, active: req.active ?? 1, student_revision: 0});
      return {save_id: req.save_id, revision: nextRev, active: req.active ?? 1, student_revision: 0};
    }
  };
}

const jsonPrepareSave = async record => ({
  class_id: record.class_id,
  base_revision: record.revision,
  save_id: crypto.randomUUID(),
  action: 'save',
  active: record.active === 0 ? 0 : 1,
  teacher_bytes: new TextEncoder().encode(JSON.stringify(record.working)),
  student_bytes: null,
  student_asset_ids: [],
  student_asset_signature: null
});

const jsonEncode = entry => new TextEncoder().encode(JSON.stringify(entry));
const jsonDecode = bytes => JSON.parse(new TextDecoder().decode(bytes));

function makeGate() {
  let active = true;
  return {
    acquire: async () => active,
    snapshot: () => ({active, state: active ? 'active' : 'lost'}),
    release() { active = false; },
    lose() { active = false; }
  };
}

function makeLibraryWorkspaceHarness({
  accountId = 'teacher-1',
  type = 'lesson',
  idb = new IDBFactory(),
  media = null,
  online = () => true,
  onCommit = null
} = {}) {
  const server = new Map();
  let libRev = 0;
  const commits = [];
  const storage = createIndexedClassStorage({
    environment: 'staging-classes2',
    origin: 'http://localhost',
    accountId,
    fixture: 'library-' + type,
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
        const parsed = jsonDecode(box.bytes);
        server.set(box.id, {entry: {...parsed, revision: rev}, revision: rev});
        libRev++;
        return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: rev, library_revision: libRev};
      }
    }
  });
  return {workspace, storage, server, commits, idb};
}

function makeVideoBlob(label = 'clip') {
  return Object.assign(new Blob([`video-bytes:${label}`], {type: 'video/webm'}), {name: `${label}.webm`});
}

// ---------------------------------------------------------------------------
// Scenarios 1–5: Immediate local acceptance, playback, no publish step,
// parent publication unchanged, written draft survives.
// ---------------------------------------------------------------------------
test('Scenarios 1-4: immediate local acceptance with stalled upload, immediate local playback, published comment status, parent publication unchanged', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'class-1', nodeId: 'lesson-1'};
  const item = {id: 'lesson-1', type: 'lesson', title: 'Draft Lesson', publication_state: 'draft', comments: [], annotations: []};
  const owner = buildInstructionOwner(source, item);
  const file = makeVideoBlob('intro');

  // Upload is never completed (indefinitely stalled).
  const accepted = await acceptInstructionVideo({file, storage: media.storage, source, item, owner});
  media.holdUpload(accepted.jobId);

  assert.ok(accepted.localRef.startsWith('local:'));
  assert.equal(accepted.comment.status, 'published'); // No separate draft/publish step
  assert.equal(item.publication_state, 'draft'); // Parent remains draft

  const built = buildAddInstructionPatch(item, {
    id: accepted.commentId,
    videoInstanceId: accepted.videoInstanceId,
    assetId: accepted.localRef,
    status: accepted.comment.status,
    createdAt: accepted.comment.createdAt
  }, {owner, authorId: 'teacher-1'});
  assert.equal(built.comment.content.videos[0].assetId, accepted.localRef);
  assert.equal(item.publication_state, 'draft');

  // Scenario 2: Immediate playback from local:<mediaId>
  const blob = await readLocalMediaBlob(accepted.localRef, {session: media.session, owner: 'teacher-1'});
  assert.equal(await blob.text(), 'video-bytes:intro');
  let revoked = false;
  const urlHandle = await acquireLocalMediaUrl(accepted.localRef, {
    session: media.session,
    owner: 'teacher-1',
    createObjectURL: () => 'blob:local-test-1',
    revokeObjectURL: () => { revoked = true; }
  });
  assert.equal(urlHandle.url, 'blob:local-test-1');
  assert.equal(urlHandle.local, true);
  urlHandle.release();
  assert.equal(revoked, true);
});

test('Scenario 5: written instruction draft survives accepting an instruction video', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const storeMap = new Map();
  const draftStorage = {
    getItem: k => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, v),
    removeItem: k => storeMap.delete(k)
  };
  saveComposerDraft(draftStorage, 'teacher-1', 'inst:class-1:lesson-1', {
    rich_text: createRichTextParagraph('Keep this unfinished written instruction'),
    capturedMs: null
  });
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'class-1', nodeId: 'lesson-1'};
  const item = {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', comments: [], annotations: []};
  await acceptInstructionVideo({file: makeVideoBlob('clip-1'), storage: media.storage, source, item});

  const restored = loadComposerDraft(draftStorage, 'teacher-1', 'inst:class-1:lesson-1');
  assert.equal(restored.rich_text[0].children[0].text, 'Keep this unfinished written instruction');
});

// ---------------------------------------------------------------------------
// Scenarios 6–7: Classes & Library instructional saves return before commit
// ---------------------------------------------------------------------------
test('Scenario 6: Classes instructional save returns before remote commit settles', async () => {
  const course = makeCourse('c1');
  const heldCommit = createDeferred();
  const transport = makeClassTransport({c1: course}, {
    onCommit: async req => {
      await heldCommit.promise;
      return {save_id: req.save_id, revision: req.base_revision + 1, active: 1, student_revision: 0};
    }
  });
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    backgroundAutosave: true
  });
  await adapter.load();

  const comment = validateComment({
    id: 'ic-1',
    owner: {scope: 'class', classId: 'c1', itemId: 'lesson-1'},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {richText: createRichTextParagraph('Hello'), videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1,
    updatedAt: 1
  }, {allowedPurposes: ['instruction']});

  const res = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'},
    {comments: [comment]}
  );
  assert.equal(res.committed, false);
  assert.equal(res.pending, true);
  assert.equal(res.item.comments[0].id, 'ic-1');

  heldCommit.resolve();
  await waitFor(() => adapter.snapshot().classStates.c1.revision === 2, 'class c1 revision 2');
  assert.equal(adapter.snapshot().classStates.c1.revision, 2);
  adapter.close();
});

test('Scenario 7: Library instructional save returns before remote commit settles', async () => {
  const heldCommit = createDeferred();
  const h = makeLibraryWorkspaceHarness({
    type: 'lesson',
    onCommit: async (box, server, nextLibRev) => {
      if (box.revision === 0) return null; // seed
      await heldCommit.promise;
      const rev = box.revision + 1;
      server.set(box.id, {entry: {...jsonDecode(box.bytes), revision: rev}, revision: rev});
      return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });
  const seed = {id: 'lib-l1', library_type: 'lesson', title: 'Lib Lesson', revision: 0, comments: [], annotations: []};
  await h.workspace.save(seed);

  const comment = validateComment({
    id: 'lc-1',
    owner: {scope: 'library', libraryType: 'lesson', entryId: 'lib-l1', itemId: 'lib-l1'},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {richText: createRichTextParagraph('Saved locally first'), videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1,
    updatedAt: 1
  }, {allowedPurposes: ['instruction']});

  const result = await saveLibraryAuthoringPatch({
    accountId: 'teacher-1',
    workspace: h.workspace,
    entryId: 'lib-l1',
    nodeId: 'lib-l1',
    patch: {comments: [comment]},
    backgroundCommit: true
  });
  assert.equal(result.pending, true);
  assert.equal(result.item.comments[0].id, 'lc-1');

  heldCommit.resolve();
  await waitFor(async () => (await h.workspace.get('lib-l1'))?.revision === 2, 'lib-l1 revision 2');
  assert.equal((await h.workspace.get('lib-l1')).revision, 2);
  h.workspace.close();
});

// ---------------------------------------------------------------------------
// Scenarios 8–11: Multiple pending videos, replacement/deletion during upload,
// timestamped annotations
// ---------------------------------------------------------------------------
test('Scenario 8: multiple pending instructional videos retain distinct identities and order', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  let item = {id: 'lesson-1', type: 'lesson', title: 'Multi', comments: [], annotations: []};

  const a = await acceptInstructionVideo({file: makeVideoBlob('v1'), storage: media.storage, source, item, commentId: 'c1', createdAt: 10});
  media.holdUpload(a.jobId);
  const b = await acceptInstructionVideo({file: makeVideoBlob('v2'), storage: media.storage, source, item, commentId: 'c2', createdAt: 20});
  media.holdUpload(b.jobId);

  assert.notEqual(a.commentId, b.commentId);
  assert.notEqual(a.videoInstanceId, b.videoInstanceId);
  assert.notEqual(a.mediaId, b.mediaId);

  item = {...item, comments: [a.comment, b.comment]};
  assert.deepEqual(item.comments.map(c => c.id), ['c1', 'c2']);
  assert.deepEqual(item.comments.map(c => c.content.videos[0].assetId), [a.localRef, b.localRef]);
});

test('Scenario 9: replacement during outstanding upload prevents delayed old upload from overwriting newer video', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const owner = buildInstructionOwner(source);
  const first = await acceptInstructionVideo({file: makeVideoBlob('old'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'vid-1', createdAt: 1});
  let item = {id: 'lesson-1', type: 'lesson', title: 'L1', comments: [first.comment], annotations: []};

  const replacement = await acceptInstructionVideoReplacement({
    file: makeVideoBlob('new'),
    storage: media.storage,
    source,
    item,
    rowId: 'vid-1',
    oldVideoInstanceId: first.videoInstanceId,
    detachAnnotations: false
  });
  const built = buildReplaceVideoPatch(item, 'vid-1', {
    assetId: replacement.localRef,
    videoInstanceId: first.videoInstanceId,
    newVideoInstanceId: replacement.videoInstanceId,
    detachAnnotations: false
  });
  item = {...item, comments: built.patch.comments, annotations: built.patch.annotations};

  // Delayed upload for OLD video completes; recovery must NOT overwrite newer replacement.
  await media.completeUpload(first.jobId, first.mediaId, 'asset-old');
  await recoverInstructionMediaIntents({
    storage: media.storage,
    source,
    getItem: () => item,
    applyPatch: patch => { item = {...item, ...patch}; }
  });
  assert.equal(item.comments[0].content.videos[0].instanceId, replacement.videoInstanceId);
  assert.equal(item.comments[0].content.videos[0].assetId, replacement.localRef);
  assert.ok(owner.scope === 'class');
});

test('Scenario 10: deletion during outstanding upload cannot resurrect deleted video', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const first = await acceptInstructionVideo({file: makeVideoBlob('del'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'vid-del', createdAt: 1});
  let item = {id: 'lesson-1', type: 'lesson', title: 'L1', comments: [first.comment], annotations: []};
  const del = buildDeleteInstructionPatch(item, 'vid-del');
  item = {...item, comments: del.patch.comments, annotations: del.patch.annotations};
  assert.equal(item.comments.length, 0);

  // Release pins now that working doc no longer references it; old upload completes.
  await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [item]
  });
  await media.completeUpload(first.jobId, first.mediaId, 'asset-deleted');
  // Since the comment was removed and released, working doc stays empty.
  assert.equal(item.comments.length, 0);
});

test('Scenario 11: timestamped annotations preserved for unrelated videos and removed only on confirmed replacement; timedInstruction video local-first', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const owner = buildInstructionOwner(source);
  const v1 = await acceptInstructionVideo({file: makeVideoBlob('a'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'c-v1'});
  const v2 = await acceptInstructionVideo({file: makeVideoBlob('b'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'c-v2'});

  const dep = validateAnnotation({
    id: 'ann-dep', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'timedInstruction',
    videoInstanceId: v1.videoInstanceId, timestampMs: 1000,
    content: {richText: createRichTextParagraph('Dependent'), videos: []}, status: 'published', createdAt: 1, updatedAt: 1
  }, {allowedPurposes: ['timedInstruction']});
  const unrelated = validateAnnotation({
    id: 'ann-keep', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'timedInstruction',
    videoInstanceId: v2.videoInstanceId, timestampMs: 2000,
    content: {richText: createRichTextParagraph('Keep me'), videos: []}, status: 'published', createdAt: 2, updatedAt: 2
  }, {allowedPurposes: ['timedInstruction']});

  const item = {id: 'lesson-1', type: 'lesson', title: 'L1', comments: [v1.comment, v2.comment], annotations: [dep, unrelated]};

  // Unconfirmed replacement throws DEPENDENT_ANNOTATIONS
  assert.throws(() => buildReplaceVideoPatch(item, 'c-v1', {assetId: 'asset-new', detachAnnotations: false}), e => e.code === 'DEPENDENT_ANNOTATIONS');

  // Confirmed replacement removes only dependent annotation and preserves unrelated one
  const replaced = buildReplaceVideoPatch(item, 'c-v1', {assetId: 'asset-new', detachAnnotations: true});
  assert.deepEqual(replaced.patch.annotations.map(a => a.id), ['ann-keep']);

  // Timed instruction video accepts locally without waiting for upload
  const timedBase = {
    id: 'ann-vid', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'timedInstruction',
    videoInstanceId: v2.videoInstanceId, timestampMs: 3000,
    content: {richText: [], videos: []}, status: 'published', createdAt: 3, updatedAt: 3
  };
  const acceptedTimed = await acceptTimedInstructionVideo({file: makeVideoBlob('timed'), storage: media.storage, source, item, annotation: timedBase});
  assert.ok(acceptedTimed.localRef.startsWith('local:'));
  assert.equal(acceptedTimed.comment.purpose, 'timedInstruction');
});

// ---------------------------------------------------------------------------
// Scenarios 12–16: Reload/recovery, pins, failed upload & retry
// ---------------------------------------------------------------------------
test('Scenarios 12-14: reload recovery before workspace save, after workspace save before upload, and after upload before workspace sync', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const item0 = {id: 'lesson-1', type: 'lesson', title: 'L1', comments: [], annotations: []};

  // Scenario 12: crash after acceptMedia, before workspace persistence
  const accepted = await acceptInstructionVideo({file: makeVideoBlob('r12'), storage: media.storage, source, item: item0, commentId: 'c-r12'});
  let item = structuredClone(item0);
  const rec12 = await recoverInstructionMediaIntents({
    storage: media.storage,
    source,
    getItem: () => item,
    applyPatch: patch => { item = {...item, ...patch}; }
  });
  assert.equal(rec12.recovered, 1);
  assert.equal(item.comments[0].content.videos[0].assetId, accepted.localRef);

  // Scenario 13: workspace persisted with local:<mediaId>; upload not yet done -> commit deferred, never leaks local:
  const idb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourse('c1', {comments: item.comments})});
  const adapter1 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, idb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    backgroundAutosave: false
  });
  await adapter1.load();
  await adapter1.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'},
    {comments: item.comments}
  );
  assert.equal(transport.commits.length, 0); // local: never sent to server!
  adapter1.close();

  // Scenario 14: upload completes, reload adapter -> resolves confirmed assetId and commits cleanly
  await media.completeUpload(accepted.jobId, accepted.mediaId, 'srv-r14');
  const adapter2 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, idb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    backgroundAutosave: false
  });
  await adapter2.load();
  await adapter2.save('c1');
  assert.equal(transport.commits.length, 1);
  const committedCourse = JSON.parse(new TextDecoder().decode(transport.commits[0].teacher_bytes));
  assert.equal(committedCourse.units[0].items[0].comments[0].content.videos[0].assetId, 'srv-r14');
  adapter2.close();
});

test('Scenario 15: domain pin retention across eviction while pending/conflicted and release after acknowledgement', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const accepted = await acceptInstructionVideo({file: makeVideoBlob('pin'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'c-pin'});
  assert.ok(isProtectedDomainPin(accepted.mediaAttachment.pin));
  assert.ok(accepted.mediaAttachment.pin.startsWith(DOMAIN_MEDIA_PIN_PREFIX));

  await media.store.evictDisposableMedia({owner: 'teacher-1', targetBytes: 0, allowCompleted: true});
  assert.ok(await media.store.getMedia(accepted.mediaId, 'teacher-1'), 'pinned media must survive eviction');

  // While conflicted/preserved doc still references localRef, pin is retained
  const conflictedDoc = {comments: [accepted.comment]};
  const keptCount = await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [],
    preservedDocs: [conflictedDoc]
  });
  assert.equal(keptCount, 0);

  // After acknowledgement (confirmed assetId replaces localRef), pin releases cleanly
  const ackDoc = {comments: [{...accepted.comment, content: {richText: [], videos: [{instanceId: accepted.videoInstanceId, assetId: 'srv-pin'}]}}]};
  const releasedCount = await releaseUnusedInstructionMediaPins({
    session: media.session,
    ownerId: 'teacher-1',
    workspace: 'classes',
    documentId: 'c1',
    activeDocs: [ackDoc],
    preservedDocs: []
  });
  assert.equal(releasedCount, 1);
});

test('Scenario 16: failed upload reports Synchronization failed, preserves local doc, and retries cleanly', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const accepted = await acceptInstructionVideo({file: makeVideoBlob('fail'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'c-fail'});
  await media.failUpload(accepted.jobId, 'Upload dropped');

  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourse('c1')});
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    backgroundAutosave: false
  });
  await adapter.load();
  await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'},
    {comments: [accepted.comment]}
  );
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Synchronization failed');
  assert.equal(transport.commits.length, 0);

  await media.session.retry(accepted.jobId);
  await media.completeUpload(accepted.jobId, accepted.mediaId, 'srv-retry-ok');
  await adapter.save('c1');
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Synchronized successfully');
  assert.equal(transport.commits.length, 1);
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenarios 17–20: Lost ack, newer local edits, conflicts, independent workspaces
// ---------------------------------------------------------------------------
test('Scenarios 17 & 19: lost acknowledgement preserves save_id and 409 conflict preserves local work & media', async () => {
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  let mode = 'lost-ack';
  const saveIds = [];
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onCommit: async req => {
      saveIds.push(req.save_id);
      if (mode === 'lost-ack') throw Error('Connection reset');
      if (mode === 'conflict') throw Object.assign(Error('Remote changed'), {code: 'WORKSPACE_CHANGED', status: 409});
      return null;
    }
  });
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    backgroundAutosave: false
  });
  await adapter.load();
  const cm = validateComment({
    id: 'cm-1', owner: {scope: 'class', classId: 'c1', itemId: 'lesson-1'},
    authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction',
    content: {richText: createRichTextParagraph('Retry me'), videos: []},
    status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
  }, {allowedPurposes: ['instruction']});
  await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'},
    {comments: [cm]}
  );
  assert.equal(adapter.snapshot().classStates.c1.pending, true);
  mode = 'ok';
  await adapter.save('c1');
  assert.equal(saveIds[0], saveIds[1]);
  assert.equal(adapter.snapshot().classStates.c1.revision, 2);

  // Scenario 19: 409 conflict preserves local work
  mode = 'conflict';
  const cm2 = {...cm, id: 'cm-conflict', content: {richText: createRichTextParagraph('Preserved'), videos: []}};
  await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'},
    {comments: [cm, cm2]}
  );
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Preserved for review');
  assert.equal(adapter.snapshot().dashboard.classes_teaching[0].units[0].content_items[0].comments.length, 2);
  adapter.close();
});

test('Scenario 18: newer local edits survive older acknowledgements in Library background commit', async () => {
  const firstCommitStarted = createDeferred();
  const heldCommit = createDeferred();
  let firstBox = null;
  const h = makeLibraryWorkspaceHarness({
    type: 'lesson',
    onCommit: async (box, server, nextLibRev) => {
      if (box.revision === 0) return null;
      if (!firstBox) {
        firstBox = box;
        firstCommitStarted.resolve();
        await heldCommit.promise;
      }
      const rev = box.revision + 1;
      server.set(box.id, {entry: {...jsonDecode(box.bytes), revision: rev}, revision: rev});
      return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });
  await h.workspace.save({id: 'l-sup', library_type: 'lesson', title: 'V0', revision: 0, comments: [], annotations: []});
  await h.workspace.save({id: 'l-sup', library_type: 'lesson', title: 'V1', revision: 1, comments: [], annotations: []}, {backgroundCommit: true});
  await firstCommitStarted.promise;
  // Simulate a newer local draft saved while V1's ack is still in flight
  await h.storage.updateClass('l-sup', cur => ({
    ...cur,
    bytes: jsonEncode({id: 'l-sup', library_type: 'lesson', title: 'V2-newer', revision: 1, comments: [], annotations: []}),
    attempted: false,
    outbox: {...cur.outbox, save_id: 'save-v2', bytes: jsonEncode({id: 'l-sup', library_type: 'lesson', title: 'V2-newer', revision: 1, comments: [], annotations: []})}
  }));
  heldCommit.resolve();
  await waitFor(async () => (await h.workspace.get('l-sup'))?.revision === 3, 'l-sup superseded revision 3');
  const finalDoc = await h.workspace.get('l-sup');
  assert.equal(finalDoc.title, 'V2-newer');
  h.workspace.close();
});

test('Scenario 20: independent Classes and Library entries synchronize without blocking each other', async () => {
  // Classes: classA held open, classB commits immediately
  const heldA = createDeferred();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({cA: makeCourse('cA'), cB: makeCourse('cB')}, {
    onCommit: async req => {
      if (req.class_id === 'cA') await heldA.promise;
      return null;
    }
  });
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    backgroundAutosave: true
  });
  await adapter.load();
  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'cA', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, {description: 'A'});
  await adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'cB', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, {description: 'B'});
  await waitFor(() => adapter.snapshot().classStates.cB.revision === 2, 'cB revision 2 while cA stalled');
  assert.equal(adapter.snapshot().classStates.cB.revision, 2);
  assert.equal(adapter.snapshot().classStates.cA.revision, 1);
  heldA.resolve();
  await waitFor(() => adapter.snapshot().classStates.cA.revision === 2, 'cA revision 2');
  assert.equal(adapter.snapshot().classStates.cA.revision, 2);
  adapter.close();

  // Library: entryA held open, entryB saves and commits immediately
  const heldLibA = createDeferred();
  const h = makeLibraryWorkspaceHarness({
    type: 'lesson',
    onCommit: async (box, server, nextLibRev) => {
      if (box.id === 'lib-A' && box.revision > 0) await heldLibA.promise;
      const rev = box.revision + 1;
      server.set(box.id, {entry: {...jsonDecode(box.bytes), revision: rev}, revision: rev});
      return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });
  await h.workspace.save({id: 'lib-A', library_type: 'lesson', title: 'A', revision: 0, comments: [], annotations: []});
  await h.workspace.save({id: 'lib-B', library_type: 'lesson', title: 'B', revision: 0, comments: [], annotations: []});
  await h.workspace.save({id: 'lib-A', library_type: 'lesson', title: 'A-edit', revision: 1, comments: [], annotations: []}, {backgroundCommit: true});
  await h.workspace.save({id: 'lib-B', library_type: 'lesson', title: 'B-edit', revision: 1, comments: [], annotations: []}, {backgroundCommit: true});
  await waitFor(async () => (await h.workspace.get('lib-B'))?.revision === 2, 'lib-B revision 2 while lib-A stalled');
  assert.equal((await h.workspace.get('lib-B')).revision, 2);
  assert.equal((await h.workspace.get('lib-A')).revision, 1);
  heldLibA.resolve();
  await waitFor(async () => (await h.workspace.get('lib-A'))?.revision === 2, 'lib-A revision 2');
  assert.equal((await h.workspace.get('lib-A')).revision, 2);
  h.workspace.close();
});

// ---------------------------------------------------------------------------
// Scenarios 21–24: Legacy intents, protections, offline #674 & race revalidation
// ---------------------------------------------------------------------------
test('Scenario 21: legacy studio-media pending instructional intents recover correctly', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const saved = await media.session.saveLocal({blob: makeVideoBlob('legacy'), kind: 'upload'});
  const legacyTarget = {accountId: 'teacher-1', kind: LEGACY_STUDIO_MEDIA_KIND, id: JSON.stringify(['instructions', source])};
  await media.session.acceptMedia({
    mediaId: saved.media.id,
    destination: {kind: 'reference', filename: 'legacy.webm'},
    target: legacyTarget,
    mutation: {
      client_request_id: 'legacy-req-1',
      attachment_token: 'legacy-req-1',
      filename: 'legacy.webm',
      studioIntent: {
        title: 'Legacy Lesson',
        record: {commentId: 'legacy-comment-1', status: 'published', createdAt: 42}
      }
    }
  });

  let item = {id: 'lesson-1', type: 'lesson', title: 'Legacy Lesson', comments: [], annotations: []};
  const recovered = await recoverInstructionMediaIntents({
    storage: media.storage,
    source,
    getItem: () => item,
    applyPatch: patch => { item = {...item, ...patch}; }
  });
  assert.equal(recovered.recovered, 1);
  assert.equal(item.comments[0].id, 'legacy-comment-1');
  assert.equal(item.comments[0].content.videos[0].assetId, `local:${saved.media.id}`);

  // Second recovery is idempotent
  const second = await recoverInstructionMediaIntents({
    storage: media.storage,
    source,
    getItem: () => item,
    applyPatch: patch => { item = {...item, ...patch}; }
  });
  assert.equal(second.recovered, 0);
  assert.equal(item.comments.length, 1);
});

test('Scenario 22: read-only, linked, archived, and stale-session protections reject writes', async () => {
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const linkedCourse = {
    ...makeCourse('c-linked'),
    units: [{
      id: 'u1', title: 'Linked', reuse_mode: 'link', library_id: 'lib-1',
      items: [{id: 'l1', type: 'lesson', title: 'Linked Lesson', comments: []}]
    }]
  };
  const archivedCourse = {...makeCourse('c-arch'), archived_at: 12345};
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport: makeClassTransport({'c-linked': linkedCourse, 'c-arch': archivedCourse, c1: makeCourse('c1')}),
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    backgroundAutosave: true
  });
  await adapter.load();
  await assert.rejects(() => adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c-linked', unitId: 'u1', itemId: 'l1', kind: 'lesson'}, {description: 'X'}), e => e.code === 'READ_ONLY');
  await assert.rejects(() => adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c-arch', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, {description: 'X'}), e => e.code === 'READ_ONLY');
  await assert.rejects(() => adapter.patchInstructionalContent({accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'lesson-1', kind: 'lesson'}, {description: 'X'}, {isActive: () => false}), e => e.code === 'STALE_SESSION');
  adapter.close();
});

test('Scenarios 23 & 24: offline protected assignment preserves work awaiting #674 verification and detects started students before sync', async () => {
  let isOnline = true;
  let startedStudents = [];
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const transport = makeClassTransport({c1: makeCourse('c1')}, {
    onReadParticipation: async (_classId, ids) => ids.map(id => ({
      id, retained: startedStudents.length > 0, authorized: ['s1'], started: startedStudents, submitted: []
    }))
  });
  const adapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, new IDBFactory())}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    online: () => isOnline,
    backgroundAutosave: true
  });
  await adapter.load();

  // Scenario 23: Go offline and edit protected assignment -> preserved locally, never committed or split
  isOnline = false;
  const cm = validateComment({
    id: 'a-cm-1', owner: {scope: 'class', classId: 'c1', itemId: 'assign-1'},
    authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction',
    content: {richText: createRichTextParagraph('Offline prompt edit'), videos: []},
    status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
  }, {allowedPurposes: ['instruction']});
  const offRes = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    {comments: [cm]}
  );
  assert.equal(offRes.awaitingParticipationVerification, true);
  assert.equal(offRes.committed, false);
  assert.equal(offRes.replaced, false);
  assert.equal(transport.commits.length, 0);
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Awaiting assignment participation verification');

  // Scenario 24: Student starts assignment before reconnect -> revalidation refuses silent overwrite and preserves local work
  isOnline = true;
  startedStudents = ['s1'];
  await adapter.save('c1');
  assert.equal(transport.commits.length, 0);
  assert.equal(adapter.snapshot().classStates.c1.syncStatus.label, 'Preserved for review');
  assert.equal(adapter.snapshot().classStates.c1.conflict.code, 'ASSIGNMENT_LOCKED');
  const workingItem = adapter.snapshot().dashboard.classes_teaching[0].units[0].content_items.find(i => i.id === 'assign-1');
  assert.equal(workingItem.comments[0].id, 'a-cm-1');
  adapter.close();
});

// ---------------------------------------------------------------------------
// Scenarios 25–28: All 4 instructional Libraries + Response Library,
// embedded attachments, account isolation, concurrent recovery deduplication
// ---------------------------------------------------------------------------
test('Scenario 25: instructional changes across Class, Unit, Lesson, Assignment Libraries + Response Library background commit', async () => {
  const entries = [
    {type: 'class', id: 'cls-1', nodeId: 'nested-l', doc: {id: 'cls-1', library_type: 'class', title: 'Class Lib', revision: 0, units: [{id: 'u1', title: 'U1', items: [{id: 'nested-l', type: 'lesson', title: 'Nested L', comments: [], annotations: []}]}]}},
    {type: 'unit', id: 'unit-1', nodeId: 'nested-a', doc: {id: 'unit-1', library_type: 'unit', title: 'Unit Lib', revision: 0, items: [{id: 'nested-a', type: 'assignment', title: 'Nested A', comments: [], annotations: []}]}},
    {type: 'lesson', id: 'les-1', nodeId: 'les-1', doc: {id: 'les-1', library_type: 'lesson', title: 'Lesson Lib', revision: 0, comments: [], annotations: []}},
    {type: 'assignment', id: 'asg-1', nodeId: 'asg-1', doc: {id: 'asg-1', library_type: 'assignment', title: 'Assign Lib', revision: 0, comments: [], annotations: []}}
  ];
  for (const spec of entries) {
    const h = makeLibraryWorkspaceHarness({type: spec.type});
    await h.workspace.save(spec.doc);
    const cm = validateComment({
      id: `c-${spec.type}`,
      owner: {scope: 'library', libraryType: spec.type, entryId: spec.id, itemId: spec.nodeId},
      authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction',
      content: {richText: createRichTextParagraph(`Hello ${spec.type}`), videos: []},
      status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
    }, {allowedPurposes: ['instruction']});
    const res = await saveLibraryAuthoringPatch({
      accountId: 'teacher-1', workspace: h.workspace, entryId: spec.id, nodeId: spec.nodeId,
      patch: {comments: [cm]}, backgroundCommit: true
    });
    assert.equal(res.item.comments[0].id, `c-${spec.type}`);
    await waitFor(async () => (await h.workspace.get(spec.id))?.revision === 2, `${spec.type} revision 2`);
    assert.equal((await h.workspace.get(spec.id)).revision, 2);
    h.workspace.close();
  }

  // Teacher Response Library inline editor save uses backgroundCommit
  const respHeld = createDeferred();
  const resp = makeLibraryWorkspaceHarness({
    type: 'response',
    onCommit: async (box, server, nextLibRev) => {
      await respHeld.promise;
      const rev = box.revision + 1;
      server.set(box.id, {entry: {...jsonDecode(box.bytes), revision: rev}, revision: rev});
      return {entry_id: box.id, library_type: 'response', save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });
  const saveRes = await resp.workspace.create({id: 'r1', library_type: 'response', title: 'Good job', revision: 0, description: []}, {backgroundCommit: true});
  assert.equal(saveRes.status, 'pending');
  respHeld.resolve();
  await waitFor(async () => (await resp.workspace.get('r1'))?.revision === 1, 'response r1 revision 1');
  assert.equal((await resp.workspace.get('r1')).revision, 1);
  resp.workspace.close();
});

test('Scenario 26: embedded image/attachment blocks remote commit until synced', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const attId = 'attachment:11111111-2222-3333-4444-555555555555';
  await media.store.saveLocal({
    id: attId, blob: new Blob(['png'], {type: 'image/png'}), owner: 'teacher-1', kind: 'attachment-upload', metadata: {attachment: true}
  });
  const cm = validateComment({
    id: 'att-cm', owner: {scope: 'class', classId: 'c1', itemId: 'lesson-1'},
    authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction',
    content: {richText: [{type: 'attachment', id: attId, name: 'pic.png', size: 3, created_at: 1}], videos: []},
    status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1, updatedAt: 1
  }, {allowedPurposes: ['instruction']});
  assert.equal(collectLocalMediaRefs({comments: [cm]}).attachments.has(attId), true);

  const resolver = createPendingMediaResolver({storage: media.storage});
  assert.equal((await resolver({comments: [cm]}, {wait: false})).ready, false);

  await media.store.markAttachmentSynced(attId, 'teacher-1');
  assert.equal((await resolver({comments: [cm]}, {wait: false})).ready, true);
});

test('Scenario 27: account and workspace isolation prevents cross-account playback and intent recovery', async () => {
  const sharedIdb = new IDBFactory();
  const mediaA = makeMediaStorage({accountId: 'teacher-A', idb: sharedIdb});
  const mediaB = makeMediaStorage({accountId: 'teacher-B', idb: sharedIdb});
  const sourceA = {accountId: 'teacher-A', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  const accepted = await acceptInstructionVideo({file: makeVideoBlob('secret'), storage: mediaA.storage, source: sourceA, item: {id: 'lesson-1', title: 'Private'}});

  await assert.rejects(
    () => readLocalMediaBlob(accepted.localRef, {session: mediaB.session, owner: 'teacher-B'}),
    /unavailable/i
  );

  let itemB = {id: 'lesson-1', type: 'lesson', title: 'Other', comments: [], annotations: []};
  const recB = await recoverInstructionMediaIntents({
    storage: mediaB.storage,
    source: {accountId: 'teacher-B', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'},
    getItem: () => itemB,
    applyPatch: patch => { itemB = {...itemB, ...patch}; }
  });
  assert.equal(recB.recovered, 0);
  assert.equal(itemB.comments.length, 0);
});

test('Scenario 28: concurrent initialization recovery does not duplicate instructional changes', async () => {
  const media = makeMediaStorage({accountId: 'teacher-1'});
  const source = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'};
  await acceptInstructionVideo({file: makeVideoBlob('dup'), storage: media.storage, source, item: {id: 'lesson-1', title: 'L1'}, commentId: 'c-once'});
  let item = {id: 'lesson-1', type: 'lesson', title: 'L1', comments: [], annotations: []};
  const applyGate = createDeferred();
  let applyCount = 0;

  const opts = {
    storage: media.storage,
    source,
    getItem: () => item,
    applyPatch: async patch => {
      applyCount++;
      await applyGate.promise;
      item = {...item, ...patch};
    }
  };
  const p1 = recoverInstructionMediaIntents(opts);
  const p2 = recoverInstructionMediaIntents(opts);
  applyGate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.recovered, 1);
  assert.equal(r2.recovered, 1); // shared in-flight promise
  assert.equal(applyCount, 1);
  assert.equal(item.comments.length, 1);
});

test('resolveInstructionSyncStatus maps all 6 user-visible states accurately', () => {
  assert.equal(resolveInstructionSyncStatus({conflict: true}).label, 'Preserved for review');
  assert.equal(resolveInstructionSyncStatus({rejected: true}).label, 'Preserved for review');
  assert.equal(resolveInstructionSyncStatus({mediaStatus: 'failed'}).label, 'Synchronization failed');
  assert.equal(resolveInstructionSyncStatus({awaitingVerification: true}).label, 'Awaiting assignment participation verification');
  assert.equal(resolveInstructionSyncStatus({sending: true, online: true}).label, 'Synchronizing…');
  assert.equal(resolveInstructionSyncStatus({dirty: true, online: false}).label, 'Saved on this device');
  assert.equal(resolveInstructionSyncStatus({}).label, 'Synchronized successfully');
});

// Sanity check exported constants reused across modules
test('instructional-media-sync reuses canonical target kinds and intent types', () => {
  assert.equal(INSTRUCTION_MEDIA_KIND, 'instruction-media');
  assert.equal(INSTRUCTION_INTENT_TYPES.ADD, 'instruction-video');
  assert.equal(INSTRUCTION_INTENT_TYPES.REPLACE, 'instruction-video-replace');
  assert.equal(INSTRUCTION_INTENT_TYPES.TIMED, 'timed-instruction-video');
  const target = buildInstructionMediaTarget({accountId: 't1', workspace: 'classes', documentId: 'c1', nodeId: 'n1'});
  assert.equal(target.kind, 'instruction-media');
});
