import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../../web/browser-media-store.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {createCommentController} from '../../web/classes-data/comment-controller.js';
import {acceptLessonVideoComment, buildStudioRecordOwner} from '../../web/unit-discussion.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  loadLessonComments,
  loadLessonCommentRevisions,
  saveStudentLessonComments,
  saveTeacherLessonReplies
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

async function setupServerDb(t, {commentsPrivate = false} = {}) {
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
        ends_at: null,
        comments_private: commentsPrivate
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

  return {sqlite, db: wrapSqliteAsD1(sqlite)};
}

function makeFakeSession(mediaStore, userId) {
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
    subscribe() { return () => {}; }
  };
}

function makeComment({id, authorId, authorRole, studentId = null, text = 'Comment', parentId = null, now = 5000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'l1'}, studentId),
    authorId,
    authorRole,
    purpose: 'discussion',
    content: {richText: createRichTextParagraph(text), videos: []},
    status: 'published',
    parentId,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

test('1 & 2. Lost ack on A followed by direct retry without refresh preserves BOTH A and B and releases pins cleanly for student posts and teacher replies', async t => {
  const {db} = await setupServerDb(t);

  // Seed a student comment so teacher replies have a valid parentId.
  const seedStudentComment = makeComment({
    id: 'seed-s1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Initial student post'
  });
  await saveStudentLessonComments(db, 'student-a', 'l1', {
    class_id: 'c1', expected_student_revision: 0, client_request_id: 'seed-req', comments: [seedStudentComment]
  }, 4000);

  const scopes = [
    {
      label: 'student',
      accountId: 'student-a',
      isTeacher: false,
      scope: 'student',
      studentId: 'student-a',
      parentId: null,
      expectedRev: 1,
      readServerItems: async () => (await loadLessonComments(db, 'student-a', 'l1', 'c1')).student_threads[0].comments
    },
    {
      label: 'replies',
      accountId: 'teacher-1',
      isTeacher: true,
      scope: 'replies',
      studentId: 'student-a',
      parentId: 'seed-s1',
      expectedRev: 0,
      readServerItems: async () => (await loadLessonComments(db, 'teacher-1', 'l1', 'c1')).student_threads[0].replies
    }
  ];

  for (const cfg of scopes) {
    const idb = new IDBFactory();
    const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: `p4f-media-${cfg.label}`, accountId: cfg.accountId});
    t.after(() => mediaStore.close());
    const session = makeFakeSession(mediaStore, cfg.accountId);

    let dropFirstPostAck = true;
    let replayObserved = false;
    const controller = createCommentController({
      accountId: cfg.accountId,
      isTeacher: cfg.isTeacher,
      storage: createMemoryClassStorage(),
      mediaSession: session,
      channelFactory: null,
      online: () => true,
      autoFlush: false,
      request: async (path, opts = {}) => {
        if (path.includes('/revisions?')) return loadLessonCommentRevisions(db, cfg.accountId, 'l1', 'c1');
        if (opts.method === 'POST') {
          const body = JSON.parse(opts.body);
          let ack;
          if (path.includes('/replies')) {
            ack = await saveTeacherLessonReplies(db, cfg.accountId, 'l1', cfg.studentId, body, 6000);
          } else {
            ack = await saveStudentLessonComments(db, cfg.accountId, 'l1', body, 6000);
          }
          if (ack.replayed) replayObserved = true;
          if (dropFirstPostAck) {
            dropFirstPostAck = false;
            throw new TypeError('Simulated dropped acknowledgement');
          }
          return ack;
        }
        return loadLessonComments(db, cfg.accountId, 'l1', 'c1');
      }
    });
    t.after(() => controller.close());

    // Hydrate baseline cache.
    await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');

    // Queue video comment A and video comment B sequentially in the same scope.
    const fileA = new Blob([`video-A-${cfg.label}`], {type: 'video/webm'});
    fileA.name = `a-${cfg.label}.webm`;
    const acceptedA = await acceptLessonVideoComment({
      file: fileA,
      storage: {mediaSession: session, records: new Map()},
      commentController: controller,
      userId: cfg.accountId,
      isTeacher: cfg.isTeacher,
      selected: {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true},
      intent: {purpose: 'discussion', parentId: cfg.parentId, studentId: cfg.scope === 'replies' ? cfg.studentId : null},
      expectedRevision: cfg.expectedRev
    });

    const fileB = new Blob([`video-B-${cfg.label}`], {type: 'video/webm'});
    fileB.name = `b-${cfg.label}.webm`;
    const acceptedB = await acceptLessonVideoComment({
      file: fileB,
      storage: {mediaSession: session, records: new Map()},
      commentController: controller,
      userId: cfg.accountId,
      isTeacher: cfg.isTeacher,
      selected: {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true},
      intent: {purpose: 'discussion', parentId: cfg.parentId, studentId: cfg.scope === 'replies' ? cfg.studentId : null},
      expectedRevision: cfg.expectedRev
    });

    await mediaStore.completeJob(acceptedA.jobId, {asset_id: `asset-A-${cfg.label}`}, cfg.accountId);
    await mediaStore.completeJob(acceptedB.jobId, {asset_id: `asset-B-${cfg.label}`}, cfg.accountId);

    // Flush 1: Server accepts A, but drops the ack! Both A and B stay queued and pinned.
    await controller.flushPending();
    assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 2, `${cfg.label}: both A and B stay queued after dropped ack`);
    assert.ok(((await mediaStore.getMedia(acceptedA.mediaId, cfg.accountId)).pins || []).some(p => p.startsWith(DOMAIN_MEDIA_PIN_PREFIX)), `${cfg.label}: pin A retained after dropped ack`);
    assert.ok(((await mediaStore.getMedia(acceptedB.mediaId, cfg.accountId)).pins || []).some(p => p.startsWith(DOMAIN_MEDIA_PIN_PREFIX)), `${cfg.label}: pin B retained after dropped ack`);

    // Flush 2: Direct retry WITHOUT refreshing!
    // Server returns {replayed: true} (without comments/replies) for A, then accepts B.
    const flush2 = await controller.flushPending();
    assert.equal(replayObserved, true, `${cfg.label}: replay acknowledgement was exercised`);
    assert.equal(flush2.rejected.length, 0, `${cfg.label}: zero rejections`);
    assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 0, `${cfg.label}: queue cleared`);

    // Verify BOTH A and B survive on the server!
    const serverItems = await cfg.readServerItems();
    const ids = serverItems.map(c => c.id);
    assert.ok(ids.includes(acceptedA.comment.id), `${cfg.label}: comment A must survive on server`);
    assert.ok(ids.includes(acceptedB.comment.id), `${cfg.label}: comment B must survive on server`);

    // Verify both pins were released once confirmed.
    assert.equal(((await mediaStore.getMedia(acceptedA.mediaId, cfg.accountId)).pins || []).some(isProtectedDomainPin), false, `${cfg.label}: pin A released`);
    assert.equal(((await mediaStore.getMedia(acceptedB.mediaId, cfg.accountId)).pins || []).some(isProtectedDomainPin), false, `${cfg.label}: pin B released`);
  }
});

