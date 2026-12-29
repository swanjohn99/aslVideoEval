import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {createBrowserMediaStore} from '../web/browser-media-store.js';
import {createMediaSession} from '../web/media-session.js';
import {createStudentResponseStore} from '../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../web/classes-data/workspace-store.js';
import {
  acceptStudentVideoSubmission,
  buildStudioRecordOwner
} from '../web/unit-discussion.js';
import {mountSavedWork} from '../web/saved-work.js';
import {validateComment, validateOwner} from '../shared/classes-data/studio-records.js';

let dbSeq = 0;
const nextDbName = prefix => `${prefix}-${Date.now()}-${++dbSeq}-${Math.random().toString(36).slice(2)}`;

function makeFakeVideoFile(name = 'sign.webm', bytes = 'fake-video-bytes') {
  const blob = new Blob([bytes], {type: 'video/webm'});
  blob.name = name;
  return blob;
}

function createTrackedMediaHarness({accountId, dbName = nextDbName('p3-followup')} = {}) {
  const mediaStore = createBrowserMediaStore({dbName, accountId});
  const counts = {saveLocal: 0, acceptMedia: 0};
  const trackedStore = new Proxy(mediaStore, {
    get(target, prop) {
      if (prop === 'saveLocal') {
        return (...args) => {
          counts.saveLocal++;
          return target.saveLocal(...args);
        };
      }
      if (prop === 'acceptMedia') {
        return (...args) => {
          counts.acceptMedia++;
          return target.acceptMedia(...args);
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  const uploadManager = {
    async acceptMedia(args) {
      return trackedStore.acceptMedia({...args, owner: accountId});
    },
    async enqueue() {
      throw new Error('Unexpected enqueue in acceptMedia path');
    },
    awaitSynced: () => new Promise(() => {}),
    stop() {},
    wake() {}
  };
  const session = createMediaSession({
    userId: accountId,
    store: trackedStore,
    uploadManager,
    playbackOnly: false
  });
  return {mediaStore, session, counts, dbName};
}

function createFakeServer({initial = {}, maxAttempts = null} = {}) {
  const state = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  const requests = [];
  const transport = {
    async readRevisions() {
      const list = [...state.values()].map(r => ({
        assignment_id: r.assignment_id,
        class_id: r.class_id,
        assignment_version: r.assignment_version,
        student_revision: r.student_revision,
        teacher_revision: 0,
        started_at: r.started_at ?? null,
        submitted_at: r.submitted_at ?? null,
        published_at: null,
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
        last_student_request_id: null,
        locked: false,
        submitted_data: {schemaVersion: 2, comments: []}
      };
      state.set(assignment_id, existing);
      return structuredClone(existing);
    },
    async saveResponse(assignmentId, payload) {
      requests.push({assignmentId, payload: structuredClone(payload)});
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
      if (payload.patch?.appendComment) {
        if (maxAttempts !== null && payload.patch.appendComment.purpose === 'videoSubmission') {
          const used = comments.filter(c => c.purpose === 'videoSubmission').length;
          if (used >= maxAttempts) {
            throw Object.assign(new Error('Max attempts reached'), {code: 'MAX_ATTEMPTS', status: 409});
          }
        }
        comments.push(payload.patch.appendComment);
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
  return {state, requests, transport};
}

function createMinimalDom() {
  const byId = new Map();
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.parent = null;
      this.hidden = false;
      this.disabled = false;
      this.textContent = '';
      this.value = '';
      this.readOnly = false;
      this.modalOpen = false;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        n.parent = this;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parent = null;
      this.children = [];
      this.append(...nodes);
    }
    remove() {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) this.parent.children.splice(idx, 1);
      this.parent = null;
    }
    showModal() { this.modalOpen = true; }
    select() {}
    querySelector(selector) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
      if (!m) return null;
      const [, attr, expected] = m;
      const queue = [...this.children];
      while (queue.length) {
        const cur = queue.shift();
        const actual = cur.getAttribute(attr);
        if (actual !== null && (expected === undefined || actual === expected)) return cur;
        queue.push(...cur.children);
      }
      return null;
    }
  }
  const button = new Element('button');
  const dialog = new Element('dialog');
  const list = new Element('div');
  list.setAttribute('data-saved-work-list', '');
  dialog.append(list);
  byId.set('saved-work', button);
  byId.set('saved-work-dialog', dialog);
  const document = {
    getElementById: id => byId.get(id) || null,
    createElement: tag => new Element(tag)
  };
  return {document, button, dialog, list};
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

test('1a. Interrupted store write -> retry followed by startup recovery produces one submission, one job, one comment, one attempt', async () => {
  const accountId = 'student-retry-recover';
  const {mediaStore, session, counts} = createTrackedMediaHarness({accountId});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer({maxAttempts: 1});
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore, records: new Map()};
  const selected = {id: 'asgn-rr', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};
  const file = makeFakeVideoFile('take-rr.webm', 'retry-then-recover-bytes');
  let firstSnapshot = null;

  await assert.rejects(
    acceptStudentVideoSubmission({
      file,
      storage,
      userId: accountId,
      selected,
      intent: {purpose: 'submission'},
      onBeforeStoreWrite: snap => {
        firstSnapshot = snap;
        throw new Error('STORE_WRITE_INTERRUPTED');
      }
    }),
    /STORE_WRITE_INTERRUPTED/
  );

  // User retries the same operation (same file, no explicit IDs).
  const retried = await acceptStudentVideoSubmission({
    file,
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'}
  });

  assert.equal(retried.clientRequestId, firstSnapshot.clientRequestId);
  assert.equal(retried.comment.id, firstSnapshot.comment.id);
  assert.equal(retried.comment.content.videos[0].instanceId, firstSnapshot.comment.content.videos[0].instanceId);
  assert.equal(retried.mediaId, firstSnapshot.mediaId);
  assert.equal(retried.jobId, firstSnapshot.jobId);
  assert.equal(counts.saveLocal, 1);
  assert.equal(counts.acceptMedia, 1);

  // Startup recovery runs afterward and must not create a duplicate.
  const rec = await responseStore.recover();
  assert.equal(rec.recovered.recovered, 0);

  // Complete upload and flush to server (maxAttempts: 1).
  await mediaStore.completeJob(retried.jobId, {asset_id: 'r2-rr-1'}, accountId);
  await responseStore.flushPending('asgn-rr');

  const jobs = await mediaStore.listJobs(accountId);
  assert.equal(jobs.length, 1);
  assert.equal(server.requests.length, 1);
  const serverRow = server.state.get('asgn-rr');
  assert.equal(serverRow.submitted_data.comments.length, 1);
  assert.equal(serverRow.submitted_data.comments.filter(c => c.purpose === 'videoSubmission').length, 1);

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('1b. Interrupted store write -> startup recovery followed by retry produces one submission, one job, one comment, one attempt', async () => {
  const accountId = 'student-recover-retry';
  const {mediaStore, session, counts} = createTrackedMediaHarness({accountId});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer({maxAttempts: 1});
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore, records: new Map()};
  const selected = {id: 'asgn-rcr', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};
  const file = makeFakeVideoFile('take-rcr.webm', 'recover-then-retry-bytes');
  let firstSnapshot = null;

  await assert.rejects(
    acceptStudentVideoSubmission({
      file,
      storage,
      userId: accountId,
      selected,
      intent: {purpose: 'submission'},
      onBeforeStoreWrite: snap => {
        firstSnapshot = snap;
        throw new Error('STORE_WRITE_INTERRUPTED');
      }
    }),
    /STORE_WRITE_INTERRUPTED/
  );

  // Startup recovery runs BEFORE the user retries, and even completes sync to server.
  await mediaStore.completeJob(firstSnapshot.jobId, {asset_id: 'r2-rcr-1'}, accountId);
  const recovered = await responseStore.recover();
  assert.equal(recovered.recovered.recovered, 1);
  assert.equal(server.requests.length, 1);

  // User now clicks retry on the same file.
  const retried = await acceptStudentVideoSubmission({
    file,
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'}
  });

  assert.equal(retried.clientRequestId, firstSnapshot.clientRequestId);
  assert.equal(retried.comment.id, firstSnapshot.comment.id);
  assert.equal(retried.comment.content.videos[0].instanceId, firstSnapshot.comment.content.videos[0].instanceId);
  assert.equal(retried.mediaId, firstSnapshot.mediaId);
  assert.equal(retried.jobId, firstSnapshot.jobId);
  assert.equal(counts.saveLocal, 1);
  assert.equal(counts.acceptMedia, 1);

  await responseStore.flushPending('asgn-rcr');
  const jobs = await mediaStore.listJobs(accountId);
  assert.equal(jobs.length, 1);
  assert.equal(server.requests.length, 1);
  const localRec = await responseStore.getResponse('asgn-rcr');
  assert.equal(localRec.pending_patches.length, 0);
  const serverRow = server.state.get('asgn-rcr');
  assert.equal(serverRow.submitted_data.comments.length, 1);
  assert.equal(serverRow.submitted_data.comments.filter(c => c.purpose === 'videoSubmission').length, 1);

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('1c. Repeated retries preserve original identity across every attempt; deliberately accepting a new video is distinct', async () => {
  const accountId = 'student-repeat-retry';
  const {mediaStore, session, counts} = createTrackedMediaHarness({accountId});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore, records: new Map()};
  const selected = {id: 'asgn-rep', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1'};
  const file1 = makeFakeVideoFile('take1.webm', 'first-video-bytes');
  const observed = [];

  for (let attempt = 1; attempt <= 3; attempt++) {
    await assert.rejects(
      acceptStudentVideoSubmission({
        file: file1,
        storage,
        userId: accountId,
        selected,
        intent: {purpose: 'submission'},
        onBeforeStoreWrite: snap => {
          observed.push(snap);
          throw new Error(`STORE_FAIL_${attempt}`);
        }
      }),
      new RegExp(`STORE_FAIL_${attempt}`)
    );
  }

  const final1 = await acceptStudentVideoSubmission({
    file: file1,
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'}
  });

  for (const snap of observed) {
    assert.equal(snap.clientRequestId, final1.clientRequestId);
    assert.equal(snap.comment.id, final1.comment.id);
    assert.equal(snap.comment.content.videos[0].instanceId, final1.comment.content.videos[0].instanceId);
    assert.equal(snap.mediaId, final1.mediaId);
    assert.equal(snap.jobId, final1.jobId);
  }
  assert.equal(counts.saveLocal, 1);
  assert.equal(counts.acceptMedia, 1);
  assert.equal((await mediaStore.listJobs(accountId)).length, 1);
  assert.equal((await responseStore.getResponse('asgn-rep')).pending_patches.length, 1);

  // Deliberately accepting a new video creates a distinct operation.
  const file2 = makeFakeVideoFile('take2.webm', 'second-distinct-video-bytes');
  const second = await acceptStudentVideoSubmission({
    file: file2,
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'}
  });

  assert.notEqual(second.clientRequestId, final1.clientRequestId);
  assert.notEqual(second.comment.id, final1.comment.id);
  assert.notEqual(second.comment.content.videos[0].instanceId, final1.comment.content.videos[0].instanceId);
  assert.notEqual(second.mediaId, final1.mediaId);
  assert.notEqual(second.jobId, final1.jobId);
  assert.equal((await mediaStore.listJobs(accountId)).length, 2);
  assert.equal((await responseStore.getResponse('asgn-rep')).pending_patches.length, 2);

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('3. Canonical video comment owner and locally pending record schema validation', async () => {
  const accountId = 'student-schema';
  const {mediaStore, session} = createTrackedMediaHarness({accountId});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer();
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {user: {id: accountId}, mediaSession: session, studentResponseStore: responseStore, records: new Map()};
  const selected = {id: 'asgn-schema', class_id: 'cls-42', is_assignment: true, definition_revision: 'v1'};
  const expectedOwner = {scope: 'class', classId: 'cls-42', itemId: 'asgn-schema', studentId: accountId};

  assert.deepEqual(validateOwner(buildStudioRecordOwner(selected, accountId)), expectedOwner);

  const videoRes = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('canon.webm', 'canonical-video-bytes'),
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'}
  });

  assert.deepEqual(videoRes.comment.owner, expectedOwner);
  assert.equal('itemType' in videoRes.comment.owner, false);
  const validatedVideo = validateComment(videoRes.comment, {expectedOwner, allowedPurposes: ['videoSubmission']});
  assert.equal(validatedVideo.id, videoRes.comment.id);

  // Locally pending studentTimedComment also conforms to canonical schema.
  const timedRes = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('timed.webm', 'timed-comment-bytes'),
    storage,
    userId: accountId,
    selected,
    intent: {
      purpose: 'studentTimedComment',
      parentId: videoRes.comment.id,
      videoInstanceId: videoRes.comment.content.videos[0].instanceId
    },
    capturedMs: 1500
  });
  const validatedTimed = validateComment(timedRes.comment, {expectedOwner, allowedPurposes: ['studentTimedComment']});
  assert.equal(validatedTimed.timestampMs, 1500);

  // Locally pending written submission also conforms to canonical schema.
  const writtenReceipt = await responseStore.submitWritten({
    assignment_id: 'asgn-schema',
    class_id: 'cls-42',
    assignment_version: 'v1',
    text: 'Canonical written submission'
  });
  const validatedWritten = validateComment(writtenReceipt.patch.appendComment, {
    expectedOwner,
    allowedPurposes: ['writtenSubmission']
  });
  assert.equal(validatedWritten.owner.scope, 'class');

  // Every locally pending patch comment in storage validates canonically.
  const pendingRec = await responseStore.getResponse('asgn-schema');
  assert.equal(pendingRec.pending_patches.length, 3);
  for (const patchItem of pendingRec.pending_patches) {
    validateComment(patchItem.patch.appendComment, {expectedOwner});
  }

  responseStore.close();
  session.dispose();
  await mediaStore.close();
});

test('5. Explicit discard through Saved Work interface releases media pin only after deliberate confirmation', async () => {
  const accountId = 'student-discard';
  const {mediaStore, session} = createTrackedMediaHarness({accountId});
  const responseStorage = createMemoryClassStorage();
  const server = createFakeServer({
    initial: {
      'asgn-disc': {
        assignment_id: 'asgn-disc',
        class_id: 'cls-1',
        assignment_version: 'v1',
        started_at: 100,
        submitted_at: 200,
        student_revision: 2,
        last_student_request_id: 'other-device-req',
        locked: false,
        submitted_data: {schemaVersion: 2, comments: []}
      }
    }
  });
  const responseStore = createStudentResponseStore({
    accountId,
    storage: responseStorage,
    transport: server.transport,
    mediaSession: session,
    autoFlush: false
  });
  const storage = {
    user: {id: accountId},
    view: 'participating',
    mediaSession: session,
    studentResponseStore: responseStore,
    records: new Map()
  };
  const selected = {id: 'asgn-disc', class_id: 'cls-1', is_assignment: true, definition_revision: 'v1', title: 'Disc Assignment'};

  const accepted = await acceptStudentVideoSubmission({
    file: makeFakeVideoFile('preserve.webm', 'preserved-until-discard'),
    storage,
    userId: accountId,
    selected,
    intent: {purpose: 'submission'},
    expectedStudentRevision: 0
  });
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-disc-1'}, accountId);
  await responseStore.sync();

  // Preserved in review[] with media pin intact and protected from eviction.
  const beforeRec = await responseStore.getResponse('asgn-disc');
  assert.equal(beforeRec.review.length, 1);
  assert.equal(await mediaStore.evictDisposableMedia({owner: accountId, allowCompleted: true}), 0);

  // Mount the actual Saved Work interface.
  const prevDoc = globalThis.document;
  const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevConfirm = globalThis.confirm;
  const {document, button, list} = createMinimalDom();
  let confirmResult = false;
  globalThis.document = document;
  Object.defineProperty(globalThis, 'localStorage', {value: createMemoryWebStorage(), configurable: true, writable: true});
  globalThis.confirm = () => confirmResult;

  try {
    mountSavedWork({
      storage,
      accountId,
      classes: () => [{units: [{assignments: [selected]}]}],
      currentAssignment: () => selected,
      notify: () => {}
    });

    await button.onclick();
    const discardBtn = list.querySelector('[data-saved-work-discard]');
    assert.ok(discardBtn, 'Expected Discard saved work button in Saved Work dialog');

    // Cancelling confirmation preserves work and media pin.
    confirmResult = false;
    await discardBtn.onclick();
    assert.equal((await responseStore.getResponse('asgn-disc')).review.length, 1);
    const mediaStillPinned = await mediaStore.getMedia(accepted.mediaId, accountId);
    assert.ok((mediaStillPinned.pins || []).some(p => p.startsWith('student-submission:')));

    // Deliberate confirmation discards preserved work and releases the media pin.
    confirmResult = true;
    await discardBtn.onclick();
    assert.equal((await responseStore.getResponse('asgn-disc')).review.length, 0);
    const mediaAfterDiscard = await mediaStore.getMedia(accepted.mediaId, accountId);
    assert.equal((mediaAfterDiscard.pins || []).length, 0);

    // Completed media is now eligible for retention eviction.
    const evictedBytes = await mediaStore.evictDisposableMedia({owner: accountId, allowCompleted: true});
    assert.ok(evictedBytes > 0);
    assert.equal(await mediaStore.readBlob(accepted.mediaId, accountId), null);
  } finally {
    globalThis.document = prevDoc;
    if (prevLocalStorageDesc) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDesc);
    else delete globalThis.localStorage;
    globalThis.confirm = prevConfirm;
    responseStore.close();
    session.dispose();
    await mediaStore.close();
  }
});
