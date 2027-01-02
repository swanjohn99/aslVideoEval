import baseTest from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {createMediaSession} from '../../web/media-session.js';
import {createStudentResponseStore} from '../../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {
  acceptStudentVideoSubmission,
  resolveStudentSubmissionDeliveryState,
  composerDraftTargetId
} from '../../web/unit-discussion.js';
import {
  MEDIA_SYNC_EVENTS,
  createPendingMediaResolver,
  acquireLocalMediaUrl,
  dispatchMediaSyncEvent
} from '../../web/local-media.js';
import {saveComposerDraft, loadComposerDraft} from '../../web/studio-draft-state.js';
import {savedWorkRows} from '../../web/saved-work.js';

// Real IndexedDB semantics come from fake-indexeddb (a dev-only shim that is not a
// repo dependency). Without it these browserless scenarios are skipped, not faked.
const hasIndexedDb = await import('fake-indexeddb/auto').then(() => true, () => false);
const test = (name, fn) => baseTest(name, {skip: hasIndexedDb ? false : 'fake-indexeddb is not installed'}, fn);

let dbSeq = 0;
const nextDbName = prefix => `${prefix}-${Date.now()}-${++dbSeq}-${Math.random().toString(36).slice(2)}`;

function createMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      const wrapped = opts?.once
        ? event => { this.removeEventListener(type, wrapped); fn(event); }
        : fn;
      wrapped._orig = fn;
      listeners.get(type).add(wrapped);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (!set) return;
      for (const item of set) {
        if (item === fn || item._orig === fn) set.delete(item);
      }
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    }
  };
}

function createMemoryWebStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

function createRealMediaHarness({accountId, dbName = nextDbName('p3-media'), stallUpload = true} = {}) {
  const mediaStore = createBrowserMediaStore({dbName, accountId});
  const neverResolves = () => new Promise(() => {});
  const uploadManager = {
    async acceptMedia(args) {
      return mediaStore.acceptMedia({...args, owner: accountId});
    },
    async enqueue() {
      throw new Error('Unexpected enqueue in acceptMedia path');
    },
    awaitSynced: stallUpload ? neverResolves : async jobId => {
      const job = await mediaStore.getJob(jobId, accountId);
      return job?.outcome || null;
    },
    async retry(jobId) {
      return mediaStore.updateJob(jobId, {status: 'queued', stage: 'local_persisted', lastError: null}, accountId);
    },
    stop() {},
    wake() {}
  };
  const session = createMediaSession({
    userId: accountId,
    store: mediaStore,
    uploadManager,
    playbackOnly: false
  });
  return {mediaStore, session, dbName};
}

function makeFakeVideoFile(name = 'sign.webm', bytes = 'fake-video-bytes') {
  const blob = new Blob([bytes], {type: 'video/webm'});
  blob.name = name;
  return blob;
}

