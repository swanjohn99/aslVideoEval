import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudentResponseStore} from '../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../web/classes-data/workspace-store.js';

const first = {
  assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
  quizAnswer: {questionId: 'q1', format: 'written', textAnswer: 'A', selectedOptionId: null}
};
const second = {
  assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
  quizAnswer: {questionId: 'q2', format: 'written', textAnswer: 'B', selectedOptionId: null}
};

function openStore(storage, saveResponse, revisions = []) {
  return createStudentResponseStore({
    accountId: 'student', channelFactory: null, storage, autoFlush: false,
    transport: {readRevisions: async () => revisions, readResponse: async () => revisions[0] || null, saveResponse},
  });
}

test('lost checkpoint acknowledgement retries the original request after reopening', async () => {
  const storage = createMemoryClassStorage();
  const requests = [];
  const save = async (assignment_id, payload) => {
    requests.push(structuredClone(payload));
    if (requests.length === 1) throw Error('Lost acknowledgement');
    return {assignment_id, class_id: 'c', assignment_version: 'v1', student_revision: 1,
      submitted_data: {quizAnswers: [payload.patch.quizAnswer]}};
  };
  const original = openStore(storage, save);
  const queued = await original.submitQuizAnswer(first);
  await original.flushPending();
  assert.equal(requests.length, 1);
  assert.ok(requests[0].client_request_id);
  const pending = (await original.hydrate()).a.pending_patches;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].client_request_id, queued.client_request_id);
  assert.equal(pending[0].client_request_id, requests[0].client_request_id);
  original.close();

  const reopened = openStore(storage, save);
  const {responses} = await reopened.sync();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(responses.a.pending_patches, []);
  assert.equal(responses.a.server.student_revision, 1);
  assert.deepEqual(responses.a.server.submitted_data.quizAnswers.map(a => [a.questionId, a.textAnswer]),
    [['q1', 'A']]);
  reopened.close();
});

test('a late rejection preserves rejected work in review without losing queued answers', async () => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = openStore(createMemoryClassStorage(), async (_, payload) => {
    if (payload.patch.quizAnswer.questionId === 'q2') throw Error('Offline');
    started.resolve(payload.client_request_id);
    return delayed.promise;
  });
  const q1 = await store.submitQuizAnswer(first);
  const flushing = store.flushPending();
  const oldId = await started.promise;
  assert.equal(oldId, q1.client_request_id);
  const q2 = await store.submitQuizAnswer(second);
  assert.notEqual(q2.client_request_id, oldId);
  const conflict = Object.assign(Error('Stale version'), {status: 409, code: 'CONFLICT'});
  delayed.reject(conflict);
  const result = await flushing;
  assert.equal(result.rejected.length, 2);
  const {a} = await store.hydrate();
  assert.deepEqual(a.pending_patches, []);
  assert.deepEqual(a.review.map(item => item.patch.quizAnswer.textAnswer), ['A', 'B']);
  store.close();
});

test('a late success preserves newer offline answers through reopen and retry', async () => {
  const storage = createMemoryClassStorage();
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = openStore(storage, async (_, payload) => {
    if (payload.patch.quizAnswer.questionId === 'q2') throw Error('Offline');
    started.resolve(payload);
    return delayed.promise;
  });
  await store.submitQuizAnswer(first);
  const flushing = store.flushPending();
  const old = await started.promise;
  const q2 = await store.submitQuizAnswer(second);
  const receipt = {assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
    student_revision: 1, submitted_data: {quizAnswers: [old.patch.quizAnswer]}};
  delayed.resolve(receipt);
  await flushing;
  store.close();

  const reopened = openStore(storage, async (assignment_id, payload) => {
    assert.equal(payload.expected_student_revision, 1);
    assert.equal(payload.client_request_id, q2.client_request_id);
    return {assignment_id, class_id: 'c', assignment_version: 'v1',
      student_revision: 2, submitted_data: {quizAnswers: [old.patch.quizAnswer, payload.patch.quizAnswer]}};
  }, [{assignment_id: 'a', class_id: 'c', student_revision: 1}]);
  const beforeSync = (await reopened.hydrate()).a.pending_patches;
  assert.equal(beforeSync.length, 1);
  assert.equal(beforeSync[0].client_request_id, q2.client_request_id);
  const {responses} = await reopened.sync();
  assert.deepEqual(responses.a.pending_patches, []);
  assert.equal(responses.a.server.student_revision, 2);
  assert.deepEqual(responses.a.server.submitted_data.quizAnswers.map(a => a.textAnswer), ['A', 'B']);
  reopened.close();
});

test('an older successful receipt cannot replace a later accepted revision', async () => {
  const storage = createMemoryClassStorage();
  const receipt1 = {assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
    student_revision: 1, submitted_data: {quizAnswers: [first.quizAnswer]}};
  const receipt2 = {assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
    student_revision: 2, submitted_data: {quizAnswers: [first.quizAnswer, second.quizAnswer]}};
  let readCount = 0;
  const store = createStudentResponseStore({
    accountId: 'student', channelFactory: null, storage, autoFlush: false,
    transport: {
      readRevisions: async () => [{assignment_id: 'a', class_id: 'c', student_revision: readCount === 0 ? 2 : 1}],
      readResponse: async () => (readCount++ === 0 ? receipt2 : receipt1)
    }
  });
  await store.sync();
  await store.sync();
  const {a} = await store.hydrate();
  assert.equal(a.server.student_revision, 2);
  assert.deepEqual(a.server, receipt2);
  store.close();
});
