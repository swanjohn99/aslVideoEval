import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudentResponseStore} from '../../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';

const checkpoint = {
  assignment_id: 'quiz', class_id: 'course', assignment_version: 'v1',
  question_id: 'one', answer: 'A', answered_at: 100
};

// Only the current request may clear on success, pause on rejection or move
// into review. A paused quiz rejects further answers until review. Repeated
// review and stale callbacks must leave both the review and newer work intact.
test('review survives a delayed rejection, duplicate review and a new checkpoint after reopen', async t => {
  const storage = createMemoryClassStorage();
  const open = saveResponse => createStudentResponseStore({
    storage, accountId: 'student', channelFactory: null, transport: {saveResponse}
  });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const store = open((_, request) => {
    started.resolve(request.client_request_id);
    return delayed.promise;
  });
  const saving = store.submitQuizCheckpoint(checkpoint);
  const id = await started.promise;
  const pending = (await store.hydrate()).quiz.pending_quiz;
  assert.equal(id, pending.client_request_id);
  assert.deepEqual(pending.answers, [{question_id: 'one', answer: 'A', answered_at: 100}]);
  await store.pauseForReview('quiz', id);
  const conflict = Object.assign(Error('Conflict'), {status: 409, code: 'CONFLICT'});
  delayed.reject(conflict);
  await assert.rejects(saving, error => error === conflict);
  await store.pauseForReview('quiz', id);
  await store.pauseForReview('quiz', undefined);
  store.close();

  const reopened = open(async () => { throw conflict; });
  t.after(() => reopened.close());
  const review = [{...pending, kind: 'Quiz'}];
  assert.deepEqual((await reopened.hydrate()).quiz, {pending_quiz: null, review});
  const next = {...checkpoint, assignment_version: 'v2', answer: 'B'};
  await assert.rejects(reopened.submitQuizCheckpoint(next), error => error === conflict);
  const paused = (await reopened.hydrate()).quiz.pending_quiz;
  assert.notEqual(paused.client_request_id, id);
  assert.equal(paused.paused, 'CONFLICT');
  assert.equal(paused.answers[0].answer, 'B');
  await assert.rejects(reopened.submitQuizCheckpoint(next), /review your saved work/);
  await reopened.pauseForReview('quiz', id);
  assert.deepEqual((await reopened.hydrate()).quiz, {pending_quiz: paused, review});
  await reopened.pauseForReview('quiz', paused.client_request_id);
  assert.deepEqual((await reopened.hydrate()).quiz, {
    pending_quiz: null, review: [...review, {...paused, kind: 'Quiz'}]
  });
});