function createFakeServer({initial = {}} = {}) {
  const state = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  const requests = [];
  let stalled = false;
  let stallGate = null;
  let rejectNext = null;
  const transport = {
    async readRevisions() {
      const list = [...state.values()].map(r => ({
        assignment_id: r.assignment_id,
        class_id: r.class_id,
        assignment_version: r.assignment_version,
        student_revision: r.student_revision,
        teacher_revision: r.teacher_revision ?? 0,
        started_at: r.started_at ?? null,
        submitted_at: r.submitted_at ?? null,
        published_at: r.published_at ?? null,
        locked: Boolean(r.locked)
      }));
      list.sync_revision = requests.length;
      return list;
    },
    async readResponse(assignmentId) {
      const row = state.get(assignmentId);
      return row ? structuredClone(row) : null;
    },
    async markStarted({assignment_id, class_id, assignment_version}) {
      const existing = state.get(assignment_id) || {
        assignment_id,
        class_id,
        assignment_version,
        started_at: Date.now(),
        submitted_at: null,
        student_revision: 0,
        locked: false,
        submitted_data: {schemaVersion: 2, comments: []}
      };
      state.set(assignment_id, existing);
      return structuredClone(existing);
    },
    async saveResponse(assignmentId, payload) {
      requests.push({assignmentId, payload: structuredClone(payload)});
      if (stalled) {
        await (stallGate || new Promise(() => {}));
      }
      if (typeof rejectNext === 'function') {
        const err = rejectNext(assignmentId, payload);
        if (err) throw err;
      }
      const cur = state.get(assignmentId) || {
        assignment_id: assignmentId,
        class_id: payload.class_id,
        assignment_version: payload.assignment_version,
        started_at: Date.now(),
        submitted_at: null,
        student_revision: 0,
        last_student_request_id: null,
        locked: false,
        submitted_data: {schemaVersion: 2, comments: []}
      };
      if (cur.last_student_request_id === payload.client_request_id) {
        return structuredClone(cur);
      }
      if (payload.expected_student_revision !== cur.student_revision) {
        throw Object.assign(new Error('Revision mismatch'), {code: 'REVISION_CONFLICT', status: 409});
      }
      const comments = [...(cur.submitted_data?.comments || [])];
      if (payload.patch?.appendComment) comments.push(payload.patch.appendComment);
      if (payload.patch?.updateComment) {
        const idx = comments.findIndex(c => c.id === payload.patch.updateComment.id);
        if (idx >= 0) comments[idx] = payload.patch.updateComment;
        else comments.push(payload.patch.updateComment);
      }
      if (payload.patch?.deleteCommentId) {
        const idx = comments.findIndex(c => c.id === payload.patch.deleteCommentId);
        if (idx >= 0) comments.splice(idx, 1);
      }
      const next = {
        ...cur,
        submitted_at: cur.submitted_at || Date.now(),
        student_revision: cur.student_revision + 1,
        last_student_request_id: payload.client_request_id,
        submitted_data: {schemaVersion: 2, comments}
      };
      state.set(assignmentId, next);
      return structuredClone(next);
    }
  };
  return {
    state,
    requests,
    transport,
    setStalled(val, gate = null) { stalled = val; stallGate = gate; },
    setRejectNext(fn) { rejectNext = fn; }
  };
}

