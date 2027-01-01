import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, submission, now} from './fixture.mjs';

test('competing concurrent student responses preserve the winner and reject stale revision writes', async t => {
  const {call, env, users, enroll, snapshot} = fixture(t);
  const item = await assignment();
  await saveCourse(env, courseFor(item));
  enroll('alice');

  const first = submission(item, 'choice-a', 0, 'First response');
  const second = submission(item, 'choice-b', 0, 'Second response');
  const results = await Promise.all([first, second].map(body =>
    call('/student/responses/original', users.alice, {method: 'POST', body})
  ));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);

  const winnerIndex = results.findIndex(r => r.ok);
  const expectedText = winnerIndex === 0 ? 'First response' : 'Second response';
  const stored = (await (await call('/student/responses/original', users.alice)).json()).response;
  assert.equal(stored.student_revision, 1);
  assert.equal(stored.submitted_data.comments[0].content.richText[0].children[0].text, expectedText);

  const accepted = snapshot();
  const stale = await call('/student/responses/original', users.alice, {
    method: 'POST',
    body: submission(item, 'stale-write', 0, 'Overwrite attempt')
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'REVISION_CONFLICT');
  assert.deepEqual(snapshot(), accepted);
});
