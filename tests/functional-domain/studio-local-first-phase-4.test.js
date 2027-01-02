import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../../web/browser-media-store.js';
import {createIndexedClassStorage, createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {createCommentController} from '../../web/classes-data/comment-controller.js';
import {
  acceptLessonVideoComment,
  resolveLessonCommentDeliveryState,
  buildStudioRecordOwner
} from '../../web/unit-discussion.js';
import {
  readLocalMediaBlob,
  dispatchMediaSyncEvent,
  MEDIA_SYNC_EVENTS
} from '../../web/local-media.js';
import {saveComposerDraft, loadComposerDraft} from '../../web/studio-draft-state.js';
import {savedWorkRows} from '../../web/saved-work.js';
import {RECORD_SCHEMA_VERSION, validateComment, createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  loadLessonComments,
  loadLessonCommentRevisions,
  saveStudentLessonComments,
  saveTeacherLessonComments,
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
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return {results: stmt.all(...params)};
      },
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

async function setupServerDb(t, {
  allowVideo = true,
  allowText = true,
  commentsPrivate = false
} = {}) {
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
    allow_video_comments: allowVideo,
    allow_text_comments: allowText,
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

function makeMemoryDraftStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

function makeLessonComment({id, classId = 'c1', lessonId = 'l1', authorId = 'student-a', authorRole = 'student', studentId = null, text = null, videoAssetId = null, videoInstanceId = 'vid-1', parentId = null, targetVideoInstanceId = null, timestampMs = null, status = 'published', now = 5000}) {
  return {
    id,
    owner: buildStudioRecordOwner({class_id: classId, id: lessonId}, studentId),
    authorId,
    authorRole,
    purpose: 'discussion',
    content: {
      richText: text ? createRichTextParagraph(text) : [],
      videos: videoAssetId ? [{instanceId: videoInstanceId, assetId: videoAssetId}] : []
    },
    status,
    parentId,
    videoInstanceId: targetVideoInstanceId,
    timestampMs,
    createdAt: now,
    updatedAt: now
  };
}

test('1 & 3. Immediate local video acceptance with upload indefinitely stalled; playable locally; written draft preserved', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-1', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');
  const eventTarget = new EventTarget();
  const commentDb = createIndexedClassStorage({environment: 'studio-comments', origin: 'http://test', accountId: 'student-a', fixture: 'student', schema: 3}, idb);
  t.after(() => commentDb.close());

  let serverPosts = 0;
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: commentDb,
    mediaSession: session,
    eventTarget,
    channelFactory: null,
    online: () => true,
    request: async () => {
      serverPosts++;
      throw new Error('Server should not be called while video upload is stalled');
    }
  });
  t.after(() => controller.close());

  const draftStorage = makeMemoryDraftStorage();
  saveComposerDraft(draftStorage, 'student-a', 'c1:l1:student:discussion:::', {
    rich_text: createRichTextParagraph('Unfinished written comment draft'),
    body: 'Unfinished written comment draft'
  });

  const videoBlob = new Blob(['video-bytes-lesson'], {type: 'video/webm'});
  videoBlob.name = 'asl-reply.webm';
  videoBlob.recordingSource = 'camera';

  const result = await acceptLessonVideoComment({
    file: videoBlob,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'student-a',
    isTeacher: false,
    selected: {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true},
    intent: {purpose: 'discussion', parentId: null, videoInstanceId: 'inst-vid-1'},
    capturedMs: 12500,
    expectedRevision: 0
  });

  // Immediately visible in local projected state even though upload is indefinitely stalled.
  const local = await controller.getLocalState('l1', 'c1');
  const thread = local.state.student_threads.find(x => x.student_id === 'student-a');
  assert.equal(thread.comments.length, 1);
  assert.equal(thread.comments[0].id, result.comment.id);
  assert.equal(thread.comments[0].status, 'published');
  assert.equal(thread.comments[0].timestampMs, 12500);
  assert.equal(thread.comments[0].videoInstanceId, 'inst-vid-1');
  assert.equal(serverPosts, 0);

  // Immediately playable from local bytes via readLocalMediaBlob.
  const localBytes = await readLocalMediaBlob(result.localRef, {session, owner: 'student-a'});
  assert.equal(await localBytes.text(), 'video-bytes-lesson');

  // Delivery status is truthful (not falsely marked posted).
  const delivery = resolveLessonCommentDeliveryState(thread.comments[0], {
    pendingItems: local.pendingItems,
    reviewItems: local.reviewItems,
    online: true
  });
  assert.ok(['local_saved', 'synchronizing'].includes(delivery.state));

  // Unfinished written draft remains intact and untouched.
  const draft = loadComposerDraft(draftStorage, 'student-a', 'c1:l1:student:discussion:::');
  assert.equal(draft.body, 'Unfinished written comment draft');

  // Canonical schema validation passes for the locally pending video comment.
  assert.doesNotThrow(() => validateComment(result.comment, {
    expectedOwner: {scope: 'class', classId: 'c1', itemId: 'l1', studentId: 'student-a'},
    authorId: 'student-a',
    authorRole: 'student'
  }));
});