test('1b. Replay ack with invalidated cache refuses to advance until authoritative collection is fetched; preserves pin on fetch failure', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4f-media-replay-invalidated', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');

  let dropFirstAck = true;
  let failGet = true;
  let replayed = false;
  let failedReplayGet = false;
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: createMemoryClassStorage(),
    mediaSession: session,
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (path, opts = {}) => {
      if (opts.method === 'POST') {
        const ack = await saveStudentLessonComments(db, 'student-a', 'l1', JSON.parse(opts.body), 6000);
        if (ack.replayed) replayed = true;
        if (dropFirstAck) {
          dropFirstAck = false;
          throw new TypeError('Dropped ack');
        }
        return ack;
      }
      if (failGet) {
        failedReplayGet = replayed;
        throw new TypeError('GET unavailable');
      }
      return loadLessonComments(db, 'student-a', 'l1', 'c1');
    }
  });
  t.after(() => controller.close());

  const fileA = new Blob(['replay-inv-A'], {type: 'video/webm'});
  fileA.name = 'inv-a.webm';
  const acceptedA = await acceptLessonVideoComment({
    file: fileA,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'student-a',
    isTeacher: false,
    selected: {id: 'l1', class_id: 'c1', allow_video_comments: true},
    intent: {purpose: 'discussion'},
    expectedRevision: 0
  });
  const commentB = makeComment({id: 'inv-b', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Comment B'});
  await controller.appendComment({lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: commentB});
  await mediaStore.completeJob(acceptedA.jobId, {asset_id: 'asset-inv-A'}, 'student-a');

  // First flush: A commits on server, ack drops. Cache is still empty (unhydrated).
  await controller.flushPending();
  // Second flush: A gets {replayed: true, revision: 1} with no cached baseline AND GET fails.
  // Controller MUST NOT advance queue or drop A's media pin!
  await controller.flushPending();
  assert.equal(failedReplayGet, true);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 2);
  assert.ok(((await mediaStore.getMedia(acceptedA.mediaId, 'student-a')).pins || []).some(isProtectedDomainPin));

  // Third flush: GET now succeeds -> hydrates authoritative collection, advances A, releases A's pin, and commits B!
  failGet = false;
  const res = await controller.flushPending();
  assert.equal(res.rejected.length, 0);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 0);
  assert.equal(((await mediaStore.getMedia(acceptedA.mediaId, 'student-a')).pins || []).some(isProtectedDomainPin), false);

  const serverState = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  const ids = serverState.student_threads[0].comments.map(c => c.id);
  assert.deepEqual(ids, [acceptedA.comment.id, 'inv-b']);
});

