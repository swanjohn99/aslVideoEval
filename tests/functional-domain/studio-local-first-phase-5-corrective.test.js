import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {IDBFactory} from 'fake-indexeddb';
import {createIndexedClassStorage} from '../../web/classes-data/workspace-store.js';
import {
  createTeacherFeedbackStore,
  feedbackDocument
} from '../../web/teacher-feedback-controller.js';
import {buildStudioRecordOwner} from '../../web/unit-discussion.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  saveStudentResponse,
  saveTeacherFeedback,
  loadTeacherStudentResponse
} from '../../cloudflare/response-comment-blobs.js';

const m0127 = await readFile(new URL('../../migrations-personal/0127_class_blobs.sql', import.meta.url), 'utf8');
const m0128 = await readFile(new URL('../../migrations-personal/0128_class_blob_invitations.sql', import.meta.url), 'utf8');
const m0129 = await readFile(new URL('../../migrations-personal/0129_class_blob_assets.sql', import.meta.url), 'utf8');
const m0130 = await readFile(new URL('../../migrations-personal/0130_response_and_comment_blobs.sql', import.meta.url), 'utf8');
const m0137 = await readFile(new URL('../../migrations-personal/0137_student_thread_reviews.sql', import.meta.url), 'utf8');
const m0131 = await readFile(new URL('../../migrations-personal/0131_assignment_activity_index.sql', import.meta.url), 'utf8');
const m0133 = await readFile(new URL('../../migrations-personal/0133_class_assignment_activity.sql', import.meta.url), 'utf8');
const m0136 = await readFile(new URL('../../migrations-personal/0136_d1_read_efficiency_followup.sql', import.meta.url), 'utf8');
const m0140 = await readFile(new URL('../../migrations-personal/0140_student_visible_feedback_revision.sql', import.meta.url), 'utf8');
const m0141 = await readFile(new URL('../../migrations-personal/0141_studio_comment_attachments.sql', import.meta.url), 'utf8');
const mAccess = await readFile(new URL('../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql', import.meta.url), 'utf8');
const mLibrary2Feedback = await readFile(new URL('../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_library2_feedback.sql', import.meta.url), 'utf8');
const mFeedbackLibraryLinks = await readFile(new URL('../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_feedback_library_links.sql', import.meta.url), 'utf8');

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
  sqlite.exec(mLibrary2Feedback);
  sqlite.exec(mFeedbackLibraryLinks);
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

function makeIdbStorage(idb, fixture) {
  return createIndexedClassStorage(
    {environment: 'teacher-feedback', origin: 'https://app.test', accountId: 'teacher-1', fixture, schema: 1},
    idb
  );
}

function makeTimedFeedback({id, text = 'Feedback', timestampMs = 1500, status = 'draft', now = 3000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'a1'}, 'student-a'),
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'timedFeedback',
    videoInstanceId: 'svid-a',
    timestampMs,
    content: {richText: createRichTextParagraph(text), videos: []},
    status,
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
  const remoteAnn = makeTimedFeedback({id: 'remote-1', text: 'Remote teacher feedback', timestampMs: 1100, status: 'published', now: 3100});
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 0,
    client_request_id: 'remote-req-1',
    teacher_feedback: feedbackDocument({annotations: [remoteAnn]}),
    publish: true,
    publish_all: true
  }, 3200);

  // Local device queues local-1 against rev 0 and hits 409 (with error.teacher_revision = 1)
  await store.upsertTimedFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    annotation: makeTimedFeedback({id: 'local-1', text: 'Stale local edit 1', timestampMs: 1200, now: 3300})
  });
  const res1 = await store.flushPending('a1', 'student-a');
  assert.equal(res1.rejected.length, 1);

  // Cached server revision MUST remain 0 (consistent with its cached rev-0 document)
  let st = await store.getStudentState('a1', 'student-a');
  assert.equal(st.teacherRevision, 0, 'cached server revision must not advance without authoritative document');
  assert.equal(st.serverDoc.annotations.length, 0);
  assert.equal(st.review.length, 1);

  // Subsequent edit before refresh MUST still target rev 0 and fail with 409 rather than overwriting remote-1!
  await store.upsertTimedFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    annotation: makeTimedFeedback({id: 'local-2', text: 'Subsequent local edit before refresh', timestampMs: 1300, now: 3400})
  });
  const res2 = await store.flushPending('a1', 'student-a');
  assert.equal(res2.rejected.length, 1);
  assert.deepEqual(sentRevisions, [0, 0], 'subsequent edit must not use unhydrated rev 1');

  // Server still has remote-1 intact and un-overwritten at rev 1
  const serverRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.equal(serverRow.teacher_revision, 1);
  assert.deepEqual(serverRow.teacher_feedback_data.annotations.map(a => a.id), ['remote-1']);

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
  await store.upsertTimedFeedback({
    classId: 'c1',
    assignmentId: 'a1',
    studentId: 'student-a',
    annotation: makeTimedFeedback({id: 'local-3', text: 'Fresh edit after refresh', timestampMs: 1400, now: 3500})
  });
  await store.flushPending('a1', 'student-a');
  const finalRow = await loadTeacherStudentResponse(db, 'teacher-1', 'a1', 'student-a');
  assert.equal(finalRow.teacher_revision, 2);
  assert.deepEqual(finalRow.teacher_feedback_data.annotations.map(a => a.id), ['remote-1', 'local-3']);
});