test('2. Written comments & rich-text attachments saved while network stalled; reopening cached lesson renders immediately', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-2', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');
  const eventTarget = new EventTarget();
  const commentDb = createIndexedClassStorage({environment: 'studio-comments', origin: 'http://test', accountId: 'student-a', fixture: 'student', schema: 3}, idb);
  t.after(() => commentDb.close());

  // Stage an unsynced rich-text attachment in browser-media-store.
  await mediaStore.saveLocal({
    id: 'attachment:att-1',
    blob: new Blob(['pdf-bytes'], {type: 'application/pdf'}),
    owner: 'student-a',
    kind: 'attachment-upload',
    metadata: {attachment: true}
  });

  let allowNetwork = false;
  const serverPayloads = [];
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: commentDb,
    mediaSession: session,
    eventTarget,
    channelFactory: null,
    online: () => allowNetwork,
    request: async (path, opts) => {
      if (!allowNetwork) return new Promise(() => {}); // indefinitely stalled network
      if (opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        serverPayloads.push(body);
        return {student_revision: body.expected_student_revision + 1, comments: body.comments};
      }
      return {lesson_id: 'l1', class_id: 'c1', comments_private: false, teacher_revision: 0, teacher_comments: [], student_threads: []};
    }
  });
  t.after(() => controller.close());

  const comment = {
    id: 'sc-att-1',
    owner: buildStudioRecordOwner({class_id: 'c1', id: 'l1'}, 'student-a'),
    authorId: 'student-a',
    authorRole: 'student',
    purpose: 'discussion',
    content: {
      richText: [
        {type: 'paragraph', children: [{text: 'See attached rubric'}]},
        {type: 'attachment', id: 'attachment:att-1', filename: 'rubric.pdf', mime: 'application/pdf', size: 9}
      ],
      videos: []
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 5000,
    updatedAt: 5000
  };

  await controller.appendComment({
    lessonId: 'l1',
    classId: 'c1',
    scope: 'student', studentId: 'student-a',
    comment,
    expectedRevision: 0
  });

  // Reopening the cached lesson while network is stalled renders immediately from IndexedDB.
  const reopened = await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1', {local: true});
  assert.equal(reopened.student_threads[0].comments.length, 1);
  assert.equal(reopened.student_threads[0].comments[0].id, 'sc-att-1');
  assert.equal(serverPayloads.length, 0);

  // Even when online, server sync stays deferred while attachment is still uploading.
  allowNetwork = true;
  await controller.flushPending();
  assert.equal(serverPayloads.length, 0);

  // Once attachment finishes uploading, sync completes automatically on notification.
  await mediaStore.markAttachmentSynced('attachment:att-1', 'student-a');
  dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.CACHE_CHANGED, {accountId: 'student-a', attachmentId: 'attachment:att-1'}, eventTarget);
  await controller.flushPending();
  assert.equal(serverPayloads.length, 1);
  assert.equal(serverPayloads[0].comments[0].id, 'sc-att-1');
});

