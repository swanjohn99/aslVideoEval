import test from 'node:test';
import assert from 'node:assert/strict';
import {browserFixture, installClassStore, record, seedDraft} from './fixture.mjs';

async function secondTab({context, origin}) {
  const page = await context.newPage();
  await page.goto(origin + '/fixture');
  return page;
}

test('closing the class lock owner hands its frozen save to the waiting tab', {timeout: 90000}, async t => {
  const fixture = await browserFixture(t);
  const owner = fixture.page;
  const waiting = await secondTab(fixture);
  const accepted = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const requests = [];
  await fixture.context.exposeFunction('remoteCommit', async request => {
    requests.push(request);
    if (requests.length === 1) {
      accepted.resolve();
      await release.promise;
    }
    return {save_id: requests[0].save_id, revision: 2, active: requests[0].active};
  });
  await installClassStore(owner, 'teacher');
  await installClassStore(waiting, 'teacher');
  await seedDraft(owner, 'Unacknowledged lesson');
  await owner.evaluate(() => {
    globalThis.saving = globalThis.syncFixture.controller.commitClass('c');
  });
  await accepted.promise;
  const frozen = await record(waiting);
  assert.equal(frozen.outbox.request.save_id, requests[0].save_id);
  const locks = await waiting.evaluate(() => {
    globalThis.saving = globalThis.syncFixture.controller.commitClass('c');
    return navigator.locks.query();
  });
  const held = locks.held.find(lock => lock.name.startsWith('clipresponse:class-blob:'));
  assert.equal(held.mode, 'exclusive');
  assert.deepEqual(locks.pending.map(lock => lock.name), [held.name]);
  assert.equal(requests.length, 1);

  await owner.close();
  release.resolve();
  assert.equal(await waiting.evaluate(async () => (await globalThis.saving).status), 'saved');
  assert.deepEqual(requests, [requests[0], requests[0]], 'handoff must preserve save ID and bytes');
  await waiting.reload();
  await installClassStore(waiting, 'teacher');
  const restored = await record(waiting);
  assert.equal(restored.revision, 2);
  assert.equal(restored.saved.title, 'Unacknowledged lesson');
  assert.deepEqual(restored.working, restored.saved);
  assert.equal(restored.outbox, null);
  assert.equal(restored.dirty, false);
});

async function openResponses(page, accountId) {
  return page.evaluate(async accountId => {
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    globalThis.responses?.close();
    globalThis.responses = createStudentResponseStore({
      accountId, transport: {saveResponse: (id, payload) => globalThis.acceptQuiz(accountId, id, payload)}
    });
    return globalThis.responses.hydrate();
  }, accountId);
}

function checkpoint(page, answer, completed = false) {
  return page.evaluate(({answer, completed}) => {
    globalThis.result = globalThis.responses.submitQuizCheckpoint({
      assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
      question_id: completed ? 'q2' : 'q1', answer, completed, answered_at: completed ? 200 : 100
    });
  }, {answer, completed});
}

test('a stale quiz receipt across tabs cannot roll back newer answers or cross an account change', {timeout: 90000}, async t => {
  const fixture = await browserFixture(t);
  const first = fixture.page;
  const other = await secondTab(fixture);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  // Control delivery order independently of the server revision order.
  await fixture.context.exposeFunction('acceptQuiz', async (account, id, payload) => {
    const revision = payload.patch.quiz.completed ? 2 : 1;
    if (account === 'alice' && revision === 1) {
      started.resolve();
      await release.promise;
    }
    return {assignment_id: id, class_id: 'c', assignment_version: 'v1',
      student_revision: revision, submitted_data: payload.patch};
  });
  await openResponses(first, 'alice');
  await checkpoint(first, 'A');
  await started.promise;
  const pending = await openResponses(other, 'alice');
  assert.equal(pending.a.pending_quiz.answers[0].answer, 'A');
  await checkpoint(other, 'B', true);
  const latest = await other.evaluate(async () => (await globalThis.result).record);
  assert.equal(latest.server.student_revision, 2);
  assert.deepEqual(latest.server.submitted_data.quiz, {answers: [
    {question_id: 'q1', answer: 'A', answered_at: 100},
    {question_id: 'q2', answer: 'B', answered_at: 200}
  ], completed: true});
  assert.equal(latest.pending_quiz, null);

  assert.deepEqual(await openResponses(other, 'bob'), {});
  await checkpoint(other, 'Private');
  const bob = await other.evaluate(async () => (await globalThis.result).record);
  assert.deepEqual(bob.server.submitted_data.quiz.answers, [{question_id: 'q1', answer: 'Private', answered_at: 100}]);
  release.resolve();
  assert.deepEqual(await first.evaluate(async () => (await globalThis.result).record), latest,
    'the older receipt must not roll back the second tab');
  await first.reload();
  await other.reload();
  assert.deepEqual(await openResponses(first, 'alice'), {a: latest});
  assert.deepEqual(await openResponses(other, 'bob'), {a: bob});
});