test('1 & 3. Upload indefinitely stalled -> locally visible and playable; written draft remains intact', async () => {
  const accountId = 'student-1';
  const {mediaStore, session} = createRealMediaHarness({accountId, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const events = createMockEventTarget();
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    autoFlush: true
  });
  const storage = {
    user: {id: accountId},
    mediaSession: session,
    studentResponseStore: responseStore,
    records: new Map()
  };
  const selected = {id: 'asgn-1', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};

  // Save an unfinished written draft first.
  const draftStorage = createMemoryWebStorage();
  const targetId = composerDraftTargetId(selected, {purpose: 'submission', parentId: null}, {isTeacher: false});
  saveComposerDraft(draftStorage, accountId, targetId, {
    body: 'My unfinished essay',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'My unfinished essay'}]}]
  });

  // Accept video while upload is indefinitely stalled (awaitSynced never resolves).
  const file = makeFakeVideoFile('take1.webm', 'stalled-upload-video-bytes');
  file.recordingSource = 'camera';
  const accepted = await acceptStudentVideoSubmission({
    file,
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission', parentId: null},
    expectedStudentRevision: 0
  });

  assert.ok(accepted.localRef.startsWith('local:'));
  assert.equal(accepted.receipt.queued, true);
  assert.equal(server.requests.length, 0);

  // Submission is immediately visible in local response store.
  const rec = await responseStore.getResponse('asgn-1');
  assert.equal(rec.pending_patches.length, 1);
  assert.equal(rec.pending_patches[0].patch.appendComment.content.videos[0].assetId, accepted.localRef);

  // Delivery status distinguishes local/syncing from confirmed server delivery.
  const delivery = resolveStudentSubmissionDeliveryState(accepted.comment, {pendingPatches: rec.pending_patches, review: rec.review});
  assert.ok(['local_saved', 'synchronizing'].includes(delivery.state));

  // Immediately playable from local bytes with zero network calls.
  const playback = await acquireLocalMediaUrl(accepted.localRef, {
    session,
    owner: accountId,
    createObjectURL: b => `blob:test/${b.size}`,
    revokeObjectURL: () => {}
  });
  assert.equal(playback.local, true);
  assert.equal(playback.url, `blob:test/${file.size}`);
  playback.release();

  // Unfinished written draft is completely intact.
  const draftAfter = loadComposerDraft(draftStorage, accountId, targetId);
  assert.equal(draftAfter.body, 'My unfinished essay');

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('2. Written submission network stalled & pending attachment defers server sync without blocking local submission', async () => {
  const accountId = 'student-2';
  const {mediaStore, session} = createRealMediaHarness({accountId, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  server.setStalled(true, new Promise(() => {})); // Indefinitely stalled network
  const events = createMockEventTarget();
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    autoFlush: true
  });

  // Written submission resolves locally immediately even when network is stalled.
  const writtenReceipt = await responseStore.submitWritten({
    assignment_id: 'asgn-w1',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'Durable local written work'
  });
  assert.equal(writtenReceipt.queued, true);
  assert.equal(writtenReceipt.local_saved, true);
  const rec1 = await responseStore.getResponse('asgn-w1');
  assert.equal(rec1.pending_patches.length, 1);

  // Pending rich-text attachment defers server dispatch without blocking local submission.
  await mediaStore.saveLocal({
    id: 'attachment:att-1',
    owner: accountId,
    blob: new Blob(['img'], {type: 'image/jpeg'}),
    kind: 'attachment-upload',
    status: 'queued',
    metadata: {attachment: {name: 'pic.jpg'}}
  });
  server.setStalled(false);
  const attReceipt = await responseStore.submitWritten({
    assignment_id: 'asgn-w2',
    class_id: 'cls-1',
    assignment_version: 'v1',
    richText: [{type: 'attachment', id: 'attachment:att-1', name: 'pic.jpg', size: 3}]
  });
  assert.equal(attReceipt.queued, true);
  await responseStore.flushPending('asgn-w2');
  assert.equal(server.requests.filter(r => r.assignmentId === 'asgn-w2').length, 0);

  // Once attachment syncs, submission flushes cleanly.
  await mediaStore.markAttachmentSynced('attachment:att-1', accountId);
  await responseStore.flushPending('asgn-w2');
  assert.equal(server.requests.filter(r => r.assignmentId === 'asgn-w2').length, 1);

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('4 & 6. Upload completes -> automatic canonical reconciliation, completed upload protected from eviction while pending, pin released after ack', async () => {
  const accountId = 'student-4';
  const dbName = nextDbName('p3-pin');
  const {mediaStore, session} = createRealMediaHarness({accountId, dbName, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const events = createMockEventTarget();
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    online: () => false, // Offline initially so submission stays pending after upload completes
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore, records: new Map()};
  const selected = {id: 'asgn-pin', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};

  const accepted = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('pinned.webm', 'important-recording'),
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'},
    expectedStudentRevision: 0
  });

  // Upload completes on the media layer, dropping upload: pin, while submission is still pending.
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-asset-444'}, accountId);

  // Even aggressive allowCompleted:true eviction MUST NOT evict the completed upload while submission is pending!
  const evictedWhilePending = await mediaStore.evictDisposableMedia({owner: accountId, allowCompleted: true});
  assert.equal(evictedWhilePending, 0);
  const blobStillThere = await mediaStore.readBlob(accepted.mediaId, accountId);
  assert.ok(blobStillThere && blobStillThere.size > 0);

  // Simulate reload with online connectivity and live event notification.
  responseStore.close();
  const responseStore2 = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    online: () => true,
    autoFlush: true
  });

  dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {
    accountId,
    jobId: accepted.jobId,
    mediaId: accepted.mediaId,
    assetId: 'r2-asset-444'
  }, events);

  // Wait for async flush triggered by subscription.
  await responseStore2.flushPending('asgn-pin');

  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].payload.patch.appendComment.content.videos[0].assetId, 'r2-asset-444');
  const finalRec = await responseStore2.getResponse('asgn-pin');
  assert.equal(finalRec.pending_patches.length, 0);
  assert.equal(finalRec.server.student_revision, 1);

  // Pin is now released, so completed media is eligible for retention eviction.
  const mediaRow = await mediaStore.getMedia(accepted.mediaId, accountId);
  assert.equal((mediaRow.pins || []).length, 0);

  responseStore2.close();
  session.dispose();
  await mediaStore.close();
});