test('Teacher standalone text, video and timestamp posts are forbidden locally and on the server', async t => {
  const {db} = await setupServerDb(t);
  const controller = createCommentController({
    accountId: 'teacher-1', isTeacher: true, storage: createMemoryClassStorage(),
    channelFactory: null, autoFlush: false, request: () => assert.fail('Unexpected network request')
  });
  t.after(() => controller.close());
  const forbidden = {code: 'FORBIDDEN', status: 403};
  for (const fields of [
    {id: 'text', text: 'Standalone'},
    {id: 'video', videoAssetId: 'asset-1'},
    {id: 'timestamp', text: 'At 10s', targetVideoInstanceId: 'inst-v1', timestampMs: 10000}
  ]) {
    const comment = makeLessonComment({...fields, authorId: 'teacher-1', authorRole: 'teacher'});
    await assert.rejects(controller.appendComment({
      lessonId: 'l1', classId: 'c1', scope: 'teacher', comment, expectedRevision: 0
    }), forbidden);
    await assert.rejects(saveTeacherLessonComments(db, 'teacher-1', 'l1', {
      class_id: 'c1', expected_revision: 0, client_request_id: fields.id, comments: [comment]
    }, 6000), forbidden);
  }
  await assert.rejects(acceptLessonVideoComment({
    file: new Blob(['video'], {type: 'video/webm'}), commentController: controller,
    userId: 'teacher-1', isTeacher: true, selected: {id: 'l1', class_id: 'c1'},
    intent: {purpose: 'discussion'}
  }), forbidden);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 0);
  assert.equal((await loadLessonComments(db, 'teacher-1', 'l1', 'c1')).teacher_revision, 0);
});

test('4 & 5. Historical teacher edits and deletion, student timestamp posts and replies sync across real server blobs', async t => {
  const {db, sqlite} = await setupServerDb(t);
  // Existing teacher posts predate the reply-only policy.
  const t1 = makeLessonComment({id: 'tc-1', authorId: 'teacher-1', authorRole: 'teacher', text: 'Welcome to Lesson 1'});
  const t2 = makeLessonComment({id: 'tc-2', authorId: 'teacher-1', authorRole: 'teacher', text: 'Temporary note'});
  const bytes = await gzipJsonBytes({schemaVersion: RECORD_SCHEMA_VERSION, comments: [t1, t2]});
  sqlite.prepare(`
    INSERT INTO lesson_teacher_comment_blobs(
      lesson_id, class_id, teacher_id, revision, last_request_id, comments_private, teacher_comments_data, updated_at
    ) VALUES('l1', 'c1', 'teacher-1', 1, 'historical', 0, ?, 5000)
  `).run(bytes);
  const teacherRequest = async (path, opts = {}) => {
    if (path.includes('/revisions?')) {
      return loadLessonCommentRevisions(db, 'teacher-1', 'l1', 'c1');
    }
    if (path.includes('/teacher-comments') && opts.method === 'POST') {
      return saveTeacherLessonComments(db, 'teacher-1', 'l1', JSON.parse(opts.body), 6000);
    }
    if (path.includes('/replies') && opts.method === 'POST') {
      const m = /student-comments\/([^/]+)\/replies/.exec(path);
      return saveTeacherLessonReplies(db, 'teacher-1', 'l1', decodeURIComponent(m[1]), JSON.parse(opts.body), 6000);
    }
    return loadLessonComments(db, 'teacher-1', 'l1', 'c1');
  };
  const studentRequest = async (path, opts = {}) => {
    if (path.includes('/revisions?')) {
      return loadLessonCommentRevisions(db, 'student-a', 'l1', 'c1');
    }
    if (path.includes('/student-comments') && opts.method === 'POST') {
      return saveStudentLessonComments(db, 'student-a', 'l1', JSON.parse(opts.body), 6000);
    }
    return loadLessonComments(db, 'student-a', 'l1', 'c1');
  };

  const teacherCtrl = createCommentController({
    accountId: 'teacher-1', isTeacher: true, request: teacherRequest,
    storage: createMemoryClassStorage(), channelFactory: null, online: () => true, autoFlush: false
  });
  const studentCtrl = createCommentController({
    accountId: 'student-a', isTeacher: false, request: studentRequest,
    storage: createMemoryClassStorage(), channelFactory: null, online: () => true, autoFlush: false
  });
  t.after(() => { teacherCtrl.close(); studentCtrl.close(); });

  await teacherCtrl.load('/api/classes-data/lessons/l1/comments?class_id=c1');
  await studentCtrl.load('/api/classes-data/lessons/l1/comments?class_id=c1');

  await teacherCtrl.updateComment({lessonId: 'l1', classId: 'c1', scope: 'teacher', comment: {...t1, content: {richText: createRichTextParagraph('Welcome to Lesson 1 (edited)'), videos: []}}});
  await teacherCtrl.deleteComment({lessonId: 'l1', classId: 'c1', scope: 'teacher', commentId: 'tc-2'});
  const tFlush = await teacherCtrl.flushPending();
  assert.equal(tFlush.flushed, true);
  assert.equal(tFlush.rejected.length, 0);

  // 2) Student posts a timestamped comment.
  const s1 = makeLessonComment({
    id: 'sc-1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a',
    text: 'Question at 10s', targetVideoInstanceId: 'inst-v1', timestampMs: 10000
  });
  await studentCtrl.appendComment({lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: s1, expectedRevision: 0});
  const sFlush = await studentCtrl.flushPending();
  assert.equal(sFlush.flushed, true);

  // 3) Teacher refreshes and posts a reply attached to student-a's comment.
  await teacherCtrl.load('/api/classes-data/lessons/l1/comments?class_id=c1', {force: true});
  const r1 = makeLessonComment({
    id: 'tr-1', authorId: 'teacher-1', authorRole: 'teacher', studentId: 'student-a',
    text: 'Great question!', parentId: 'sc-1'
  });
  await teacherCtrl.appendComment({lessonId: 'l1', classId: 'c1', scope: 'replies', studentId: 'student-a', comment: r1, expectedRevision: 0});
  const rFlush = await teacherCtrl.flushPending();
  assert.equal(rFlush.flushed, true);

  // Verify final server state.
  const serverState = await loadLessonComments(db, 'teacher-1', 'l1', 'c1');
  assert.equal(serverState.teacher_revision, 3);
  assert.equal(serverState.teacher_comments.length, 1);
  assert.equal(serverState.teacher_comments[0].content.richText[0].children[0].text, 'Welcome to Lesson 1 (edited)');
  assert.equal(serverState.student_threads.length, 1);
  assert.equal(serverState.student_threads[0].comments[0].timestampMs, 10000);
  assert.equal(serverState.student_threads[0].replies.length, 1);
  assert.equal(serverState.student_threads[0].replies[0].parentId, 'sc-1');
});

