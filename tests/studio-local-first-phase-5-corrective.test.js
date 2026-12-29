import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {IDBFactory} from 'fake-indexeddb';
import {createIndexedClassStorage} from '../web/classes-data/workspace-store.js';
import {
  createTeacherFeedbackStore,
  createReviewDraftStore,
  feedbackDocument
} from '../web/teacher-feedback-controller.js';
import {buildStudioRecordOwner} from '../web/unit-discussion.js';
import {createRichTextParagraph} from '../shared/classes-data/studio-records.js';
import {
  saveStudentResponse,
  saveTeacherFeedback,
  loadTeacherStudentResponse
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
  sqlite.prepare('INSERT INTO assets(id, owner_id) VALUES(?, ?)').run('student-vid-a', 'student-a');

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

  const db = wrapSqliteAsD1(sqlite);
  await saveStudentResponse(db, 'student-a', 'a1', {
    class_id: 'c1',
    assignment_version: 'v1',
    expected_student_revision: 0,
    client_request_id: 'sub-req-a',
    patch: {
      appendComment: {
        id: 'sub-a',
        owner: {scope: 'class', classId: 'c1', itemId: 'a1', studentId: 'student-a'},
        authorId: 'student-a',
        authorRole: 'student',
        purpose: 'videoSubmission',
        content: {richText: [], videos: [{instanceId: 'svid-a', assetId: 'student-vid-a'}]},
        status: 'published',
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 2000,
        updatedAt: 2000
      }
    }
  }, 2000);

  return {sqlite, db};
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

function makeIdbStorage(idb, fixture) {
  return createIndexedClassStorage(
    {environment: 'teacher-feedback', origin: 'https://app.test', accountId: 'teacher-1', fixture, schema: 1},
    idb
  );
}

function makeGeneralFeedback({id, text = 'Feedback', status = 'draft', now = 3000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'a1'}, 'student-a'),
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'generalFeedback',
    content: {richText: createRichTextParagraph(text), videos: []},
    status,
    parentId: 'sub-a',
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

test('1. Revision consistency: 409 in pauseRejectedChain never advances cached revision without authoritative document; subsequent edits cannot overwrite newer remote feedback', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  const sentRevisions = [];

  const store = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t1'),
    legacyStorage: makeMemoryStorage(),
    autoFlush: false,
    sendFeedback: async (identity, payload) => {
      sentRevisions.push(payload.expected_teacher_revision);
      return saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, Date.now());
    }
  });
  t.after(() => store.close());

  // Hydrate initial clean server baseline at rev 0
  await store.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    canonicalFeedback: {},
    teacherRevision: 0
  });

  // Remote device commits rev 1 on the server
  const remoteComment = makeGeneralFeedback({id: 'remote-1', text: 'Remote teacher feedback', status: 'published', now: 3100});
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 0,
    client_request_id: 'remote-req-1',
    teacher_feedback: feedbackDocument({comments: [remoteComment]}),
    publish: true,
    publish_all: true
  }, 3200);

  // Local device queues local-1 against rev 0 and hits 409 (with error.teacher_revision = 1)
  await store.upsertGeneralFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    comment: makeGeneralFeedback({id: 'local-1', text: 'Stale local edit 1', now: 3300})
  });
  const res1 = await store.flushPending('a1', 'student-a');
  assert.equal(res1.rejected.length, 1);

  // Cached server revision MUST remain 0 (consistent with its cached rev-0 document)
  let st = await store.getStudentState('a1', 'student-a');
  assert.equal(st.teacherRevision, 0, 'cached server revision must not advance without authoritative document');
  assert.equal(st.serverDoc.comments.length, 0);
  assert.equal(st.review.length, 1);

  // Subsequent edit before refresh MUST still target rev 0 and fail with 409 rather than overwriting remote-1!
  await store.upsertGeneralFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    comment: makeGeneralFeedback({id: 'local-2', text: 'Subsequent local edit before refresh', now: 3400})
  });
  const res2 = await store.flushPending('a1', 'student-a');
  assert.equal(res2.rejected.length, 1);
  assert.deepEqual(sentRevisions, [0, 0], 'subsequent edit must not use unhydrated rev 1');

  // Server still has remote-1 intact and un-overwritten at rev 1
  const serverRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.equal(serverRow.teacher_revision, 1);
  assert.deepEqual(serverRow.teacher_feedback_data.comments.map(c => c.id), ['remote-1']);

  // After refreshing authoritative rev 1, a new edit commits cleanly at rev 2 preserving both remote-1 and local-3
  await store.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    canonicalFeedback: serverRow.teacher_feedback_data,
    teacherRevision: serverRow.teacher_revision,
    lastTeacherRequestId: serverRow.last_teacher_request_id,
    locked: serverRow.locked
  });
  await store.upsertGeneralFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    comment: makeGeneralFeedback({id: 'local-3', text: 'Fresh edit after refresh', now: 3500})
  });
  await store.flushPending('a1', 'student-a');
  const finalRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.equal(finalRow.teacher_revision, 2);
  assert.deepEqual(finalRow.teacher_feedback_data.comments.map(c => c.id), ['remote-1', 'local-3']);
});

