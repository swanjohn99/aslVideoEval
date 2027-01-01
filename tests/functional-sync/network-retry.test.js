import test from 'node:test';
import assert from 'node:assert/strict';
import {assignment, courseFor, decode, fixture, gzip, now, saveCourse} from '../functional-authorization/fixture.mjs';
import {createStudentResponseStore, createStudentResponseTransport} from '../../web/classes-data/student-response-store.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {canReadCommentVideo} from '../../cloudflare/response-comment-blobs.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

function quizAssignmentFields(owner = {scope: 'class', classId: 'course', itemId: 'original'}) {
  return {
    quiz_mode: true,
    comments: [{
      id: 'inst-video',
      owner,
      authorId: 'teacher',
      authorRole: 'teacher',
      purpose: 'instruction',
      status: 'published',
      content: {richText: [], videos: [{instanceId: 'quiz-vid-inst', assetId: 'quiz-video'}]},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: now,
      updatedAt: now
    }],
    annotations: [{
      id: 'q1',
      owner,
      authorId: 'teacher',
      authorRole: 'teacher',
      purpose: 'quizQuestion',
      videoInstanceId: 'quiz-vid-inst',
      timestampMs: 0,
      content: {richText: createRichTextParagraph('Which handshape?'), videos: []},
      status: 'published',
      question: {format: 'written'},
      createdAt: now,
      updatedAt: now
    }]
  };
}

async function loseReceipt(t, transient = false) {
  const {env, db, users, enroll, call, snapshot} = fixture(t);
  const item = await assignment(quizAssignmentFields());
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const clip = {id: 'prompt', owner_id: 'teacher'};
  db.prepare(`INSERT INTO lesson_teacher_comment_blobs(lesson_id,class_id,teacher_id,teacher_comments_data,updated_at)
    VALUES('original','course','teacher',?,?)`).run(gzip({
    schemaVersion: 2,
    comments: [{
      id: 'hint',
      owner: {scope: 'class', classId: 'course', itemId: 'original'},
      authorId: 'teacher',
      authorRole: 'teacher',
      purpose: 'discussion',
      status: 'published',
      content: {richText: [], videos: [{instanceId: 'hint-vid', assetId: clip.id}]},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: now,
      updatedAt: now
    }]
  }), now);
  const canReadPrompt = () => canReadCommentVideo(env.DB, 'alice', clip, {allowExpired: true});
  assert.equal(await canReadPrompt(), true);
  const writes = [];
  const receipts = [];
  const storage = createMemoryClassStorage();
  const transport = createStudentResponseTransport({
    async fetchImpl(url, {method, body}) {
      const path = url.slice('/api/classes-data'.length);
      if (method === 'GET') return call(path, users.alice);
      const payload = JSON.parse(body);
      if (path.endsWith('/start')) return call(path, users.alice, {method, body: payload});
      writes.push(payload);
      if (transient && writes.length === 2) return Response.json({error: {code: 'RETRYABLE'}}, {status: 503});
      const response = await call(path, users.alice, {method, body: payload});
      receipts.push(await response.clone().json());
      if (writes.length === 1 && response.ok) throw new TypeError('Connection lost after commit');
      return response;
    }
  });
  const open = () => createStudentResponseStore({accountId: 'alice', transport, storage, channelFactory: null, autoFlush: false});
  const first = open();
  const started = await first.markStarted({assignment_id: item.id, class_id: 'course', assignment_version: item.definition_revision});
  assert.equal(started.started_at, now);
  await first.submitQuizAnswer({
    assignment_id: item.id, class_id: 'course', assignment_version: item.definition_revision,
    quizAnswer: {questionId: 'q1', format: 'written', textAnswer: 'Flat B', selectedOptionId: null}
  });
  await first.flushPending();
  const pendingList = (await first.hydrate()).original.pending_patches;
  first.close();
  assert.equal(writes.length, 1);
  assert.equal(pendingList.length, 1);
  const pending = pendingList[0];
  assert.ok(pending?.client_request_id, 'a lost receipt must preserve the pending quiz and request identity');
  assert.equal(pending.client_request_id, writes[0].client_request_id);
  assert.equal(pending.patch.quizAnswer.textAnswer, 'Flat B');
  const accepted = snapshot();
  assert.equal(accepted[0].rows.length, 1);
  const [row] = accepted[0].rows;
  assert.equal(row.student_revision, 1);
  assert.equal(row.last_student_request_id, pending.client_request_id);
  const submitted = decode(row.submitted_data);
  assert.equal(submitted.quizAnswers[0].textAnswer, 'Flat B');
  assert.deepEqual(receipts[0].submitted_data, submitted);
  const store = open();
  t.after(() => store.close());
  assert.deepEqual((await store.hydrate()).original.pending_patches[0], pending);
  const changes = () => db.prepare('SELECT total_changes() AS count').get().count;
  return {canReadPrompt, store, writes, receipts, pending, submitted, accepted, snapshot, changes, call, users};
}