test('6. Interrupted acceptance, reload recovery, and repeated retries produce zero duplicates', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-6', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');
  const commentDb = createIndexedClassStorage({environment: 'studio-comments', origin: 'http://test', accountId: 'student-a', fixture: 'student', schema: 3}, idb);
  t.after(() => commentDb.close());

  const controller = createCommentController({
    accountId: 'student-a', isTeacher: false, storage: commentDb,
    mediaSession: session, channelFactory: null, online: () => false,
    request: async () => ({lesson_id: 'l1', class_id: 'c1', comments_private: false, teacher_revision: 0, teacher_comments: [], student_threads: []})
  });
  t.after(() => controller.close());

  const file = new Blob(['interrupt-video'], {type: 'video/webm'});
  file.name = 'clip.webm';
  const selected = {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true};

  // Fault inject crash right after acceptMedia commits, before commentController write.
  await assert.rejects(
    acceptLessonVideoComment({
      file,
      storage: {mediaSession: session, records: new Map()},
      commentController: controller,
      userId: 'student-a',
      isTeacher: false,
      selected,
      intent: {purpose: 'discussion'},
      expectedRevision: 0,
      onBeforeStoreWrite: async () => { throw new Error('SIMULATED_CRASH'); }
    }),
    /SIMULATED_CRASH/
  );

  // Startup recovery after reload recovers the orphaned intent into commentController.
  const rec1 = await controller.recover();
  assert.equal(rec1.recovered.recovered, 1);

  // Retrying acceptLessonVideoComment with the same file reuses exact identity and deduplicates.
  const retried = await acceptLessonVideoComment({
    file,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'student-a',
    isTeacher: false,
    selected,
    intent: {purpose: 'discussion'},
    expectedRevision: 0
  });
  assert.equal(retried.receipt.deduped, true);

  // Second recovery is also idempotent.
  const rec2 = await controller.recover();
  assert.equal(rec2.recovered.recovered, 0);

  const local = await controller.getLocalState('l1', 'c1');
  assert.equal(local.pendingItems.length, 1);
  const jobs = await mediaStore.listJobs('student-a');
  assert.equal(jobs.length, 1);
});

