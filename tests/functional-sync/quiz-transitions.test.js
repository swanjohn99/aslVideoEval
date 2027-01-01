import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudentResponseStore} from '../../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';

const answerA = {
  assignment_id: 'quiz', class_id: 'course', assignment_version: 'v1',
  quizAnswer: {questionId: 'one', format: 'written', textAnswer: 'A', selectedOptionId: null}
};

// A rejected quiz answer is preserved in review[] without discarding student work,
// survives reopen, and allows subsequent quiz work to be queued and preserved independently.
test('review survives a delayed rejection, duplicate review and a new checkpoint after reopen', async t => {
  const storage = createMemoryClassStorage();
  const open = saveResponse => createStudentResponseStore({
    storage, accountId: 'student', channelFactory: null, autoFlush: false, transport: {saveResponse}
  });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = open((_, request) => {
    started.resolve(request.client_request_id);
    return delayed.promise;
  });
  const queued = await store.submitQuizAnswer(answerA);
  const id = queued.client_request_id;
  const flushing = store.flushPending();
  assert.equal(await started.promise, id);
  const pending = (await store.hydrate()).quiz.pending_patches[0];
  assert.equal(pending.client_request_id, id);
  assert.equal(pending.patch.quizAnswer.textAnswer, 'A');

  const conflict = Object.assign(Error('Conflict'), {status: 409, code: 'CONFLICT'});
  delayed.reject(conflict);
  const flushResult = await flushing;
  assert.equal(flushResult.rejected.length, 1);
  assert.equal(flushResult.rejected[0].assignment_id, 'quiz');
  assert.equal(flushResult.rejected[0].error.code, 'CONFLICT');
  store.close();

  const reopened = open(async () => { throw conflict; });
  t.after(() => reopened.close());
  const hydrated = (await reopened.hydrate()).quiz;
  assert.deepEqual(hydrated.pending_patches, []);
  assert.equal(hydrated.review.length, 1);
  assert.equal(hydrated.review[0].client_request_id, id);
  assert.equal(hydrated.review[0].patch.quizAnswer.textAnswer, 'A');
  assert.equal(hydrated.review[0].error.code, 'CONFLICT');

  // Re-submitting the exact same request ID is deduplicated against review[].
  await assert.rejects(
    () => reopened.submitQuizAnswer({...answerA, client_request_id: id}),
    err => err.code === 'PRESERVED_FOR_REVIEW'
  );
  assert.equal((await reopened.hydrate()).quiz.review.length, 1);

  // A new answer after reopen is queued with a fresh ID and also preserved on rejection without clobbering the first review.
  const next = {...answerA, assignment_version: 'v2', quizAnswer: {...answerA.quizAnswer, textAnswer: 'B'}};
  const queuedNext = await reopened.submitQuizAnswer(next);
  assert.notEqual(queuedNext.client_request_id, id);
  const nextFlush = await reopened.flushPending();
  assert.equal(nextFlush.rejected.length, 1);
  const afterSecond = (await reopened.hydrate()).quiz;
  assert.deepEqual(afterSecond.pending_patches, []);
  assert.equal(afterSecond.review.length, 2);
  assert.deepEqual(afterSecond.review.map(r => r.patch.quizAnswer.textAnswer), ['A', 'B']);
});