test('3. Empty or invalidated cache establishes valid local server baseline on first commit so dependent mutations succeed', async t => {
  const {db} = await setupServerDb(t);
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: createMemoryClassStorage(),
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (path, opts = {}) => {
      if (opts.method === 'POST') {
        return saveStudentLessonComments(db, 'student-a', 'l1', JSON.parse(opts.body), 6000);
      }
      return loadLessonComments(db, 'student-a', 'l1', 'c1');
    }
  });
  t.after(() => controller.close());

  // Never called load() -> cache is completely empty!
  const c1 = makeComment({id: 'empty-1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'First on empty cache'});
  const c2 = makeComment({id: 'empty-2', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Second dependent on first'});
  await controller.appendComment({lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: c1, expectedRevision: 0});
  await controller.appendComment({lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: c2});

  const res = await controller.flushPending();
  assert.equal(res.flushed, true);
  assert.equal(res.rejected.length, 0);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 0);

  const serverState = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.deepEqual(serverState.student_threads[0].comments.map(c => c.id), ['empty-1', 'empty-2']);
});

test('4. Late concurrent refresh never rolls back a newer committed revision or overwrites newer accepted comments', async t => {
  let resolveStaleGet;
  const staleGetPromise = new Promise(r => { resolveStaleGet = r; });
  let signalGetStarted;
  const getStarted = new Promise(resolve => { signalGetStarted = resolve; });
  let coldDone = false;
  const original = makeComment({id: 'historical', authorId: 'teacher-1', authorRole: 'teacher', text: 'Original'});
  const edit = text => ({...original, content: {richText: createRichTextParagraph(text), videos: []}});

  const controller = createCommentController({
    accountId: 'teacher-1',
    isTeacher: true,
    storage: createMemoryClassStorage(),
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (path, opts = {}) => {
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        return {revision: body.expected_revision + 1, comments_private: false, comments: body.comments};
      }
      if (path.includes('/revisions?')) {
        // Trigger a partial/full fetch for teacher_revision 2 while a mutation races to rev 3.
        return {lesson_id: 'l1', class_id: 'c1', comments_private: false, teacher_revision: 2, student_revisions: []};
      }
      if (!coldDone) {
        coldDone = true;
        return {
          lesson_id: 'l1',
          class_id: 'c1',
          comments_private: false,
          teacher_revision: 1,
          teacher_comments: [original],
          student_threads: []
        };
      }
      signalGetStarted();
      return staleGetPromise;
    }
  });
  t.after(() => controller.close());

  // 1) Initial cache at revision 1.
  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');

  // 2) Ensure the refresh is waiting on the revision 2 GET before either edit is queued.
  const slowSync = controller.sync('/api/classes-data/lessons/l1/comments?class_id=c1', {force: true});
  await getStarted;

  // 3) Meanwhile, queue and commit two edits to a historical comment (rev 1 -> 2 -> 3).
  await controller.updateComment({lessonId: 'l1', classId: 'c1', scope: 'teacher', comment: edit('First edit'), expectedRevision: 1});
  await controller.updateComment({lessonId: 'l1', classId: 'c1', scope: 'teacher', comment: edit('Latest edit')});
  const flushRes = await controller.flushPending();
  assert.equal(flushRes.flushed, true);
  assert.equal(flushRes.rejected.length, 0);

  const committed = await controller.getLocalState('l1', 'c1');
  assert.equal(committed.pendingItems.length, 0);
  assert.deepEqual(committed.state.teacher_comments, [edit('Latest edit')]);

  // 4) Now the slow GET finally resolves with stale revision 2.
  resolveStaleGet({
    lesson_id: 'l1',
    class_id: 'c1',
    comments_private: false,
    teacher_revision: 2,
    teacher_comments: [edit('First edit')],
    student_threads: []
  });
  await slowSync;

  // Cached state MUST stay at revision 3 and preserve the latest edit!
  const local = await controller.getLocalState('l1', 'c1');
  assert.equal(local.pendingItems.length, 0);
  assert.equal(local.state.teacher_revision, 3);
  assert.deepEqual(local.state.teacher_comments, [edit('Latest edit')]);
});