test('7. Lost server acknowledgement advances queue without duplicate comment and releases media pin', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-7', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');

  let dropFirstAck = true;
  let postCount = 0;
  const controller = createCommentController({
    accountId: 'student-a',
    isTeacher: false,
    storage: createMemoryClassStorage(),
    mediaSession: session,
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (path, opts = {}) => {
      if (path.includes('/revisions?')) {
        return loadLessonCommentRevisions(db, 'student-a', 'l1', 'c1');
      }
      if (opts.method === 'POST') {
        postCount++;
        const ack = await saveStudentLessonComments(db, 'student-a', 'l1', JSON.parse(opts.body), 7000);
        if (dropFirstAck) {
          dropFirstAck = false;
          throw new TypeError('Failed to fetch (lost acknowledgement)');
        }
        return ack;
      }
      return loadLessonComments(db, 'student-a', 'l1', 'c1');
    }
  });
  t.after(() => controller.close());

  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');

  const file = new Blob(['lost-ack-video'], {type: 'video/webm'});
  file.name = 'lost-ack.webm';
  const accepted = await acceptLessonVideoComment({
    file,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'student-a',
    isTeacher: false,
    selected: {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true},
    intent: {purpose: 'discussion'},
    expectedRevision: 0
  });

  // Mark upload complete so comment sync can proceed.
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'asset-confirmed-7'}, 'student-a');

  // First flush: server commits, network drops ack -> stays queued as attempted.
  await controller.flushPending();
  assert.equal(postCount, 1);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 1);

  // Refresh loads server state with last_student_request_id === accepted.clientRequestId.
  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1', {force: true});
  // Next flush detects lost ack via server receipt without even needing a second POST!
  const flush2 = await controller.flushPending();
  assert.equal(flush2.flushed, true);
  assert.equal(postCount, 1);
  assert.equal((await controller.getLocalState('l1', 'c1')).pendingItems.length, 0);

  // Domain pin is released after confirmation.
  const mediaRow = await mediaStore.getMedia(accepted.mediaId, 'student-a');
  assert.equal((mediaRow.pins || []).some(isProtectedDomainPin), false);

  // Server has exactly one comment.
  const serverState = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.equal(serverState.student_threads[0].comments.length, 1);
});

