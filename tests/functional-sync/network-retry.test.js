import test from 'node:test';
import assert from 'node:assert/strict';
import {assignment, courseFor, decode, fixture, gzip, now, saveCourse} from '../functional-authorization/fixture.mjs';
import {createStudentResponseStore, createStudentResponseTransport} from '../../web/classes-data/student-response-store.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {canReadCommentVideo} from '../../cloudflare/response-comment-blobs.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';

async function loseReceipt(t, transient = false) {
  const {env, db, users, enroll, call, snapshot} = fixture(t);
  const item = await assignment({asset_id: 'quiz-video', assessment: {
    type: 'quiz', written_response_enabled: false,
    questions: [{id: 'q1', type: 'written_response', question: 'Which handshape?', timestamp_ms: 0}]
  }});
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const clip = {id: 'prompt', owner_id: 'teacher'};
  db.prepare(`INSERT INTO lesson_teacher_comment_blobs(lesson_id,class_id,teacher_id,teacher_comments_data,updated_at)
    VALUES('original','course','teacher',?,?)`).run(gzip([{id: 'hint', asset_id: clip.id, status: 'published'}]), now);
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
  const open = () => createStudentResponseStore({accountId: 'alice', transport, storage, channelFactory: null});
  const first = open();
  const started = await first.markStarted({assignment_id: item.id, class_id: 'course', assignment_version: item.definition_revision});
  assert.equal(started.started_at, now);
  const result = await first.submitQuizCheckpoint({
    assignment_id: item.id, class_id: 'course', assignment_version: item.definition_revision,
    question_id: 'q1', answer: 'Flat B', answered_at: now, completed: true
  });
  first.close();
  assert.equal(result.synced, false);
  assert.equal(result.offline, true);
  assert.equal(writes.length, 1);
  const pending = result.record.pending_quiz;
  assert.ok(pending?.client_request_id, 'a lost receipt must preserve the pending quiz and request identity');
  assert.equal(pending.client_request_id, writes[0].client_request_id);
  assert.deepEqual(pending.answers, [{question_id: 'q1', answer: 'Flat B', answered_at: now}]);
  const accepted = snapshot();
  assert.equal(accepted[0].rows.length, 1);
  const [row] = accepted[0].rows;
  assert.equal(row.student_revision, 1);
  assert.equal(row.last_student_request_id, pending.client_request_id);
  const submitted = decode(row.submitted_data);
  assert.equal(submitted.quiz.completed, true);
  assert.deepEqual(submitted.quiz.answers.map(answer => [answer.question_id, answer.answer]), [['q1', 'Flat B']]);
  assert.deepEqual(receipts[0].submitted_data, submitted);
  const store = open();
  t.after(() => store.close());
  assert.deepEqual((await store.hydrate()).original.pending_quiz, pending);
  const changes = () => db.prepare('SELECT total_changes() AS count').get().count;
  return {canReadPrompt, store, writes, receipts, pending, submitted, accepted, snapshot, changes, call, users};
}

test('lost quiz receipt and a transient 503 cost one write attempt per reconnect and one accepted revision', async t => {
  const {store, writes, receipts, pending, submitted, accepted, snapshot, changes} = await loseReceipt(t, true);
  const before = changes();
  const retry = await store.sync();
  assert.equal(writes.length, 2);
  assert.deepEqual(retry.rejected, []);
  assert.deepEqual(retry.responses.original.pending_quiz, pending);
  assert.deepEqual(snapshot(), accepted);
  const [recovered, queued] = await Promise.all([store.sync(), store.sync()]);
  // The revisions read discovers the accepted row before replaying the pending request.
  const replay = {...writes[0], expected_student_revision: 1};
  assert.deepEqual(writes, [writes[0], replay, replay]);
  assert.equal(receipts[1].replayed, true);
  for (const result of [recovered, queued]) {
    assert.deepEqual(result.rejected, []);
    assert.equal(result.responses.original.pending_quiz, null);
    assert.equal(result.responses.original.server.student_revision, 1);
    assert.deepEqual(result.responses.original.server.submitted_data, submitted);
  }
  assert.deepEqual(snapshot(), accepted);
  assert.equal(changes(), before, 'duplicate delivery must not write even identical bytes');
});

test('class removal between acceptance and reconnect denies replay and pauses the preserved checkpoint', async t => {
  const {canReadPrompt, call, users, store, writes, pending, snapshot, accepted, changes} = await loseReceipt(t);
  const removal = await call('/teacher/classes/course/members', users.teacher, {
    method: 'DELETE', body: {user_ids: ['alice']}
  });
  assert.equal(removal.status, 200);
  assert.equal((await call('/student/classes/course', users.alice)).status, 404);
  assert.equal(await canReadPrompt(), false);
  const before = changes();
  const [denied, queued] = await Promise.all([store.sync(), store.sync()]);
  assert.equal(denied.rejected.length, 1);
  const [{assignment_id, error}] = denied.rejected;
  assert.equal(assignment_id, 'original');
  assert.equal(error.status, 403);
  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(queued.rejected, []);
  assert.deepEqual(queued.responses.original.pending_quiz, {...pending, paused: 'FORBIDDEN'});
  assert.deepEqual(writes, [writes[0], {...writes[0], expected_student_revision: 1}]);
  assert.deepEqual(snapshot(), accepted);
  assert.equal(changes(), before, 'denied replay must leave the database untouched');
});

test('replaying a legacy quiz checkpoint preserves its original prompt and submission', async t => {
  const {db, call, users, enroll, snapshot} = fixture(t);
  const item = await assignment();
  // Seed a historical record directly, as the current class editor emits assessment.questions.
  delete item.assessment;
  item.assignment = {questions: [{id: 'prior', prompt: 'Original prompt'}]};
  const bytes = gzip(courseFor(item));
  db.prepare(`INSERT INTO class_blobs(class_id, teacher_id, active, teacher_revision, student_revision,
    last_save_id, teacher_data, student_data, marked_for_deletion, updated_at)
    VALUES('course','teacher',1,1,1,'legacy',?,?,0,?)`).run(bytes, bytes, now);
  enroll('alice');
  const body = {
    class_id: 'course', assignment_version: item.definition_revision, client_request_id: 'prior-checkpoint',
    expected_student_revision: 0, patch: {quiz: {answers: [{question_id: 'prior', answer: 'A'}], completed: true}}
  };
  const deliver = () => call('/student/responses/original', users.alice, {method: 'POST', body});
  const first = await deliver();
  assert.equal(first.status, 200);
  const {submitted_data} = await first.json();
  assert.equal(submitted_data.quiz.answers[0].question_prompt, 'Original prompt');
  const accepted = snapshot();
  const duplicate = await deliver();
  assert.equal(duplicate.status, 200);
  const receipt = await duplicate.json();
  assert.equal(receipt.replayed, true);
  assert.deepEqual(receipt.submitted_data, submitted_data);
  assert.deepEqual(snapshot(), accepted);
});

test('an old quiz prompt cannot change unnoticed when checking a replay against protected content', () => {
  const saved = {type: 'assignment', id: 'original', quiz: {questions: [{id: 'q1', prompt: 'First prompt'}]}};
  const replay = structuredClone(saved);
  assert.equal(protectedContentChanged(saved, replay), false);
  replay.quiz.questions[0].prompt = 'Different prompt';
  assert.equal(protectedContentChanged(saved, replay), true);
});
