import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, now} from '../functional-authorization/fixture.mjs';

test('student thread saves preserve submitted assignment checkpoint answers', async t => {
  const {call, env, users, enroll, snapshot} = fixture(t);
  const questions = [5, 10].map(timestamp => ({
    id: 'q' + timestamp, timestamp, status: 'published', comment_kind: 'question',
    question: {prompt: 'Which clip?', choices: ['Standard', 'Alternate'], correct_choice: 0}
  }));
  const item = await assignment({comments: questions});
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const path = '/lessons/original';
  async function save(revision, request, comments, status = 200, user = users.alice) {
    const result = await call(path + '/student-comments', user, {method: 'POST', body: {
      class_id: 'course', assignment_version: item.definition_revision, comments,
      expected_student_revision: revision, client_request_id: request
    }});
    const payload = await result.json();
    assert.equal(result.status, status, request === 'replace'
      ? 'RED-GREEN: student thread saves preserve submitted assignment checkpoint answers'
      : JSON.stringify(payload));
    return payload;
  }
  async function read() {
    const result = await call(path + '/comments?class_id=course&private=1');
    assert.equal(result.status, 200);
    return (await result.json()).student_threads[0];
  }
  const [first, second] = questions.map(q => ({
    id: 'answer-' + q.id, parent_comment_id: q.id, timestamp: q.timestamp,
    body: 'Standard', status: 'published', created_at: now + q.timestamp
  }));
  const note = {id: 'note', body: 'Practice', timestamp: 5, created_at: now};
  await save(0, 'first', [first, note]);
  const next = [first, note, second];
  await save(1, 'second', next);
  const accepted = snapshot();
  assert.equal((await save(1, 'second', next)).replayed, true);
  assert.deepEqual(snapshot(), accepted);
  const before = await read();
  assert.equal(before.student_revision, 2);
  assert.deepEqual(before.comments.map(c => c.body), ['Standard', 'Practice', 'Standard']);

  for (const [request, comments] of Object.entries({
    replace: [{...first, body: 'Alternate'}, note, second],
    remove: [note, second],
    clear: [],
    reparent: [{...first, parent_comment_id: 'note'}, note, second],
    hide: [first, note, {...second, status: 'draft'}],
    substitute: [{...first, id: 'substitute'}, note, second],
    retime: [{...first, timestamp: 10}, note, second],
    duplicate: [...next, {...first, id: 'extra', body: 'Alternate'}],
    shadow: [...next, {...note, id: first.id}]
  })) {
    const rejected = await save(2, request, comments, 409);
    assert.equal(rejected.error.code, 'CHECKPOINT_LOCKED');
    assert.deepEqual(snapshot(), accepted, request);
  }
  assert.deepEqual(await read(), before);
  assert.equal((await save(1, 'stale', next, 409)).error.code, 'REVISION_CONFLICT');
  const edited = await save(2, 'edit', [second, {...note, body: 'Edited'}, first]);
  assert.equal(edited.student_revision, 3);
  assert.deepEqual((await read()).comments.map(c => c.body), ['Standard', 'Edited', 'Standard']);

  enroll('bob');
  const prior = snapshot();
  const duplicate = await save(0, 'both', [first, {...first, id: 'extra'}], 409, users.bob);
  assert.equal(duplicate.error.code, 'CHECKPOINT_LOCKED');
  assert.deepEqual(snapshot(), prior);
  await save(0, 'draft', [{...first, status: 'draft'}], 200, users.bob);
  await save(1, 'publish', [{...first, body: 'Alternate'}], 200, users.bob);
});