test('8. Concurrent remote changes never silently overwrite newer comments; preserved in review[] with media pin retained', async t => {
  const {db} = await setupServerDb(t);
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-8', accountId: 'student-a'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'student-a');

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
        return saveStudentLessonComments(db, 'student-a', 'l1', JSON.parse(opts.body), 8000);
      }
      return loadLessonComments(db, 'student-a', 'l1', 'c1');
    }
  });
  t.after(() => controller.close());

  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');

  // Another device commits revision 1 on the server.
  const remoteComment = makeLessonComment({
    id: 'sc-remote-1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'From device B'
  });
  await saveStudentLessonComments(db, 'student-a', 'l1', {
    class_id: 'c1',
    expected_student_revision: 0,
    client_request_id: 'req-remote-1',
    comments: [remoteComment]
  }, 8000);

  // Local device (still at revision 0) accepts a video comment AND queues a follow-up text comment.
  const file = new Blob(['conflict-video'], {type: 'video/webm'});
  file.name = 'conflict.webm';
  const accepted = await acceptLessonVideoComment({
    file,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'student-a',
    isTeacher: false,
    selected: {id: 'l1', class_id: 'c1', allow_video_comments: true, allow_text_comments: true},
    intent: {purpose: 'discussion'},
    expectedRevision: 0
  });
  await mediaStore.completeJob(accepted.jobId, {asset_id: 'asset-conflict-8'}, 'student-a');

  const followUp = makeLessonComment({
    id: 'sc-local-2', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Follow-up offline'
  });
  await controller.appendComment({
    lessonId: 'l1', classId: 'c1', scope: 'student', studentId: 'student-a', comment: followUp
  });

  // Flush hits 409 REVISION_CONFLICT -> both causally linked items move to review[], remote comment untouched!
  const res = await controller.flushPending();
  assert.equal(res.rejected.length, 2);

  const serverState = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.equal(serverState.student_threads[0].comments.length, 1);
  assert.equal(serverState.student_threads[0].comments[0].id, 'sc-remote-1');

  // Local work is preserved in review[] and surfaced in Saved Work; domain media pin is retained.
  const reviewItems = await controller.listReviewItems();
  assert.equal(reviewItems.length, 2);
  const rows = savedWorkRows('student-a', [], {}, makeMemoryDraftStorage(), reviewItems);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, 'lesson-comment');

  const mediaRow = await mediaStore.getMedia(accepted.mediaId, 'student-a');
  assert.ok((mediaRow.pins || []).some(p => p.startsWith(DOMAIN_MEDIA_PIN_PREFIX)));

  // Eviction with allowCompleted: true MUST NOT delete the protected lesson-comment video.
  const evictedBeforeDiscard = await mediaStore.evictDisposableMedia({owner: 'student-a', allowCompleted: true});
  assert.equal(evictedBeforeDiscard, 0);
  assert.ok(await mediaStore.getMedia(accepted.mediaId, 'student-a'));

  // Explicit discard releases the domain pin so cleanup can now evict the completed bytes.
  const discarded = await controller.discardReviewItem('l1', 'c1', accepted.clientRequestId);
  assert.equal(discarded, true);
  const mediaAfterDiscard = await mediaStore.getMedia(accepted.mediaId, 'student-a');
  assert.equal((mediaAfterDiscard.pins || []).some(isProtectedDomainPin), false);
  const evictedAfterDiscard = await mediaStore.evictDisposableMedia({owner: 'student-a', allowCompleted: true});
  assert.ok(evictedAfterDiscard > 0);
});

test('9. Independent synchronization of unrelated threads and scopes', async t => {
  const idb = new IDBFactory();
  const mediaStore = createBrowserMediaStore({indexedDB: idb, dbName: 'p4-media-9', accountId: 'teacher-1'});
  t.after(() => mediaStore.close());
  const session = makeFakeSession(mediaStore, 'teacher-1');

  const historical = makeLessonComment({id: 'tb-1', authorId: 'teacher-1', authorRole: 'teacher', text: 'Original'});
  const syncedScopes = [];
  const controller = createCommentController({
    accountId: 'teacher-1',
    isTeacher: true,
    storage: createMemoryClassStorage(),
    mediaSession: session,
    channelFactory: null,
    online: () => true,
    autoFlush: false,
    request: async (path, opts = {}) => {
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        if (path.includes('/teacher-comments')) {
          syncedScopes.push('teacher');
          return {revision: body.expected_revision + 1, comments_private: false, comments: body.comments};
        }
        const m = /student-comments\/([^/]+)\/replies/.exec(path);
        syncedScopes.push('replies:' + decodeURIComponent(m[1]));
        return {teacher_revision: body.expected_teacher_revision + 1, replies: body.replies};
      }
      return {
        lesson_id: 'l1', class_id: 'c1', comments_private: false, teacher_revision: 1, teacher_comments: [historical],
        student_threads: [
          {student_id: 'student-a', student_revision: 1, teacher_revision: 0, comments: [{id: 'sa-1'}], replies: []},
          {student_id: 'student-b', student_revision: 1, teacher_revision: 0, comments: [{id: 'sb-1'}], replies: []}
        ]
      };
    }
  });
  t.after(() => controller.close());

  await controller.load('/api/classes-data/lessons/l1/comments?class_id=c1');

  // Queue a video reply to student-a whose upload stays stalled forever.
  const stalledFile = new Blob(['stalled-reply'], {type: 'video/webm'});
  stalledFile.name = 'stalled.webm';
  await acceptLessonVideoComment({
    file: stalledFile,
    storage: {mediaSession: session, records: new Map()},
    commentController: controller,
    userId: 'teacher-1',
    isTeacher: true,
    selected: {id: 'l1', class_id: 'c1'},
    intent: {purpose: 'discussion', parentId: 'sa-1', studentId: 'student-a'},
    expectedRevision: 0
  });

  // Queue a written reply to student-b and edit a historical teacher post.
  await controller.appendComment({
    lessonId: 'l1', classId: 'c1', scope: 'replies', studentId: 'student-b',
    comment: makeLessonComment({id: 'rb-1', authorId: 'teacher-1', authorRole: 'teacher', studentId: 'student-b', parentId: 'sb-1', text: 'Nice work Bob!'}),
    expectedRevision: 0
  });
  await controller.updateComment({
    lessonId: 'l1', classId: 'c1', scope: 'teacher',
    comment: makeLessonComment({id: 'tb-1', authorId: 'teacher-1', authorRole: 'teacher', text: 'Updated announcement'}),
    expectedRevision: 1
  });

  // Flushing syncs the historical edit and student-b reply without being blocked by student-a's stalled video!
  await controller.flushPending();
  assert.deepEqual(syncedScopes.sort(), ['replies:student-b', 'teacher']);
  const local = await controller.getLocalState('l1', 'c1');
  assert.equal(local.pendingItems.length, 1);
  assert.equal(local.pendingItems[0].student_id, 'student-a');
});