test('2. Cold-start migration distinguishes unknown server baseline from confirmed rev 0 without false conflicts while preserving revision validation', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();

  // Advance server to teacher_revision = 2
  const c1 = makeGeneralFeedback({id: 'srv-1', text: 'Server rev 1', now: 3100});
  const c2 = makeGeneralFeedback({id: 'srv-2', text: 'Server rev 2', now: 3200});
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 0,
    client_request_id: 'srv-req-1',
    teacher_feedback: feedbackDocument({comments: [c1]})
  }, 3100);
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 1,
    client_request_id: 'srv-req-2',
    teacher_feedback: feedbackDocument({comments: [c1, c2]})
  }, 3200);

  // Cold start: empty IndexedDB (unknown server baseline) + legacy dirty draft at baselineRevision = 2
  const legacyStorage = makeMemoryStorage();
  const draftStore = createReviewDraftStore({storage: legacyStorage});
  const c3 = makeGeneralFeedback({id: 'legacy-rev2', text: 'Cold-start legacy edit on rev 2', now: 3300});
  draftStore.save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 2,
      document: feedbackDocument({comments: [c1, c2, c3]}),
      dirty: true,
      pendingRequest: null
    }
  );

  const store = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t2a'),
    legacyStorage,
    autoFlush: false,
    sendFeedback: async (identity, payload) =>
      saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, Date.now())
  });
  t.after(() => store.close());

  // recover() migrates and flushes against real D1 rev 2 -> rev 3 with zero false conflicts
  const rec = await store.recover();
  assert.equal(rec.migrated, 1);
  assert.equal(rec.flushed.rejected.length, 0);

  const st = await store.getStudentState('a1', 'student-a');
  assert.equal(st.review.length, 0, 'cold-start nonzero baseline must not generate a false conflict');
  assert.equal(st.pending_ops.length, 0);
  assert.equal(st.teacherRevision, 3);
  assert.deepEqual(st.serverDoc.comments.map(c => c.id), ['srv-1', 'srv-2', 'legacy-rev2']);
  assert.equal(legacyStorage.length, 0);

  // Confirmed rev 0 + legacy draft claiming baselineRevision 2 MUST still conflict (revision validation preserved)
  const legacyStorage2 = makeMemoryStorage();
  createReviewDraftStore({storage: legacyStorage2}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 2,
      document: feedbackDocument({comments: [c3]}),
      dirty: true,
      pendingRequest: null
    }
  );
  const store2 = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t2b'),
    legacyStorage: legacyStorage2,
    autoFlush: false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => store2.close());
  const st2 = await store2.syncServerState({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    canonicalFeedback: {},
    teacherRevision: 0
  });
  assert.equal(st2.review.length, 1, 'confirmed rev 0 vs baselineRevision 2 must be flagged as conflict');
  assert.equal(st2.pending_ops.length, 0);

  // Missing baselineRevision on cold start MUST still be flagged as conflict (revision validation preserved)
  const legacyStorage3 = makeMemoryStorage();
  createReviewDraftStore({storage: legacyStorage3}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: null,
      document: feedbackDocument({comments: [c3]}),
      dirty: true,
      pendingRequest: null
    }
  );
  const store3 = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t2c'),
    legacyStorage: legacyStorage3,
    autoFlush: false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => store3.close());
  await store3.recover();
  const st3 = await store3.getStudentState('a1', 'student-a');
  assert.equal(st3.review.length, 1, 'missing baselineRevision must still be preserved in review[]');
  assert.equal(st3.pending_ops.length, 0);
});