test('5. Privacy transition and 403 revocation clear unauthorized server content while preserving unsent local work', async t => {
  let denyAccess = false;
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: createMemoryClassStorage(),
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async () => {
      if (denyAccess) throw Object.assign(new Error('Forbidden'), {status: 403});
      return {
        lesson_id: 'l1',
        class_id: 'c1',
        comments_private: false,
        teacher_revision: 1,
        teacher_comments: [makeComment({id: 't-pub', authorId: 'teacher-1', authorRole: 'teacher', text: 'Teacher post'})],
        student_threads: [
          {
            student_id: 'student-a',
            student_name: 'Alice',
            student_revision: 1,
            teacher_revision: 0,
            comments: [makeComment({id: 'a-pub', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Alice existing'})],
            replies: []
          },
          {
            student_id: 'student-b',
            student_name: 'Bob',
            student_revision: 1,
            teacher_revision: 0,
            comments: [makeComment({id: 'b-pub', authorId: 'student-b', authorRole: 'student', studentId: 'student-b', text: 'Bob public comment'})],
            replies: []
          }
        ]
      };
    }
  });
  t.after(() => controller.close());

  // 1) Cache public lesson containing Bob's thread, then queue Alice's unsent local comment.
  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');
  const unsentA = makeComment({id: 'a-unsent', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Alice unsent comment'});
  await controller.appendComment({lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: unsentA, expectedRevision: 1});

  // 2) Lesson is now opened as PRIVATE: getLocalState MUST clear stale public server snapshot
  //    and NEVER expose Bob's thread, while preserving Alice's unsent local comment!
  const privateLocal = await controller.getLocalState('l1', 'c1', {commentsPrivate: true});
  assert.equal(privateLocal.state.student_threads.some(x => x.student_id === 'student-b'), false);
  assert.equal(privateLocal.state.teacher_comments.length, 0);
  const aliceThread = privateLocal.state.student_threads.find(x => x.student_id === 'student-a');
  assert.deepEqual(aliceThread.comments.map(c => c.id), ['a-unsent']);
  assert.equal(privateLocal.pendingItems.length, 1);

  // 3) Re-hydrate public snapshot, then revoke access (403) during sync:
  //    unauthorized server content is cleared while Alice's unsent work stays preserved!
  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');
  denyAccess = true;
  await assert.rejects(controller.sync('/api/classes-data/lessons/l1/comments?class_id=c1', {force: true}), /Forbidden/);

  const afterRevoke = await controller.getLocalState('l1', 'c1');
  assert.equal(afterRevoke.state.teacher_comments.length, 0);
  assert.equal(afterRevoke.state.student_threads.some(x => x.student_id === 'student-b'), false);
  assert.equal(afterRevoke.pendingItems.length, 1);
  assert.equal(afterRevoke.pendingItems[0].operation.appendComment.id, 'a-unsent');
});