test('10. Private comment isolation across students and teacher replies', async t => {
  const {db} = await setupServerDb(t, {commentsPrivate: true});

  const sAComment = makeLessonComment({id: 'priv-a1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Alice private question'});
  const sBComment = makeLessonComment({id: 'priv-b1', authorId: 'student-b', authorRole: 'student', studentId: 'student-b', text: 'Bob private question'});
  await saveStudentLessonComments(db, 'student-a', 'l1', {class_id: 'c1', expected_student_revision: 0, client_request_id: 'req-a1', comments: [sAComment]}, 9000);
  await saveStudentLessonComments(db, 'student-b', 'l1', {class_id: 'c1', expected_student_revision: 0, client_request_id: 'req-b1', comments: [sBComment]}, 9000);

  const replyToA = makeLessonComment({id: 'priv-ra1', authorId: 'teacher-1', authorRole: 'teacher', studentId: 'student-a', parentId: 'priv-a1', text: 'Private reply to Alice'});
  await saveTeacherLessonReplies(db, 'teacher-1', 'l1', 'student-a', {class_id: 'c1', expected_teacher_revision: 0, client_request_id: 'req-ra1', replies: [replyToA]}, 9000);

  const viewA = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.equal(viewA.comments_private, true);
  assert.deepEqual(viewA.student_threads.map(x => x.student_id), ['student-a']);
  assert.equal(viewA.student_threads[0].replies.length, 1);

  const viewB = await loadLessonComments(db, 'student-b', 'l1', 'c1');
  assert.equal(viewB.comments_private, true);
  assert.deepEqual(viewB.student_threads.map(x => x.student_id), ['student-b']);
  assert.equal(viewB.student_threads[0].replies.length, 0);

  const viewT = await loadLessonComments(db, 'teacher-1', 'l1', 'c1');
  assert.deepEqual(viewT.student_threads.map(x => x.student_id).sort(), ['student-a', 'student-b']);
});

