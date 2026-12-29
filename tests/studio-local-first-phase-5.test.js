import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../web/browser-media-store.js';
import {createIndexedClassStorage} from '../web/classes-data/workspace-store.js';
import {
  createTeacherFeedbackStore,
  createReviewDraftStore,
  feedbackDocument,
  resolveTeacherFeedbackDeliveryState
} from '../web/teacher-feedback-controller.js';
import {
  acceptTeacherGeneralFeedbackVideo,
  acceptTeacherTimedFeedbackVideo,
  buildStudioRecordOwner
} from '../web/unit-discussion.js';
import {
  readLocalMediaBlob,
  dispatchMediaSyncEvent,
  MEDIA_SYNC_EVENTS
} from '../web/local-media.js';
import {saveComposerDraft, loadComposerDraft} from '../web/studio-draft-state.js';
import {savedWorkRows} from '../web/saved-work.js';
import {createRichTextParagraph} from '../shared/classes-data/studio-records.js';
import {
  saveStudentResponse,
  saveTeacherFeedback,
  loadTeacherStudentResponse,
  loadStudentResponse
} from '../cloudflare/response-comment-blobs.js';

const m0127 = await readFile(new URL('../migrations-personal/0127_class_blobs.sql', import.meta.url), 'utf8');
const m0128 = await readFile(new URL('../migrations-personal/0128_class_blob_invitations.sql', import.meta.url), 'utf8');
const m0129 = await readFile(new URL('../migrations-personal/0129_class_blob_assets.sql', import.meta.url), 'utf8');
const m0130 = await readFile(new URL('../migrations-personal/0130_response_and_comment_blobs.sql', import.meta.url), 'utf8');
const m0137 = await readFile(new URL('../migrations-personal/0137_student_thread_reviews.sql', import.meta.url), 'utf8');
const m0131 = await readFile(new URL('../migrations-personal/0131_assignment_activity_index.sql', import.meta.url), 'utf8');
const m0133 = await readFile(new URL('../migrations-personal/0133_class_assignment_activity.sql', import.meta.url), 'utf8');
const m0136 = await readFile(new URL('../migrations-personal/0136_d1_read_efficiency_followup.sql', import.meta.url), 'utf8');
const m0140 = await readFile(new URL('../migrations-personal/0140_student_visible_feedback_revision.sql', import.meta.url), 'utf8');
const m0141 = await readFile(new URL('../migrations-personal/0141_studio_comment_attachments.sql', import.meta.url), 'utf8');
const mAccess = await readFile(new URL('../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql', import.meta.url), 'utf8');

