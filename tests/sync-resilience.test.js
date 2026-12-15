import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudentResponseStore} from '../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../web/classes-data/workspace-store.js';

const first = {
  assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
  question_id: 'q1', answer: 'A', answered_at: 100,
};
const second = {...first, question_id: 'q2', answer: 'B', answered_at: 200, completed: true};

function openStore(storage, saveResponse, revisions = []) {
  return createStudentResponseStore({
    accountId: 'student', channelFactory: null, storage,
    transport: {readRevisions: async () => revisions, saveResponse},
  });
}

test('lost checkpoint acknowledgement retries the original request after reopening', async () => {
  const storage = createMemoryClassStorage();
  const requests = [];
  const save = async (assignment_id, payload) => {
    requests.push(structuredClone(payload));
    if (requests.length === 1) throw Error('Lost acknowledgement');
    return {assignment_id, class_id: 'c', assignment_version: 'v1', student_revision: 1,
      submitted_data: payload.patch};
  };
  const original = openStore(storage, save);
  const offline = await original.submitQuizCheckpoint(first);
  assert.equal(offline.synced, false);
  assert.ok(requests[0].client_request_id);
  assert.equal(offline.record.pending_quiz.client_request_id, requests[0].client_request_id);
  original.close();

  const reopened = openStore(storage, save);
  const {responses} = await reopened.sync();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(responses.a.pending_quiz, null);
  assert.equal(responses.a.server.student_revision, 1);
  assert.deepEqual(responses.a.server.submitted_data.quiz.answers,
    [{question_id: 'q1', answer: 'A', answered_at: 100}]);
  reopened.close();
});

test('a late rejection cannot pause newer offline answers or move them to review', async () => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = openStore(createMemoryClassStorage(), async (_, payload) => {
    if (payload.patch.quiz.completed) throw Error('Offline');
    started.resolve(payload.client_request_id);
    return delayed.promise;
  });
  const pending = store.submitQuizCheckpoint(first);
  const oldId = await started.promise;
  const {record} = await store.submitQuizCheckpoint(second);
  assert.notEqual(record.pending_quiz.client_request_id, oldId);
  const conflict = Object.assign(Error('Stale version'), {status: 409, code: 'CONFLICT'});
  delayed.reject(conflict);
  await assert.rejects(pending, error => error === conflict);
  await store.pauseForReview('a', oldId);
  const {a} = await store.hydrate();
  assert.equal(a.pending_quiz.paused, undefined);
  assert.equal(a.pending_quiz.client_request_id, record.pending_quiz.client_request_id);
  assert.equal(a.pending_quiz.completed, true);
  assert.deepEqual(a.pending_quiz.answers.map(item => item.answer), ['A', 'B']);
  assert.equal(a.review, undefined);
  store.close();
});

test('a late success preserves newer offline answers through reopen and retry', async () => {
  const storage = createMemoryClassStorage();
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = openStore(storage, async (_, payload) => {
    if (payload.patch.quiz.completed) throw Error('Offline');
    started.resolve(payload);
    return delayed.promise;
  });
  const saving = store.submitQuizCheckpoint(first);
  const old = await started.promise;
  const {record} = await store.submitQuizCheckpoint(second);
  const receipt = {assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
    student_revision: 1, submitted_data: old.patch};
  delayed.resolve(receipt);
  await saving;
  store.close();
  const reopened = openStore(storage, async (assignment_id, payload) => {
    assert.equal(payload.expected_student_revision, 1);
    assert.equal(payload.client_request_id, record.pending_quiz.client_request_id);
    return {assignment_id, class_id: 'c', assignment_version: 'v1',
      student_revision: 2, submitted_data: payload.patch};
  }, [receipt]);
  assert.deepEqual((await reopened.hydrate()).a.pending_quiz, record.pending_quiz);
  const {responses} = await reopened.sync();
  assert.equal(responses.a.pending_quiz, null);
  assert.deepEqual(responses.a.server.submitted_data.quiz, {answers: record.pending_quiz.answers, completed: true});
  reopened.close();
});

test('an older successful receipt cannot replace a later accepted revision', async () => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = openStore(createMemoryClassStorage(), async (assignment_id, payload) => {
    const receipt = {assignment_id, class_id: 'c', assignment_version: 'v1', submitted_data: payload.patch};
    if (payload.patch.quiz.completed) return {...receipt, student_revision: 2};
    started.resolve({...receipt, student_revision: 1});
    return delayed.promise;
  });
  const saving = store.submitQuizCheckpoint(first);
  const old = await started.promise;
  const newer = await store.submitQuizCheckpoint(second);
  delayed.resolve(old);
  await saving;
  const {a} = await store.hydrate();
  assert.equal(a.server.student_revision, 2);
  assert.deepEqual(a.server, newer.record.server);
  assert.equal(a.pending_quiz, null);
  store.close();
});