test('3. Idempotent migration under concurrent recover() and syncServerState() for drafts both without and with existing request IDs', async t => {
  const idb = new IDBFactory();

  // Case 3a: Dirty draft WITHOUT existing pendingRequest.client_request_id
  const legacyNoReq = makeMemoryStorage();
  const commentNoReq = makeGeneralFeedback({id: 'gf-no-req', text: 'Dirty draft without request ID', now: 4000});
  createReviewDraftStore({storage: legacyNoReq}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 0,
      document: feedbackDocument({comments: [commentNoReq]}),
      dirty: true,
      pendingRequest: null
    }
  );
  let seq = 0;
  const storeA = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t3a'),
    legacyStorage: legacyNoReq,
    autoFlush: false,
    online: () => false,
    makeRequestId: () => `gen-req-${++seq}`,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => storeA.close());

  await Promise.all([
    storeA.recover(),
    storeA.syncServerState({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', canonicalFeedback: {}, teacherRevision: 0}),
    storeA.recover()
  ]);
  const stA = await storeA.getStudentState('a1', 'student-a');
  assert.equal(stA.pending_ops.length, 1, 'concurrent migration without request ID must insert exactly one operation');
  assert.equal(stA.review.length, 0);
  assert.equal(legacyNoReq.length, 0);

  // Case 3b: Draft WITH existing pendingRequest.client_request_id
  const legacyWithReq = makeMemoryStorage();
  const commentWithReq = makeGeneralFeedback({id: 'gf-with-req', text: 'Draft with request ID', now: 4100});
  createReviewDraftStore({storage: legacyWithReq}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 0,
      document: feedbackDocument({comments: [commentWithReq]}),
      dirty: true,
      pendingRequest: {
        client_request_id: 'stable-legacy-req-1',
        expected_teacher_revision: 0,
        publish: true,
        publish_all: false,
        publish_ids: ['gf-with-req']
      }
    }
  );
  const storeB = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t3b'),
    legacyStorage: legacyWithReq,
    autoFlush: false,
    online: () => false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => storeB.close());

  await Promise.all([
    storeB.recover(),
    storeB.syncServerState({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', canonicalFeedback: {}, teacherRevision: 0}),
    storeB.recover()
  ]);
  const stB = await storeB.getStudentState('a1', 'student-a');
  assert.equal(stB.pending_ops.length, 1, 'concurrent migration with request ID must insert exactly one operation');
  assert.equal(stB.pending_ops[0].client_request_id, 'stable-legacy-req-1');
  assert.equal(stB.pending_ops[0].publish, true);
  assert.deepEqual(stB.pending_ops[0].publish_ids, ['gf-with-req']);
  assert.equal(legacyWithReq.length, 0);

  // Case 3c: Concurrent migration of conflicted draft without request ID
  const legacyConflict = makeMemoryStorage();
  createReviewDraftStore({storage: legacyConflict}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 0,
      document: feedbackDocument({comments: [commentNoReq]}),
      dirty: true,
      pendingRequest: null
    }
  );
  const storeC = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: makeIdbStorage(idb, 'p5c-t3c'),
    legacyStorage: legacyConflict,
    autoFlush: false,
    online: () => false,
    sendFeedback: async () => new Promise(() => {})
  });
  t.after(() => storeC.close());

  await storeC.syncServerState({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', canonicalFeedback: {}, teacherRevision: 2});
  // Re-insert legacy draft to simulate concurrent recover + hydration race against rev 2
  createReviewDraftStore({storage: legacyConflict}).save(
    {accountId: 'teacher-1', classId: 'c1', assignmentId: 'a1', studentId: 'student-a'},
    {
      baselineRevision: 0,
      document: feedbackDocument({comments: [commentNoReq]}),
      dirty: true,
      pendingRequest: null
    }
  );
  await Promise.all([
    storeC.recover(),
    storeC.syncServerState({classId: 'c1', assignmentId: 'a1', studentId: 'student-a', canonicalFeedback: {}, teacherRevision: 2}),
    storeC.recover()
  ]);
  const stC = await storeC.getStudentState('a1', 'student-a');
  assert.equal(stC.review.length, 1, 'concurrent conflicted migration must insert exactly one review item');
  assert.equal(stC.pending_ops.length, 0);
});