async function gzipJsonBytes(value) {
  const stream = new Blob([new TextEncoder().encode(JSON.stringify(value))]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function wrapSqliteAsD1(sqlite) {
  const prepare = sql => {
    const stmt = sqlite.prepare(sql);
    const makeBound = params => ({
      async first() { return stmt.get(...params) ?? null; },
      async all() { return {results: stmt.all(...params)}; },
      async run() {
        const res = stmt.run(...params);
        return {meta: {changes: res.changes}};
      }
    });
    return {
      bind(...params) { return makeBound(params); },
      first() { return makeBound([]).first(); },
      all() { return makeBound([]).all(); },
      run() { return makeBound([]).run(); }
    };
  };
  return {
    prepare,
    async batch(statements) {
      const results = [];
      for (const s of statements) results.push(await s.run());
      return results;
    }
  };
}

async function setupServerDb(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(m0127);
  sqlite.exec(m0128);
  sqlite.exec(m0129);
  sqlite.exec(m0130);
  sqlite.exec(m0137);
  sqlite.exec(m0131);
  sqlite.exec(m0133);
  sqlite.exec('CREATE TABLE assets(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)');
  sqlite.exec('CREATE TABLE rich_text_attachments(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, filename TEXT, size INTEGER, ready INTEGER)');
  sqlite.exec(m0136);
  sqlite.exec(m0140);
  sqlite.exec(m0141);
  sqlite.exec(mAccess);
  sqlite.exec('CREATE TABLE users (id TEXT PRIMARY KEY, display_name TEXT NOT NULL);');
  sqlite.prepare('INSERT INTO users(id, display_name) VALUES(?, ?)').run('teacher-1', 'Prof Rivera');
  sqlite.prepare('INSERT INTO users(id, display_name) VALUES(?, ?)').run('student-a', 'Alice');
  sqlite.prepare('INSERT INTO users(id, display_name) VALUES(?, ?)').run('student-b', 'Bob');
  sqlite.prepare('INSERT INTO assets(id, owner_id) VALUES(?, ?)').run('student-vid-a', 'student-a');
  sqlite.prepare('INSERT INTO assets(id, owner_id) VALUES(?, ?)').run('student-vid-b', 'student-b');

  const classDoc = {
    id: 'c1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: 1000,
    ends_at: null,
    timezone: 'UTC',
    deadline_time: '23:59',
    units: [{
      id: 'u1',
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: 1000,
      ends_at: null,
      items: [{
        id: 'a1',
        type: 'assignment',
        title: 'Assignment 1',
        publication_state: 'published',
        starts_at: 1000,
        ends_at: null,
        definition_revision: 'v1'
      }]
    }]
  };
  const bytes = await gzipJsonBytes(classDoc);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id, teacher_id, active, teacher_revision, student_revision, last_save_id, teacher_data, student_data, marked_for_deletion, updated_at)
    VALUES('c1', 'teacher-1', 1, 1, 1, 's1', ?, ?, 0, 1000)
  `).run(bytes, bytes);
  sqlite.prepare("INSERT INTO class_blob_memberships(id, class_id, email, user_id, created_at) VALUES('m1', 'c1', 'a@example.edu', 'student-a', 1000)").run();
  sqlite.prepare("INSERT INTO class_blob_memberships(id, class_id, email, user_id, created_at) VALUES('m2', 'c1', 'b@example.edu', 'student-b', 1000)").run();

  const db = wrapSqliteAsD1(sqlite);
  for (const [sid, subId, vidInst, vidAsset] of [
    ['student-a', 'sub-a', 'svid-a', 'student-vid-a'],
    ['student-b', 'sub-b', 'svid-b', 'student-vid-b']
  ]) {
    await saveStudentResponse(db, sid, 'a1', {
      class_id: 'c1',
      assignment_version: 'v1',
      expected_student_revision: 0,
      client_request_id: `sub-req-${sid}`,
      patch: {
        appendComment: {
          id: subId,
          owner: {scope: 'class', classId: 'c1', itemId: 'a1', studentId: sid},
          authorId: sid,
          authorRole: 'student',
          purpose: 'videoSubmission',
          content: {richText: [], videos: [{instanceId: vidInst, assetId: vidAsset}]},
          status: 'published',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: 2000,
          updatedAt: 2000
        }
      }
    }, 2000);
  }

  return {sqlite, db};
}

function makeFakeSession(mediaStore, userId) {
  const listeners = new Set();
  return {
    userId: String(userId),
    ready: Promise.resolve(),
    store: mediaStore,
    async saveLocal({blob, kind = 'upload', context = {}}) {
      return mediaStore.saveLocal({blob, owner: userId, kind, metadata: context});
    },
    async acceptMedia(args) {
      return mediaStore.acceptMedia({...args, owner: userId});
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emitJobs(jobs) {
      for (const fn of listeners) fn({userId: String(userId), jobs});
    }
  };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

function makeGeneralFeedback({id, studentId = 'student-a', parentId = 'sub-a', text = 'Great signing!', status = 'draft', now = 3000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'a1'}, studentId),
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'generalFeedback',
    content: {richText: createRichTextParagraph(text), videos: []},
    status,
    parentId,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function makeTimedFeedback({id, studentId = 'student-a', videoInstanceId = 'svid-a', timestampMs = 1500, text = '', privateNote = null, status = 'draft', now = 3000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'a1'}, studentId),
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'timedFeedback',
    videoInstanceId,
    timestampMs,
    content: {richText: text ? createRichTextParagraph(text) : [], videos: []},
    status,
    ...(privateNote ? {privateNote} : {}),
    createdAt: now,
    updatedAt: now
  };
}

function makeIdbStorage(idb, accountId, fixture) {
  return createIndexedClassStorage(
    {environment: 'teacher-feedback', origin: 'https://app.test', accountId, fixture, schema: 1},
    idb
  );
}

test('1. Immediate local video acceptance (general & timed) while upload/server stalled: stays draft, playable locally, preserves written draft & private note, domain pin protected', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p5-t1-media', accountId: 'teacher-1'});
  const session = makeFakeSession(mediaStore, 'teacher-1');
  const storage = {mediaSession: session, records: new Map()};
  const draftStorage = makeMemoryStorage();
  const serverCalls = [];

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t1'),
    legacyStorage: makeMemoryStorage(),
    mediaStorage: storage,
    mediaSession: session,
    sendFeedback: async (identity, payload) => {
      serverCalls.push({identity, payload});
      return new Promise(() => {}); // Indefinitely stalled network
    }
  });
  t.after(() => feedbackStore.close());

  // Unfinished written general feedback draft in studio-draft-state.js
  saveComposerDraft(draftStorage, 'teacher-1', 'c1:a1:teacher:generalFeedback:student-a:sub-a:', {
    rich_text: createRichTextParagraph('Unfinished written feedback'),
    body: 'Unfinished written feedback'
  });

  const selected = {class_id: 'c1', id: 'a1', is_assignment: true};
  const generalFile = new File([new Uint8Array([1, 2, 3, 4, 5])], 'general-fb.webm', {type: 'video/webm'});
  const generalAccepted = await acceptTeacherGeneralFeedbackVideo({
    file: generalFile,
    storage,
    feedbackStore,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    parentId: 'sub-a',
    expectedTeacherRevision: 0
  });

  assert.equal(generalAccepted.comment.status, 'draft', 'accepting general feedback video must NOT auto-publish');
  assert.ok(generalAccepted.localRef.startsWith('local:'));
  // Playable immediately from local bytes with zero network calls
  const genBlob = await readLocalMediaBlob(generalAccepted.localRef, {session, owner: 'teacher-1'});
  assert.equal(genBlob.size, 5);
  // Unfinished written draft remains intact
  const keptDraft = loadComposerDraft(draftStorage, 'teacher-1', 'c1:a1:teacher:generalFeedback:student-a:sub-a:');
  assert.equal(keptDraft?.body, 'Unfinished written feedback');

  // Timed feedback video acceptance preserves written feedback & privateNote and stays draft
  const timedBase = makeTimedFeedback({
    id: 'tf-1',
    text: 'Watch handshape here',
    privateNote: 'Internal rubric note 4/5',
    status: 'draft'
  });
  const timedFile = new File([new Uint8Array([9, 8, 7, 6])], 'timed-fb.webm', {type: 'video/webm'});
  const timedAccepted = await acceptTeacherTimedFeedbackVideo({
    file: timedFile,
    storage,
    feedbackStore,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    annotation: timedBase,
    expectedTeacherRevision: 0
  });

  assert.equal(timedAccepted.annotation.status, 'draft', 'accepting timed feedback video must NOT auto-publish');
  assert.equal(timedAccepted.annotation.privateNote, 'Internal rubric note 4/5');
  assert.equal(timedAccepted.annotation.content.richText.length, 1);
  assert.equal(timedAccepted.annotation.content.videos[0].assetId, timedAccepted.localRef);
  const timedBlob = await readLocalMediaBlob(timedAccepted.localRef, {session, owner: 'teacher-1'});
  assert.equal(timedBlob.size, 4);

  // Domain pin protects media from eviction even if upload completes before domain ack
  const genMedia = await mediaStore.getMedia(generalAccepted.mediaId, 'teacher-1');
  assert.ok(genMedia.pins.some(p => isProtectedDomainPin(p) && p.startsWith(DOMAIN_MEDIA_PIN_PREFIX)));
  await mediaStore.completeJob(generalAccepted.jobId, {asset_id: 'r2-gen-1'}, 'teacher-1');
  await mediaStore.evictDisposableMedia({allowCompleted: true, owner: 'teacher-1'});
  assert.ok(await mediaStore.readBlob(generalAccepted.mediaId, 'teacher-1'), 'domain pin must retain local bytes until ack');

  // Projected state renders both immediately and distinguishes local save from server-confirmed publication
  const state = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(state.projected.comments.length, 1);
  assert.equal(state.projected.annotations.length, 1);
  assert.equal(state.locked, false, 'student lock must not be set before server confirmation');
  const delivery = resolveTeacherFeedbackDeliveryState(state.projected.comments[0], {
    pendingOps: state.pending_ops,
    review: state.review,
    serverDoc: state.serverDoc
  });
  assert.equal(delivery.serverConfirmedPublished, false);
  assert.ok(['local_saved', 'synchronizing'].includes(delivery.state));
});

test('2. Real D1 saveTeacherFeedback: draft save locks student & stays private; explicit publish releases only intended ID; privateNote isolated; editing published preserves publication', async t => {
  const {db, sqlite} = await setupServerDb(t);
  const idb = new IDBFactory();
  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t2'),
    legacyStorage: makeMemoryStorage(),
    autoFlush: false,
    sendFeedback: async (identity, payload) => saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, 4000)
  });
  t.after(() => feedbackStore.close());

  // 1. Save draft general feedback + draft timed feedback with privateNote
  const gfDraft = makeGeneralFeedback({id: 'gf-1', text: 'Draft general feedback', status: 'draft'});
  const tfPrivateOnly = makeTimedFeedback({id: 'tf-priv', text: '', privateNote: 'Teacher-only note', status: 'draft'});
  const tfPublicAndPrivate = makeTimedFeedback({id: 'tf-pub', text: 'Great facial expression', privateNote: 'Secret rubric', status: 'draft'});

  await feedbackStore.upsertGeneralFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', comment: gfDraft, publish: false});
  await feedbackStore.upsertTimedFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', annotation: tfPrivateOnly, publish: false});
  await feedbackStore.upsertTimedFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', annotation: tfPublicAndPrivate, publish: false});

  // Before flush: student is NOT locked on server
  let studentView = await loadStudentResponse(db, 'student-a', 'a1');
  assert.equal(studentView.locked, false);

  // Publishing private-note-only annotation must fail before queueing
  await assert.rejects(
    feedbackStore.publishFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', publishIds: ['tf-priv']}),
    /Add public feedback before publishing/
  );

  // Flush drafts to server
  const res1 = await feedbackStore.flushPending('a1', 'student-a');
  assert.equal(res1.flushed, true);
  assert.equal(res1.rejected.length, 0);

  // Server confirms lock, drafts remain private, student sees nothing
  studentView = await loadStudentResponse(db, 'student-a', 'a1');
  assert.equal(studentView.locked, true, 'nonempty server-saved draft triggers student editing lock');
  assert.equal(studentView.published_feedback_data, null, 'draft feedback must remain private');

  // 2. Explicitly publish ONLY tf-pub (gf-1 and tf-priv must stay draft/private)
  await feedbackStore.publishFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', publishIds: ['tf-pub']});
  await feedbackStore.flushPending('a1', 'student-a');

  studentView = await loadStudentResponse(db, 'student-a', 'a1');
  assert.equal(studentView.published_feedback_data.comments.length, 0, 'unpublished general feedback must stay private');
  assert.equal(studentView.published_feedback_data.annotations.length, 1);
  assert.equal(studentView.published_feedback_data.annotations[0].id, 'tf-pub');
  assert.equal(studentView.published_feedback_data.annotations[0].privateNote, undefined, 'privateNote must never be exposed to students');

  // Delivery state distinguishes server-confirmed published vs draft
  const stAfterPub = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(
    resolveTeacherFeedbackDeliveryState(stAfterPub.projected.annotations.find(a => a.id === 'tf-pub'), {
      pendingOps: stAfterPub.pending_ops, review: stAfterPub.review, serverDoc: stAfterPub.serverDoc
    }).serverConfirmedPublished,
    true
  );
  assert.equal(
    resolveTeacherFeedbackDeliveryState(stAfterPub.projected.comments[0], {
      pendingOps: stAfterPub.pending_ops, review: stAfterPub.review, serverDoc: stAfterPub.serverDoc
    }).state,
    'saved_draft'
  );

  // 3. Edit already-published tf-pub -> preserves published status & updates student view while gf-1 stays draft
  const editedPub = {...stAfterPub.projected.annotations.find(a => a.id === 'tf-pub'), content: {richText: createRichTextParagraph('Updated public feedback'), videos: []}};
  await feedbackStore.upsertTimedFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', annotation: editedPub, publish: false});
  await feedbackStore.flushPending('a1', 'student-a');

  studentView = await loadStudentResponse(db, 'student-a', 'a1');
  assert.equal(studentView.published_feedback_data.annotations[0].content.richText[0].children[0].text, 'Updated public feedback');
  assert.equal(studentView.published_feedback_data.comments.length, 0);
  // Ensure teacher still has privateNote on server
  const teacherRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.equal(teacherRow.teacher_feedback_data.annotations.find(a => a.id === 'tf-pub').privateNote, 'Secret rubric');
  assert.ok(sqlite);
});

test('3. Publication ordering with pending video upload, missed-notification recovery, and pin release', async t => {
  const {db, sqlite} = await setupServerDb(t);
  sqlite.prepare('INSERT INTO assets(id, owner_id) VALUES(?, ?)').run('r2-fb-vid-1', 'teacher-1');
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p5-t3-media', accountId: 'teacher-1'});
  const session = makeFakeSession(mediaStore, 'teacher-1');
  const storage = {mediaSession: session, records: new Map()};
  const eventTarget = new EventTarget();

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t3'),
    legacyStorage: makeMemoryStorage(),
    mediaStorage: storage,
    mediaSession: session,
    eventTarget,
    autoFlush: false,
    sendFeedback: async (identity, payload) => saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, Date.now())
  });
  t.after(() => feedbackStore.close());

  const selected = {class_id: 'c1', id: 'a1', is_assignment: true};
  const file = new File([new Uint8Array([1, 2, 3])], 'clip.webm', {type: 'video/webm'});
  const accepted = await acceptTeacherGeneralFeedbackVideo({
    file,
    storage,
    feedbackStore,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    parentId: 'sub-a',
    expectedTeacherRevision: 0
  });

  // Queue explicit publish right after draft video acceptance (causal dependency!)
  const pubRes = await feedbackStore.publishFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    publishIds: [accepted.comment.id]
  });
  assert.equal(pubRes.depends_on_request_id, accepted.clientRequestId);
  assert.equal(pubRes.expected_teacher_revision, null);

  // Flush while video still uploading -> neither op dispatches, delivery shows pending publish (not confirmed)
  await feedbackStore.flushPending('a1', 'student-a');
  let st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(st.pending_ops.length, 2);
  const del = resolveTeacherFeedbackDeliveryState(st.projected.comments[0], {
    pendingOps: st.pending_ops, review: st.review, serverDoc: st.serverDoc
  });
  assert.equal(del.serverConfirmedPublished, false);
  assert.match(del.label, /Pending publish|Publishing/);

  // Complete upload in IndexedDB WITHOUT emitting live notification (missed notification scenario)
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-fb-vid-1'}, 'teacher-1');
  // Startup recover() reconciles directly from IndexedDB and flushes both ops in causal order
  await feedbackStore.recover();

  st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.deepEqual(st.review, []);
  assert.equal(st.pending_ops.length, 0);
  assert.equal(st.teacherRevision, 2);
  assert.equal(st.serverDoc.comments[0].content.videos[0].assetId, 'r2-fb-vid-1');
  assert.equal(st.serverDoc.comments[0].status, 'published');

  // Domain pin released after server acknowledgement
  const mediaRec = await mediaStore.getMedia(accepted.mediaId, 'teacher-1');
  assert.equal(mediaRec.pins.some(isProtectedDomainPin), false);
  // Also verify live event path doesn't error
  dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {accountId: 'teacher-1', jobId: accepted.jobId}, eventTarget);
});

test('4. Interrupted acceptance, retry idempotency, and startup intent recovery produce zero duplicates', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p5-t4-media', accountId: 'teacher-1'});
  const session = makeFakeSession(mediaStore, 'teacher-1');
  const storage = {mediaSession: session, records: new Map()};
  const dbStorage = makeIdbStorage(idb, 'teacher-1', 'p5-t4');

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: dbStorage,
    legacyStorage: makeMemoryStorage(),
    mediaStorage: storage,
    mediaSession: session,
    autoFlush: false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => feedbackStore.close());

  const selected = {class_id: 'c1', id: 'a1', is_assignment: true};
  const file = new File([new Uint8Array([4, 5, 6])], 'fb-crash.webm', {type: 'video/webm'});

  // Simulate crash after acceptMedia before store write
  await assert.rejects(
    acceptTeacherGeneralFeedbackVideo({
      file,
      storage,
      feedbackStore,
      userId: 'teacher-1',
      selected,
      studentId: 'student-a',
      parentId: 'sub-a',
      onBeforeStoreWrite: () => { throw new Error('Simulated crash before IDB write'); }
    }),
    /Simulated crash/
  );

  // Startup recovery restores the orphaned teacher-feedback intent into IndexedDB
  const rec = await feedbackStore.recover();
  assert.equal(rec.recovered.recovered, 1);

  // Retrying the same File object reuses the exact same identity and deduplicates cleanly
  const retry = await acceptTeacherGeneralFeedbackVideo({
    file,
    storage,
    feedbackStore,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    parentId: 'sub-a'
  });
  assert.equal(retry.receipt.deduped, true);

  const st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(st.pending_ops.length, 1, 'must produce exactly one queued op');
  assert.equal(st.projected.comments.length, 1, 'must produce exactly one comment');
  const jobs = await mediaStore.listJobs('teacher-1');
  assert.equal(jobs.length, 1, 'must produce exactly one upload job');
});

test('5. Lost server acknowledgement advances queue without duplicate and unlocks dependent op', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  let dropFirstAck = true;

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t5'),
    legacyStorage: makeMemoryStorage(),
    autoFlush: false,
    sendFeedback: async (identity, payload) => {
      const receipt = await saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, 6000);
      if (dropFirstAck) {
        dropFirstAck = false;
        throw new TypeError('Failed to fetch (lost acknowledgement)');
      }
      return receipt;
    }
  });
  t.after(() => feedbackStore.close());

  const c1 = makeGeneralFeedback({id: 'gf-lost-1', text: 'First draft'});
  const c2 = makeGeneralFeedback({id: 'gf-lost-2', text: 'Second draft'});
  await feedbackStore.upsertGeneralFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', comment: c1});
  await feedbackStore.upsertGeneralFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', comment: c2});

  // First flush commits c1 on server, then drops ack -> both stay queued
  await feedbackStore.flushPending('a1', 'student-a');
  let st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(st.pending_ops.length, 2);
  assert.equal(st.pending_ops[0].attempted, true);

  // Second flush replays c1 (replayed: true), advances queue, unlocks c2 at rev 1, commits c2 at rev 2
  await feedbackStore.flushPending('a1', 'student-a');
  st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.deepEqual(st.review, []);
  assert.equal(st.pending_ops.length, 0);
  assert.equal(st.teacherRevision, 2);
  assert.deepEqual(st.serverDoc.comments.map(c => c.id), ['gf-lost-1', 'gf-lost-2']);
});

test('6. Concurrent edit conflict preserves dependent chain in review[], retains media pin, never overwrites newer remote, and Saved Work discard releases pin', async t => {
  const {db, sqlite} = await setupServerDb(t);
  sqlite.prepare('INSERT INTO assets(id, owner_id) VALUES(?, ?)').run('r2-conflict-vid', 'teacher-1');
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p5-t6-media', accountId: 'teacher-1'});
  const session = makeFakeSession(mediaStore, 'teacher-1');
  const storage = {mediaSession: session, records: new Map()};

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t6'),
    legacyStorage: makeMemoryStorage(),
    mediaStorage: storage,
    mediaSession: session,
    autoFlush: false,
    sendFeedback: async (identity, payload) => saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, 7000)
  });
  t.after(() => feedbackStore.close());

  const selected = {class_id: 'c1', id: 'a1', is_assignment: true};
  const file = new File([new Uint8Array([7, 7, 7])], 'conflict.webm', {type: 'video/webm'});
  const accepted = await acceptTeacherGeneralFeedbackVideo({
    file,
    storage,
    feedbackStore,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    parentId: 'sub-a',
    expectedTeacherRevision: 0
  });
  await feedbackStore.publishFeedback({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', publishIds: [accepted.comment.id]});
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'r2-conflict-vid'}, 'teacher-1');

  // Another device commits rev 1 on the server first
  const remoteComment = makeGeneralFeedback({id: 'remote-gf', text: 'Remote teacher edit', status: 'published'});
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 0,
    client_request_id: 'remote-req-1',
    teacher_feedback: feedbackDocument({comments: [remoteComment]}),
    publish: true,
    publish_all: true
  }, 6500);

  // Flush hits 409 conflict: BOTH op1 and dependent op2 move to review[]; op2 never advances to rev 1
  const flushRes = await feedbackStore.flushPending('a1', 'student-a');
  assert.equal(flushRes.rejected.length, 2);

  const st = await feedbackStore.getStudentState('a1', 'student-a');
  assert.equal(st.pending_ops.length, 0);
  assert.equal(st.review.length, 2);
  assert.equal(st.review[0].error.code, 'REVISION_CONFLICT');
  assert.equal(st.review[1].error.code, 'PREDECESSOR_CONFLICT');

  // Remote server document was NOT overwritten
  const serverRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.deepEqual(serverRow.teacher_feedback_data.comments.map(c => c.id), ['remote-gf']);

  // Media pin is RETAINED while preserved in review[]
  let mediaRec = await mediaStore.getMedia(accepted.mediaId, 'teacher-1');
  assert.equal(mediaRec.pins.some(isProtectedDomainPin), true);

  // Saved Work surfaces teacher-feedback review items
  const reviewItems = await feedbackStore.listReviewItems();
  const rows = savedWorkRows('teacher-1', [], {}, makeMemoryStorage(), {commentReviewItems: [], feedbackReviewItems: reviewItems});
  assert.equal(rows.filter(r => r.source === 'teacher-feedback').length, 2);

  // Deliberate discard releases media pin
  const discarded = await feedbackStore.discardReviewItem('a1', 'student-a', accepted.clientRequestId);
  assert.equal(discarded, true);
  mediaRec = await mediaStore.getMedia(accepted.mediaId, 'teacher-1');
  assert.equal(mediaRec.pins.some(isProtectedDomainPin), false);
});

test('7. Legacy localStorage draft migration & monotonic refresh safety', async t => {
  const idb = new IDBFactory();
  const legacyStorage = makeMemoryStorage();
  const draftStore = createReviewDraftStore({storage: legacyStorage});
  const legacyComment = makeGeneralFeedback({id: 'legacy-gf', text: 'Pre-Phase-5 localStorage draft'});
  draftStore.save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 0,
      document: feedbackDocument({comments: [legacyComment]}),
      dirty: true,
      pendingRequest: {client_request_id: 'legacy-req-1', expected_teacher_revision: 0, publish: false}
    }
  );

  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t7'),
    legacyStorage,
    autoFlush: false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => feedbackStore.close());

  const st = await feedbackStore.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    canonicalFeedback: {},
    teacherRevision: 0
  });
  assert.equal(st.pending_ops.length, 1);
  assert.equal(st.pending_ops[0].client_request_id, 'legacy-req-1');
  assert.equal(st.projected.comments[0].id, 'legacy-gf');
  assert.equal(legacyStorage.length, 0, 'legacy localStorage key removed after IndexedDB commit');

  // Monotonic refresh: newer server rev 3 is never rolled back by stale rev 1
  const rev3Comment = makeGeneralFeedback({id: 'rev3-gf', text: 'Newer server feedback', status: 'published'});
  await feedbackStore.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-b',
    canonicalFeedback: {comments: [rev3Comment]},
    teacherRevision: 3
  });
  const stale = await feedbackStore.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-b',
    canonicalFeedback: {comments: []},
    teacherRevision: 1
  });
  assert.equal(stale.teacherRevision, 3);
  assert.equal(stale.serverDoc.comments[0].id, 'rev3-gf');
});

test('8. Independent student synchronization and account isolation', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p5-t8-media', accountId: 'teacher-1'});
  const session = makeFakeSession(mediaStore, 'teacher-1');
  const storage = {mediaSession: session, records: new Map()};

  const store1 = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'teacher-1', 'p5-t8'),
    legacyStorage: makeMemoryStorage(),
    mediaStorage: storage,
    mediaSession: session,
    autoFlush: false,
    sendFeedback: async (identity, payload) => saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, 8000)
  });
  const store2 = createTeacherFeedbackStore({
    accountId: 'teacher-2',
    storage: makeIdbStorage(idb, 'teacher-2', 'p5-t8'),
    legacyStorage: makeMemoryStorage(),
    autoFlush: false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => { store1.close(); store2.close(); });

  const selected = {class_id: 'c1', id: 'a1', is_assignment: true};
  // Student A has an indefinitely stalled video upload
  await acceptTeacherGeneralFeedbackVideo({
    file: new File([new Uint8Array([1, 2])], 'stalled.webm', {type: 'video/webm'}),
    storage,
    feedbackStore: store1,
    userId: 'teacher-1',
    selected,
    studentId: 'student-a',
    parentId: 'sub-a'
  });
  // Student B has written feedback ready to sync
  await store1.upsertGeneralFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-b',
    comment: makeGeneralFeedback({id: 'gf-b', studentId: 'student-b', parentId: 'sub-b', text: 'Nice job Bob!'})
  });

  await store1.flushPending();

  const stA = await store1.getStudentState('a1', 'student-a');
  const stB = await store1.getStudentState('a1', 'student-b');
  assert.equal(stA.pending_ops.length, 1, 'student A remains queued while upload stalled');
  assert.equal(stB.pending_ops.length, 0, 'student B synchronized independently despite student A stall');
  assert.equal(stB.teacherRevision, 1);

  // Account isolation: teacher-2 cannot see teacher-1's feedback
  const t2A = await store2.getStudentState('a1', 'student-a');
  assert.equal(t2A.pending_ops.length, 0);
  assert.equal(t2A.projected.comments.length, 0);
});
