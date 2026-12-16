import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, submission, now} from './fixture.mjs';

test('student response and discussion writes share inclusive start and exclusive cutoff', async t => {
  const {env, enroll, call, users, snapshot} = fixture(t);
  const start = now + 60_000;
  const cutoff = start + 86_400_000;
  const item = await assignment({starts_at: start, ends_at: cutoff});
  await saveCourse(env, courseFor(item));
  enroll('alice');

  for (const [instant, revision, denial] of [
    [start - 1, 0, 'PARTICIPATION_NOT_OPEN'],
    [start, 0, null],
    [cutoff - 1, 1, null],
    [cutoff, 2, 'PARTICIPATION_CLOSED']
  ]) {
    Date.now.mock.mockImplementation(() => instant);
    const request = 'write-' + instant;
    const before = snapshot();
    for (const [path, body] of [
      ['/student/responses/original', submission(item, request, revision, request)],
      ['/lessons/original/student-comments', {
        class_id: 'course', assignment_version: item.definition_revision,
        expected_student_revision: revision, client_request_id: request,
        comments: [{id: 'discussion', body: request, status: 'published'}]
      }]
    ]) {
      const result = await call(path, users.alice, {method: 'POST', body});
      const data = await result.json();
      assert.equal(result.status, denial ? 403 : 200, path + ' ' + JSON.stringify(data));
      if (denial) {
        assert.equal(data.error.code, denial);
        assert.deepEqual(snapshot(), before);
      }
    }
    if (!denial) {
      for (const {rows} of snapshot().slice(0, 2)) {
        assert.equal(rows[0].student_revision, revision + 1);
      }
    }
  }
});