test('5. Reload before student-response-store write -> submission intent recovered idempotently without duplicates', async () => {
  const accountId = 'student-5';
  const dbName = nextDbName('p3-crash');
  const {mediaStore, session} = createRealMediaHarness({accountId, dbName, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const events = createMockEventTarget();
  const responseStore1 = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore1, records: new Map()};
  const selected = {id: 'asgn-crash', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};

  // Simulate crash right after acceptMedia() and before studentResponseStore write.
  await assert.rejects(
    acceptStudentVideoSubmission({
      file: makeFakeVideoFile('crash.webm', 'crash-bytes'),
      storage,
      userId: accountId,
      selected,
      intent: {purpose: 'submission'},
      ids: {clientRequestId: 'req-crash-1', commentId: 'cmt-crash-1', videoInstanceId: 'vid-crash-1'},
      onBeforeStoreWrite: () => { throw new Error('SIMULATED_RELOAD_CRASH'); }
    }),
    /SIMULATED_RELOAD_CRASH/
  );

  // Confirm response store does not have the patch yet.
  assert.equal(await responseStore1.getResponse('asgn-crash'), null);
  responseStore1.close();

  // New session starts up and runs recover() twice (must be idempotent).
  const responseStore2 = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    eventTarget: events,
    autoFlush: false
  });
  const rec1 = await responseStore2.recover();
  const rec2 = await responseStore2.recover();
  assert.equal(rec1.recovered.recovered, 1);
  assert.equal(rec2.recovered.recovered, 0);

  const restored = await responseStore2.getResponse('asgn-crash');
  assert.equal(restored.pending_patches.length, 1);
  assert.equal(restored.pending_patches[0].client_request_id, 'req-crash-1');
  assert.equal(restored.pending_patches[0].patch.appendComment.id, 'cmt-crash-1');

  responseStore2.close();
  session.dispose();
  await mediaStore.close();
});

test('7. Lost server acknowledgement -> no duplicate submission', async () => {
  const accountId = 'student-7';
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    autoFlush: false
  });

  const q = await store.submitWritten({
    assignment_id: 'asgn-ack',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'Committed but ack lost',
    client_request_id: 'req-lost-ack'
  });

  // Server actually committed the request, but client never saw the HTTP response.
  await server.transport.saveResponse('asgn-ack', {
    class_id: 'cls-1',
    assignment_version: 'v1',
    expected_student_revision: 0,
    client_request_id: q.client_request_id,
    patch: q.patch
  });
  const callsBeforeSync = server.requests.length;

  await store.sync();
  assert.equal(server.requests.length, callsBeforeSync); // No duplicate POST!
  const rec = await store.getResponse('asgn-ack');
  assert.equal(rec.pending_patches.length, 0);
  assert.equal(rec.server.student_revision, 1);
  assert.equal(rec.server.submitted_data.comments.length, 1);

  store.close();
});

test('8. Two queued edits -> correct causal ordering', async () => {
  const accountId = 'student-8';
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    autoFlush: false
  });

  const first = await store.submitWritten({
    assignment_id: 'asgn-causal',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'First edit',
    commentId: 'c1',
    client_request_id: 'req-1'
  });
  const second = await store.submitWritten({
    assignment_id: 'asgn-causal',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'Second edit',
    commentId: 'c2',
    client_request_id: 'req-2'
  });

  assert.equal(first.expected_student_revision, 0);
  assert.equal(first.depends_on_request_id, null);
  assert.equal(second.expected_student_revision, null);
  assert.equal(second.depends_on_request_id, 'req-1');

  await store.flushPending('asgn-causal');
  assert.equal(server.requests.length, 2);
  assert.equal(server.requests[0].payload.client_request_id, 'req-1');
  assert.equal(server.requests[0].payload.expected_student_revision, 0);
  assert.equal(server.requests[1].payload.client_request_id, 'req-2');
  assert.equal(server.requests[1].payload.expected_student_revision, 1);

  store.close();
});