test('2. Cold-start recovery retains the cached revision and detects stale writes', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();

  // Advance server to teacher_revision = 2
  const a1 = makeTimedFeedback({id: 'srv-1', text: 'Server rev 1', timestampMs: 1100, now: 3100});
  const a2 = makeTimedFeedback({id: 'srv-2', text: 'Server rev 2', timestampMs: 1200, now: 3200});
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 0,
    client_request_id: 'srv-req-1',
    teacher_feedback: feedbackDocument({annotations: [a1]})
  }, 3100);
  await saveTeacherFeedback(db, 'teacher-1', 'a1', 'student-a', {
    expected_teacher_revision: 1,
    client_request_id: 'srv-req-2',
    teacher_feedback: feedbackDocument({annotations: [a1, a2]})
  }, 3200);

  const scope = {classId: 'c1', assignmentId: 'a1', studentId: 'student-a'};
  const open = fixture => createTeacherFeedbackStore({
    accountId: 'teacher-1', storage: makeIdbStorage(idb, fixture), autoFlush: false,
    sendFeedback: (identity, payload) =>
      saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, Date.now())
  });
  for (const revision of [2, 0]) {
    const fixture = 'cold-' + revision;
    const first = open(fixture);
    await first.syncServerState({...scope, canonicalFeedback: {annotations: revision ? [a1, a2] : []}, teacherRevision: revision});
    await first.upsertTimedFeedback({...scope, annotation: makeTimedFeedback({id: 'local', text: 'Offline edit', timestampMs: 1300, now: 3300})});
    first.close();
    const store = open(fixture);
    t.after(() => store.close());
    const rec = await store.recover();
    const st = await store.getStudentState('a1', 'student-a');
    assert.equal(st.pending_ops.length, 0);
    if (revision === 2) {
      assert.equal(rec.flushed.rejected.length, 0);
      assert.equal(st.review.length, 0);
      assert.equal(st.teacherRevision, 3);
      assert.deepEqual(st.serverDoc.annotations.map(a => a.id), ['srv-1', 'srv-2', 'local']);
    } else {
      assert.equal(rec.flushed.rejected.length, 1);
      assert.equal(st.review.length, 1);
      assert.equal(st.teacherRevision, 0);
      await store.recover();
      assert.equal((await store.listReviewItems()).length, 1);
    }
  }
});

test('3. Concurrent startup and hydration preserve one pending operation and its request ID', async t => {
  const scope = {classId: 'c1', assignmentId: 'a1', studentId: 'student-a'};
  for (const clientRequestId of [undefined, 'stable-request']) {
    const store = createTeacherFeedbackStore({
      accountId: 'teacher-1', storage: makeIdbStorage(new IDBFactory(), 'concurrent'),
      online: () => false, autoFlush: false
    });
    t.after(() => store.close());
    const edit = {...scope, annotation: makeTimedFeedback({id: 'pending'}), clientRequestId};
    await store.upsertTimedFeedback(edit);
    const before = await store.getStudentState('a1', 'student-a');
    const id = before.pending_ops[0].client_request_id;
    assert.ok(id);
    if (clientRequestId) assert.equal(id, clientRequestId);
    await Promise.all([
      store.recover(), store.syncServerState({...scope, canonicalFeedback: {}, teacherRevision: 0}),
      store.upsertTimedFeedback({...edit, clientRequestId: id}), store.recover()
    ]);
    const after = await store.getStudentState('a1', 'student-a');
    assert.deepEqual(after.pending_ops.map(op => op.client_request_id), [id]);
    assert.deepEqual(after.projected.annotations.map(a => a.id), ['pending']);
    assert.equal(after.review.length, 0);
  }
});
