import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {createCommentController} from '../../web/classes-data/comment-controller.js';
import {buildStudioRecordOwner} from '../../web/unit-discussion.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  loadLessonComments,
  loadLessonCommentRevisions,
  saveStudentLessonComments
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
        id: 'l1',
        type: 'lesson',
        title: 'Lesson 1',
        publication_state: 'published',
        starts_at: 1000,
        ends_at: null
      }]
    }]
  };
  const bytes = await gzipJsonBytes(classDoc);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id, teacher_id, active, teacher_revision, student_revision, last_save_id, teacher_data, student_data, marked_for_deletion, updated_at)
    VALUES('c1', 'teacher-1', 1, 1, 1, 's1', ?, ?, 0, 1000)
  `).run(bytes, bytes);
  sqlite.prepare("INSERT INTO class_blob_memberships(id, class_id, email, user_id, created_at) VALUES('m1', 'c1', 'a@example.edu', 'student-a', 1000)").run();

  return {sqlite, db: wrapSqliteAsD1(sqlite)};
}

function makeTeacherComment(id, text, now = 5000) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'l1'}),
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'discussion',
    content: {richText: createRichTextParagraph(text), videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

test('1. Authoritative server removal of a thread with historical request receipts removes it on refresh while preserving unsent local work', async t => {
  const path = '/api/classes-data/lessons/l1/comments?class_id=c1';
  const serverState = {
    lesson_id: 'l1',
    class_id: 'c1',
    comments_private: false,
    teacher_revision: 1,
    teacher_comments: [makeTeacherComment('t-1', 'Teacher intro')],
    student_threads: [
      {
        student_id: 'student-a',
        student_name: 'Alice',
        student_revision: 2,
        teacher_revision: 1,
        last_student_request_id: 'hist-student-req-a',
        last_teacher_request_id: 'hist-teacher-req-a',
        comments: [{id: 'a-1', body: 'Alice post'}],
        replies: [{id: 'ra-1', body: 'Teacher reply to Alice'}]
      },
      {
        student_id: 'student-b',
        student_name: 'Bob',
        student_revision: 1,
        teacher_revision: 0,
        last_student_request_id: 'hist-student-req-b',
        comments: [{id: 'b-1', body: 'Bob post'}],
        replies: []
      }
    ]
  };

  const controller = createCommentController({
    accountId: 'teacher-1',
    isTeacher: true,
    storage: createMemoryClassStorage(),
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async reqPath => {
      if (reqPath.includes('/revisions?')) {
        return {
          lesson_id: serverState.lesson_id,
          class_id: serverState.class_id,
          comments_private: serverState.comments_private,
          teacher_revision: serverState.teacher_revision,
          student_revisions: serverState.student_threads.map(th => ({
            student_id: th.student_id,
            student_revision: th.student_revision,
            teacher_revision: th.teacher_revision,
            reviewed_at: null
          }))
        };
      }
      return structuredClone(serverState);
    }
  });
  t.after(() => controller.close());

  // 1) Initial load caches both student-a (with historical receipts) and student-b.
  const initial = await controller.load(path);
  assert.deepEqual(initial.student_threads.map(th => th.student_id), ['student-a', 'student-b']);

  // Also queue an unsent local teacher reply so we verify unsent work stays preserved separately.
  await controller.appendComment({
    lessonId: 'l1',
    classId: 'c1',
    scope: 'replies',
    studentId: 'student-b',
    comment: {
      ...makeTeacherComment('t-unsent', 'Unsent local note'),
      owner: buildStudioRecordOwner({class_id: 'c1', id: 'l1'}, 'student-b'),
      parentId: 'b-1'
    },
    expectedRevision: 0
  });

  // 2) Authoritatively remove student-a from the server revision list.
  serverState.student_threads = serverState.student_threads.filter(th => th.student_id !== 'student-a');

  // 3) Refresh: student-a MUST disappear (historical last_*_request_id must not resurrect it),
  //    student-b remains, and the unsent local teacher reply is still preserved!
  const refreshed = await controller.load(path, {force: true});
  assert.deepEqual(refreshed.student_threads.map(th => th.student_id), ['student-b']);
  assert.ok(refreshed.student_threads[0].replies.some(c => c.id === 't-unsent' && c.parentId === 'b-1'));
  const local = await controller.getLocalState('l1', 'c1');
  assert.equal(local.pendingItems.length, 1);
  assert.equal(local.pendingItems[0].operation.appendComment.id, 't-unsent');
});

test('2. Replay ack + GET with concurrent remote edit to A preserves remote edit and moves dependent local edit to review[]', async t => {
  const {db} = await setupServerDb(t);

  const commentA = {
    id: 'comment-a',
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'l1'}, 'student-a'),
    authorId: 'student-a', authorRole: 'student', purpose: 'discussion', status: 'published',
    content: {richText: createRichTextParagraph('Original A'), videos: []},
    parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 5000, updatedAt: 5000
  };
  const edit = (text, updatedAt) => ({
    ...commentA, content: {richText: createRichTextParagraph(text), videos: []}, updatedAt
  });
  const localEditA = edit('Local edit to A', 5100);
  const remoteEditA = edit('Remote edit to A from device B', 5200);

  let dropFirstPostAck = true;
  let injectRemoteEditBeforeGet = false;
  let replaySeen = false;

  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: createMemoryClassStorage(),
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (reqPath, opts = {}) => {
      if (reqPath.includes('/revisions?')) {
        return loadLessonCommentRevisions(db, 'student-a', 'l1', 'c1');
      }
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        const ack = await saveStudentLessonComments(db, 'student-a', 'l1', body, 6000);
        if (dropFirstPostAck) {
          dropFirstPostAck = false;
          throw new TypeError('Simulated dropped acknowledgement for create A');
        }
        if (ack.replayed) {
          replaySeen = true;
          // Between the replay ack (revision 1) and the fallback GET, another device
          // commits a remote edit to A (advancing the server to revision 2).
          injectRemoteEditBeforeGet = true;
        }
        return ack;
      }
      if (injectRemoteEditBeforeGet) {
        injectRemoteEditBeforeGet = false;
        await saveStudentLessonComments(db, 'student-a', 'l1', {
          class_id: 'c1',
          expected_student_revision: 1,
          client_request_id: 'remote-device-b-edit',
          comments: [remoteEditA]
        }, 6100);
      }
      return loadLessonComments(db, 'student-a', 'l1', 'c1');
    }
  });
  t.after(() => controller.close());

  // Queue creation of A (on initially empty cache -> requires GET hydration on replay)
  // followed by a causally dependent local edit to A.
  await controller.appendComment({
    lessonId: 'l1',
    classId: 'c1',
    scope: 'student', studentId: 'student-a',
    comment: commentA,
    expectedRevision: 0,
    clientRequestId: 'req-create-a'
  });
  await controller.updateComment({
    lessonId: 'l1',
    classId: 'c1',
    scope: 'student', studentId: 'student-a',
    comment: localEditA,
    clientRequestId: 'req-edit-a'
  });

  // Flush 1: server accepts create A (rev 1) and drops the ack.
  await controller.flushPending();
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 2);

  // Flush 2: retry gets {replayed: true, revision: 1} -> GET sees revision 2 (remote edit from device B).
  // Dependent local edit MUST NOT advance to revision 2; it must conflict and move to review[]!
  const res = await controller.flushPending();
  assert.equal(replaySeen, true);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].preserved.client_request_id, 'req-edit-a');
  assert.equal(res.rejected[0].preserved.error.code, 'REVISION_CONFLICT');
  assert.equal(res.rejected[0].preserved.expected_revision, 1);

  // Remote edit from device B MUST survive untouched on the server!
  const serverState = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.equal(serverState.student_threads[0].student_revision, 2);
  assert.equal(serverState.student_threads[0].comments.length, 1);
  assert.equal(serverState.student_threads[0].comments[0].content.richText[0].children[0].text, 'Remote edit to A from device B');

  // Local queue is empty, local cache reflects remote edit at rev 2, and local edit is preserved in review[].
  const local = await controller.getLocalState('l1', 'c1');
  assert.equal(local.pendingItems.length, 0);
  assert.equal(local.state.student_threads[0].student_revision, 2);
  assert.equal(local.state.student_threads[0].comments[0].content.richText[0].children[0].text, 'Remote edit to A from device B');
  assert.equal(local.reviewItems.length, 1);
  assert.equal(local.reviewItems[0].client_request_id, 'req-edit-a');
  assert.equal(local.reviewItems[0].body, 'Local edit to A');
});