test('9. Concurrent remote edit -> local work preserved in review[] and media pin retained', async () => {
  const accountId = 'student-9';
  const {mediaStore, session} = createRealMediaHarness({accountId, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer({initial: {
    'asgn-conflict': {
      assignment_id: 'asgn-conflict',
      class_id: 'cls-1',
      assignment_version: 'v1',
      started_at: 100,
      submitted_at: 200,
      student_revision: 2,
      last_student_request_id: 'remote-device-req',
      locked: false,
      submitted_data: {schemaVersion: 2, comments: []}
    }
  }});
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: store, records: new Map()};
  const selected = {id: 'asgn-conflict', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};

  const accepted = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('conflict.webm', 'conflict-video'),
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'},
    expectedStudentRevision: 0
  });
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-conflict'}, accountId);

  const syncRes = await store.sync();
  assert.equal(syncRes.rejected.length, 1);
  assert.equal(syncRes.rejected[0].preserved.error.code, 'REVISION_CONFLICT');
  const rec = await store.getResponse('asgn-conflict');
  assert.equal(rec.pending_patches.length, 0);
  assert.equal(rec.review.length, 1);

  // Media pin must remain preserved for review recovery!
  const mediaRow = await mediaStore.getMedia(accepted.mediaId, accountId);
  assert.ok((mediaRow.pins || []).some(p => p.startsWith('student-submission:')));

  store.close();
  session.dispose();
  await mediaStore.close();
});

test('10. Assignment replaced or access revoked -> no unauthorized submission, work preserved in Saved Work', async () => {
  const accountId = 'student-10';
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  server.setRejectNext(() => Object.assign(new Error('Assignment version changed or access revoked.'), {code: 'VERSION_MISMATCH', status: 409}));
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    autoFlush: false
  });

  await store.submitWritten({
    assignment_id: 'asgn-old',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'Work for v1'
  });

  const res = await store.flushPending('asgn-old');
  assert.equal(res.rejected.length, 1);
  assert.equal(server.state.has('asgn-old'), false);

  const records = await store.hydrate();
  const rows = savedWorkRows(accountId, [{id: 'asgn-new', definition_revision: 'v2'}], records, createMemoryWebStorage());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'asgn-old');
  assert.equal(rows[0].body, 'Work for v1');

  store.close();
});

test('11. Terminal upload failure -> resolver distinguishes uploading/failed/unavailable; recoverable media & actionable status', async () => {
  const accountId = 'student-11';
  const {mediaStore, session} = createRealMediaHarness({accountId, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: store, records: new Map()};
  const selected = {id: 'asgn-fail', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};

  // Resolver distinguishes unavailable media storage.
  const unavailableResolver = createPendingMediaResolver({storage: {user: {id: accountId}, mediaSession: null}});
  const unavailRes = await unavailableResolver({content: {richText: [{type: 'attachment', id: 'attachment:a1'}], videos: []}}, {wait: false});
  assert.equal(unavailRes.ready, false);
  assert.equal(unavailRes.status, 'unavailable');

  const accepted = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('fail.webm', 'recoverable-bytes'),
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'},
    expectedStudentRevision: 0
  });

  // Mark job as terminal_failure.
  await mediaStore.updateJob(accepted.jobId, {status: 'failed', stage: 'terminal_failure', lastError: 'Unsupported codec'}, accountId);
  await store.flushPending('asgn-fail');

  const rec = await store.getResponse('asgn-fail');
  assert.equal(rec.pending_patches.length, 1);
  assert.equal(rec.pending_patches[0].sync_state, 'failed');
  assert.match(rec.pending_patches[0].sync_error.message, /Unsupported codec/);

  const delivery = resolveStudentSubmissionDeliveryState(accepted.comment, {pendingPatches: rec.pending_patches, review: rec.review});
  assert.equal(delivery.state, 'failed');
  assert.equal(delivery.label, 'Synchronization failed');

  // Local media bytes remain recoverable.
  const blob = await mediaStore.readBlob(accepted.mediaId, accountId);
  assert.ok(blob && blob.size > 0);

  store.close();
  session.dispose();
  await mediaStore.close();
});

