import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, now} from '../functional-authorization/fixture.mjs';

test('student thread saves preserve submitted assignment checkpoint answers', async t => {
  const {call, env, users, enroll, snapshot} = fixture(t);
  const owner = {scope: 'class', classId: 'course', itemId: 'original'};
  const videoComment = {
    id: 'c-inst-video', owner, authorId: 'teacher', authorRole: 'teacher',
    purpose: 'instruction', status: 'published',
    content: {richText: [], videos: [{instanceId: 'vi-quiz', assetId: 'quiz-asset'}]},
    parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1000, updatedAt: 1000
  };
  const questions = [5, 10].map(sec => ({
    id: 'q' + sec, owner, authorId: 'teacher', authorRole: 'teacher',
    purpose: 'quizQuestion', status: 'published',
    videoInstanceId: 'vi-quiz', timestampMs: sec * 1000,
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Which clip?'}]}], videos: []},
    question: {
      format: 'multiple_choice',
      options: [{id: 'opt-0', text: 'Standard'}, {id: 'opt-1', text: 'Alternate'}],
      correctOptionId: 'opt-0'
    },
    createdAt: 1000 + sec, updatedAt: 1000 + sec
  }));
  const item = await assignment({quiz_mode: true, comments: [videoComment], annotations: questions});
  await saveCourse(env, courseFor(item));
  enroll('alice');

  async function save(revision, request, patch, status = 200, user = users.alice) {
    const result = await call('/student/responses/original', user, {method: 'POST', body: {
      class_id: 'course', assignment_version: item.definition_revision,
      expected_student_revision: revision, client_request_id: request, patch
    }});
    const payload = await result.json();
    assert.equal(result.status, status, request === 'replace'
      ? 'RED-GREEN: student thread saves preserve submitted assignment checkpoint answers'
      : JSON.stringify(payload));
    return payload;
  }
  async function read(user = users.alice) {
    const result = await call('/student/responses/original', user);
    assert.equal(result.status, 200);
    return (await result.json()).response;
  }

  const firstAnswer = {questionId: 'q5', format: 'multiple_choice', selectedOptionId: 'opt-0', textAnswer: null};
  const secondAnswer = {questionId: 'q10', format: 'multiple_choice', selectedOptionId: 'opt-0', textAnswer: null};

  await save(0, 'first', {quizAnswer: firstAnswer});
  await save(1, 'second', {quizAnswer: secondAnswer});
  const accepted = snapshot();
  assert.equal((await save(1, 'second', {quizAnswer: secondAnswer})).replayed, true);
  assert.deepEqual(snapshot(), accepted);

  const before = await read();
  assert.equal(before.student_revision, 2);
  assert.deepEqual(before.submitted_data.quizAnswers.map(a => [a.questionId, a.selectedOptionId]), [['q5', 'opt-0'], ['q10', 'opt-0']]);

  // Attempting to overwrite or re-answer an already-answered checkpoint is rejected with 409 QUIZ_ANSWER_LOCKED.
  for (const [request, quizAnswer] of Object.entries({
    replace: {...firstAnswer, selectedOptionId: 'opt-1'},
    duplicate: {...secondAnswer, selectedOptionId: 'opt-1'}
  })) {
    const rejected = await save(2, request, {quizAnswer}, 409);
    assert.equal(rejected.error.code, 'QUIZ_ANSWER_LOCKED');
    assert.deepEqual(snapshot(), accepted, request);
  }
  assert.deepEqual(await read(), before);

  // Stale expected_student_revision is rejected with 409 REVISION_CONFLICT.
  assert.equal((await save(1, 'stale', {submitQuiz: true}, 409)).error.code, 'REVISION_CONFLICT');
  assert.deepEqual(snapshot(), accepted);

  // Explicit quiz finalization succeeds once all questions are answered.
  const finalized = await save(2, 'finalize', {submitQuiz: true});
  assert.equal(finalized.student_revision, 3);
  assert.deepEqual((await read()).submitted_data.quizAnswers.map(a => a.selectedOptionId), ['opt-0', 'opt-0']);

  // Another student's quiz progress is isolated and cannot be overwritten after answering.
  enroll('bob');
  await save(0, 'bob-q5', {quizAnswer: {...firstAnswer, selectedOptionId: 'opt-1'}}, 200, users.bob);
  const bobPrior = snapshot();
  const bobOverwrite = await save(1, 'bob-overwrite', {quizAnswer: firstAnswer}, 409, users.bob);
  assert.equal(bobOverwrite.error.code, 'QUIZ_ANSWER_LOCKED');
  assert.deepEqual(snapshot(), bobPrior);
});
