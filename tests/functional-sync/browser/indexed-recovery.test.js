import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {browserFixture, installClassStore, seedDraft, record} from './fixture.mjs';

function remote() {
  const requests = [], accepted = new Map();
  let writes = 0;
  return {requests, accepted, get writes() {return writes;},
    commit(request) {
      requests.push(structuredClone(request));
      if (!accepted.has(request.save_id)) {
        writes++;
        accepted.set(request.save_id, {request: structuredClone(request), receipt: {save_id: request.save_id, revision: request.base_revision + 1, active: request.active}});
      }
      return accepted.get(request.save_id).receipt;
    }
  };
}

test('native IndexedDB transaction abort preserves the draft across reload before any transfer', {timeout: 90000}, async t => {
  const {page} = await browserFixture(t);
  const server = remote();
  await page.exposeFunction('remoteCommit', request => server.commit(request));
  await installClassStore(page, 'account-a', 'freeze');
  await seedDraft(page);
  const before = await record(page);
  const failed = await page.evaluate(async () => {
    try {await globalThis.syncFixture.controller.commitClass('c'); return null;}
    catch (error) {return {name: error.name, message: error.message};}
  });
  assert.equal(failed.name, 'AbortError');
  assert.match(failed.message, /Injected IndexedDB/);
  assert.equal(server.requests.length, 0);
  await page.reload();
  await installClassStore(page, 'account-a');
  assert.deepEqual(await record(page), before, 'aborted transaction must not persist a partial outbox or lose local work');
  assert.equal(await page.evaluate(async () => (await globalThis.syncFixture.controller.commitClass('c')).status), 'saved');
  assert.equal(server.writes, 1);
  assert.equal((await record(page)).saved.title, 'Private draft A');
});

test('accepted lost acknowledgement retries identical frozen bytes after a native IndexedDB reload', {timeout: 90000}, async t => {
  const {page} = await browserFixture(t);
  const server = remote();
  await page.exposeFunction('remoteCommit', request => {
    const receipt = server.commit(request);
    return server.requests.length === 1 ? {lost: true} : receipt;
  });
  await installClassStore(page, 'account-a');
  await seedDraft(page);
  assert.equal(await page.evaluate(async () => (await globalThis.syncFixture.controller.commitClass('c')).status), 'pending');
  const pending = await record(page);
  assert.equal(pending.saved.title, 'Accepted original');
  assert.equal(pending.working.title, 'Private draft A');
  assert.equal(pending.dirty, true);
  assert.ok(pending.outbox.request.save_id);
  await page.reload();
  await installClassStore(page, 'account-a');
  assert.deepEqual(await record(page), pending);
  assert.equal(await page.evaluate(async () => (await globalThis.syncFixture.controller.commitClass('c')).status), 'saved');
  assert.deepEqual(server.requests[1], server.requests[0], 'retry identity and compressed payload must stay unchanged');
  assert.equal(server.writes, 1, 'transport fixture accepts this stable save identity once');
  assert.equal((await decodeClass(new Uint8Array(server.requests[0].teacher_bytes))).title, 'Private draft A');
  const saved = await record(page);
  assert.equal(saved.revision, 2);
  assert.equal(saved.outbox, null);
  assert.equal(saved.dirty, false);
});