test('12. Account switch -> complete isolation across media and response stores', async () => {
  const dbName = nextDbName('p3-iso');
  const hA = createRealMediaHarness({accountId: 'student-A', dbName, stallUpload: true});
  const hB = createRealMediaHarness({accountId: 'student-B', dbName, stallUpload: true});
  const storeA = createStudentResponseStore({accountId: 'student-A', storage: createMemoryClassStorage(), transport: createFakeServer().transport, mediaSession: hA.session, autoFlush: false});
  const storeB = createStudentResponseStore({accountId: 'student-B', storage: createMemoryClassStorage(), transport: createFakeServer().transport, mediaSession: hB.session, autoFlush: false});

  const acceptedA = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('a.webm', 'secret-a'),
    storage: {user: {id: 'student-A'}, mediaSession: hA.session, studentResponseStore: storeA, records: new Map()},
    userId: 'student-A',
    selected: {id: 'asgn-shared', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'}
  });

  // Account B cannot read A's local video bytes or recover A's intents.
  await assert.rejects(
    acquireLocalMediaUrl(acceptedA.localRef, {session: hB.session, owner: 'student-B'}),
    /unavailable for this account/i
  );
  const recB = await storeB.recover();
  assert.equal(recB.recovered.recovered, 0);
  assert.equal(await storeB.getResponse('asgn-shared'), null);

  storeA.close();
  storeB.close();
  hA.session.dispose();
  hB.session.dispose();
  await hA.mediaStore.close();
  await hB.mediaStore.close();
});

test('13. Multiple assignments pending -> unresolved video on A does not block B', async () => {
  const accountId = 'student-13';
  const {mediaStore, session} = createRealMediaHarness({accountId, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const store = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: store, records: new Map()};

  // Assignment A has an indefinitely stalled video upload.
  await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('stalled-a.webm', 'a-bytes'),
    storage,
    userId: accountId,
    selected: {id: 'asgn-A', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'}
  });
  // Assignment B has a written submission ready to sync.
  await store.submitWritten({
    assignment_id: 'asgn-B',
    class_id: 'cls-1',
    assignment_version: 'v1',
    text: 'Ready now'
  });

  await store.flushPending();
  assert.equal(server.requests.some(r => r.assignmentId === 'asgn-A'), false);
  assert.equal(server.state.has('asgn-B'), true);
  assert.equal((await store.getResponse('asgn-B')).pending_patches.length, 0);
  assert.equal((await store.getResponse('asgn-A')).pending_patches.length, 1);

  store.close();
  session.dispose();
  await mediaStore.close();
});

test('14. Notification missed -> startup reconciliation succeeds directly from IndexedDB', async () => {
  const accountId = 'student-14';
  const dbName = nextDbName('p3-missed');
  const {mediaStore, session} = createRealMediaHarness({accountId, dbName, stallUpload: true});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const store1 = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: store1, records: new Map()};

  const accepted = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('missed.webm', 'missed-bytes'),
    storage,
    userId: accountId,
    selected: {id: 'asgn-missed', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'}
  });
  store1.close();

  // Upload completes while NO listener/store is subscribed (notification missed).
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-missed-999'}, accountId);

  // Fresh store starts up and calls recover() — reconciles canonically from IndexedDB!
  const store2 = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  await store2.recover();

  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].payload.patch.appendComment.content.videos[0].assetId, 'r2-missed-999');
  assert.equal((await store2.getResponse('asgn-missed')).pending_patches.length, 0);

  store2.close();
  session.dispose();
  await mediaStore.close();
});