test('11. Per-format authorization in verifyStudentCommentParticipation preserves historical comments and enforces video/text independently', async t => {
  // Part A: Start with both enabled, seed a historical video comment and a historical text comment.
  const {sqlite, db} = await setupServerDb(t, {allowVideo: true, allowText: true});
  const histVideo = makeLessonComment({id: 'hist-vid-1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', videoAssetId: 'asset-hist-1', videoInstanceId: 'vi-hist-1'});
  const histText = makeLessonComment({id: 'hist-txt-1', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Historical written comment'});
  await saveStudentLessonComments(db, 'student-a', 'l1', {
    class_id: 'c1', expected_student_revision: 0, client_request_id: 'seed-1', comments: [histVideo, histText]
  }, 10000);

  // Helper to update class preferences in D1.
  let saveCounter = 1;
  const setPrefs = async (allowVideo, allowText) => {
    const doc = {
      id: 'c1', title: 'ASL 101', publication_state: 'published', starts_at: 1000, ends_at: null, timezone: 'UTC', deadline_time: '23:59',
      allow_video_comments: allowVideo, allow_text_comments: allowText,
      units: [{id: 'u1', title: 'Unit 1', publication_state: 'published', starts_at: 1000, ends_at: null, items: [
        {id: 'l1', type: 'lesson', title: 'Lesson 1', publication_state: 'published', starts_at: 1000, ends_at: null}
      ]}]
    };
    const bytes = await gzipJsonBytes(doc);
    saveCounter++;
    sqlite.prepare('UPDATE class_blobs SET teacher_data=?, student_data=?, teacher_revision=teacher_revision+1, last_save_id=? WHERE class_id=?')
      .run(bytes, bytes, `s-${saveCounter}`, 'c1');
  };

  // Disable video comments, keep text comments enabled.
  await setPrefs(false, true);

  // Adding a new video comment MUST be rejected with 403.
  const newVideo = makeLessonComment({id: 'new-vid-2', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', videoAssetId: 'asset-new-2', videoInstanceId: 'vi-new-2'});
  await assert.rejects(
    saveStudentLessonComments(db, 'student-a', 'l1', {
      class_id: 'c1', expected_student_revision: 1, client_request_id: 'bad-vid-1', comments: [histVideo, histText, newVideo]
    }, 10001),
    err => err.status === 403 && /Video comments are disabled/i.test(err.message)
  );

  // Adding a new text comment while keeping the unchanged historical video comment MUST succeed!
  const newText = makeLessonComment({id: 'new-txt-2', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Allowed text comment'});
  const okText = await saveStudentLessonComments(db, 'student-a', 'l1', {
    class_id: 'c1', expected_student_revision: 1, client_request_id: 'ok-txt-1', comments: [histVideo, histText, newText]
  }, 10002);
  assert.equal(okText.student_revision, 2);

  // Historical video comment remains viewable.
  const loaded = await loadLessonComments(db, 'student-a', 'l1', 'c1');
  assert.ok(loaded.student_threads[0].comments.some(c => c.id === 'hist-vid-1'));

  // Now disable text comments, enable video comments.
  await setPrefs(true, false);

  // Adding a new text comment MUST be rejected with 403.
  const badText = makeLessonComment({id: 'bad-txt-3', authorId: 'student-a', authorRole: 'student', studentId: 'student-a', text: 'Blocked text'});
  await assert.rejects(
    saveStudentLessonComments(db, 'student-a', 'l1', {
      class_id: 'c1', expected_student_revision: 2, client_request_id: 'bad-txt-1', comments: [histVideo, histText, newText, badText]
    }, 10003),
    err => err.status === 403 && /Written comments are disabled/i.test(err.message)
  );

  // Adding a new video comment while keeping historical text comments MUST succeed!
  const okVideo = await saveStudentLessonComments(db, 'student-a', 'l1', {
    class_id: 'c1', expected_student_revision: 2, client_request_id: 'ok-vid-2', comments: [histVideo, histText, newText, newVideo]
  }, 10004);
  assert.equal(okVideo.student_revision, 3);

  // Disabling both blocks student comments, while teacher replies still succeed.
  await setPrefs(false, false);
  await assert.rejects(
    saveStudentLessonComments(db, 'student-a', 'l1', {
      class_id: 'c1', expected_student_revision: 3, client_request_id: 'bad-both-1', comments: [histVideo, histText, newText, newVideo, badText]
    }, 10005),
    err => err.status === 403
  );
  const teacherOk = await saveTeacherLessonReplies(db, 'teacher-1', 'l1', 'student-a', {
    class_id: 'c1', expected_teacher_revision: 0, client_request_id: 'teacher-still-ok',
    replies: [makeLessonComment({id: 't-ok', studentId: 'student-a', parentId: histText.id, authorId: 'teacher-1', authorRole: 'teacher', text: 'Teacher unaffected'})]
  }, 10006);
  assert.equal(teacherOk.teacher_revision, 1);
});