test('an account switch while an acknowledgement is delayed cannot overwrite another account or discard the original retry', {timeout: 90000}, async t => {
  const {page} = await browserFixture(t);
  const server = remote(), started = Promise.withResolvers(), release = Promise.withResolvers();
  await page.exposeFunction('remoteCommit', async request => {
    const receipt = server.commit(request);
    if (server.requests.length === 1) {started.resolve(); await release.promise;}
    return receipt;
  });
  await installClassStore(page, 'account-a');
  await seedDraft(page, 'Account A confidential draft');
  const saving = page.evaluate(async () => {
    const outcome = await globalThis.syncFixture.controller.commitClass('c');
    return {status: outcome.status, code: outcome.error?.code};
  });
  await started.promise;
  const frozenA = await record(page);
  await page.evaluate(() => {globalThis.syncFixture.controller.close(); globalThis.syncFixture.store.close();});
  await installClassStore(page, 'account-b');
  assert.equal(await record(page), null, 'account B cannot hydrate account A class bytes');
  await seedDraft(page, 'Account B own unsent draft');
  const beforeB = await record(page);
  release.resolve();
  const outcome = await saving;
  assert.equal(outcome.status, 'pending');
  assert.equal(outcome.code, 'CLOSED');
  assert.deepEqual(await record(page), beforeB);
  assert.equal(JSON.stringify(await record(page)).includes('confidential'), false);
  await page.reload();
  await installClassStore(page, 'account-a');
  assert.deepEqual(await record(page), frozenA, 'old closed owner leaves the accepted request recoverable for its own account');
  assert.equal(await page.evaluate(async () => (await globalThis.syncFixture.controller.commitClass('c')).status), 'saved');
  assert.deepEqual(server.requests[1], server.requests[0]);
  assert.equal(server.writes, 1);
  await page.reload();
  await installClassStore(page, 'account-b');
  assert.deepEqual(await record(page), beforeB, 'reopening account B still preserves its separate unsent draft');
});

test('out-of-order checkpoint receipts retain the later accepted answers after native IndexedDB reopen', {timeout: 90000}, async t => {
  const {page} = await browserFixture(t);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  await page.exposeFunction('quizReceipt', async (id, payload) => {
    const isFinal = payload.patch.submitQuiz === true;
    const receipt = {
      assignment_id: id,
      class_id: 'c',
      assignment_version: 'v1',
      student_revision: isFinal ? 3 : (payload.patch.quizAnswer?.questionId === 'q2' ? 2 : 1),
      submitted_data: isFinal
        ? {quiz: {answers: [{question_id: 'q1', answer: 'A', answered_at: 100}, {question_id: 'q2', answer: 'B', answered_at: 200}], completed: true}}
        : {quiz: {answers: payload.patch.quizAnswer?.questionId === 'q2' ? [{question_id: 'q1', answer: 'A', answered_at: 100}, {question_id: 'q2', answer: 'B', answered_at: 200}] : [{question_id: 'q1', answer: 'A', answered_at: 100}], completed: false}}
    };
    if (receipt.student_revision === 1) {started.resolve(); await release.promise;}
    return receipt;
  });
  await page.evaluate(async () => {
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    globalThis.responses = createStudentResponseStore({accountId: 'quiz-account', channelFactory: null,
      transport: {saveResponse: (id, payload) => globalThis.quizReceipt(id, payload), readRevisions: async () => []}});
    await globalThis.responses.submitQuizAnswer({
      assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
      quizAnswer: {questionId: 'q1', format: 'written', textAnswer: 'A', answeredAt: 100}
    });
    globalThis.firstCheckpoint = globalThis.responses.flushPending('a');
  });
  await started.promise;
  await page.evaluate(async () => {
    await globalThis.responses.submitQuizAnswer({
      assignment_id: 'a', class_id: 'c', assignment_version: 'v1',
      quizAnswer: {questionId: 'q2', format: 'written', textAnswer: 'B', answeredAt: 200}
    });
    await globalThis.responses.submitQuiz({assignment_id: 'a', class_id: 'c', assignment_version: 'v1'});
  });
  release.resolve();
  await page.evaluate(async () => {await globalThis.firstCheckpoint; await globalThis.responses.flushPending('a'); globalThis.responses.close();});
  await page.reload();
  const restored = await page.evaluate(async () => {
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    const store = createStudentResponseStore({accountId: 'quiz-account', channelFactory: null});
    const result = (await store.hydrate()).a;
    store.close(); return result;
  });
  assert.equal(restored.server.student_revision, 3);
  assert.deepEqual(restored.pending_patches, []);
  assert.deepEqual(restored.server.submitted_data.quiz, {answers: [
    {question_id: 'q1', answer: 'A', answered_at: 100}, {question_id: 'q2', answer: 'B', answered_at: 200}
  ], completed: true});
});