test('lost quiz receipt reconciles on reconnect without duplicate writes and preserves one accepted revision', async t => {
  const {store, writes, pending, submitted, accepted, snapshot, changes} = await loseReceipt(t, true);
  const before = changes();
  const [recovered, queued] = await Promise.all([store.sync(), store.sync()]);
  // Reconnect discovers the already-accepted row via last_student_request_id without re-sending a duplicate POST.
  assert.equal(writes.length, 1);
  assert.equal(writes[0].client_request_id, pending.client_request_id);
  for (const result of [recovered, queued]) {
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.responses.original.pending_patches, []);
    assert.equal(result.responses.original.server.student_revision, 1);
    assert.deepEqual(result.responses.original.server.submitted_data, submitted);
  }
  assert.deepEqual(snapshot(), accepted);
  assert.equal(changes(), before, 'reconnect reconciliation must not write even identical bytes');
});

test('class removal between acceptance and reconnect denies new writes and preserves them in review', async t => {
  const {canReadPrompt, call, users, store, writes, snapshot, accepted, changes} = await loseReceipt(t);
  const removal = await call('/teacher/classes/course/members', users.teacher, {
    method: 'DELETE', body: {user_ids: ['alice']}
  });
  assert.equal(removal.status, 200);
  assert.equal((await call('/student/classes/course', users.alice)).status, 404);
  assert.equal(await canReadPrompt(), false);
  const before = changes();
  // First sync reconciles the already-accepted answer; a subsequent write after removal is denied 403 and preserved in review.
  await store.sync();
  const postRemoval = await store.submitQuizAnswer({
    assignment_id: 'original', class_id: 'course', assignment_version: writes[0].assignment_version,
    quizAnswer: {questionId: 'q1', format: 'written', textAnswer: 'After removal', selectedOptionId: null}
  });
  const [denied, queued] = await Promise.all([store.sync(), store.sync()]);
  assert.equal(denied.rejected.length, 1);
  const [{assignment_id, error}] = denied.rejected;
  assert.equal(assignment_id, 'original');
  assert.equal(error.status, 403);
  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(queued.rejected, []);
  assert.equal(queued.responses.original.review[0].client_request_id, postRemoval.client_request_id);
  assert.equal(queued.responses.original.review[0].error.code, 'FORBIDDEN');
  assert.equal(writes.length, 2);
  assert.deepEqual(snapshot(), accepted);
  assert.equal(changes(), before, 'denied replay must leave the database untouched');
});

test('replaying a canonical quiz answer preserves its original submission idempotently', async t => {
  const {env, call, users, enroll, snapshot} = fixture(t);
  const item = await assignment(quizAssignmentFields());
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const body = {
    class_id: 'course', assignment_version: item.definition_revision, client_request_id: 'prior-checkpoint',
    expected_student_revision: 0, patch: {quizAnswer: {questionId: 'q1', format: 'written', textAnswer: 'A', selectedOptionId: null}}
  };
  const deliver = () => call('/student/responses/original', users.alice, {method: 'POST', body});
  const first = await deliver();
  assert.equal(first.status, 200);
  const {submitted_data} = await first.json();
  assert.equal(submitted_data.quizAnswers[0].textAnswer, 'A');
  const accepted = snapshot();
  const duplicate = await deliver();
  assert.equal(duplicate.status, 200);
  const receipt = await duplicate.json();
  assert.equal(receipt.replayed, true);
  assert.deepEqual(receipt.submitted_data, submitted_data);
  assert.deepEqual(snapshot(), accepted);
});

test('an old quiz prompt cannot change unnoticed when checking a replay against protected content', () => {
  const saved = {type: 'assignment', id: 'original', ...quizAssignmentFields()};
  const replay = structuredClone(saved);
  assert.equal(protectedContentChanged(saved, replay), false);
  replay.annotations[0].content.richText = createRichTextParagraph('Different prompt');
  assert.equal(protectedContentChanged(saved, replay), true);
});
