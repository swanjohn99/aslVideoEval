import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, decode, now} from './fixture.mjs';

test('competing first answers preserve the winner while non-checkpoint replies remain editable', async t => {
  const {call, env, users, enroll, db, snapshot} = fixture(t);
  const question = {id: 'timed', timestamp: 0, comment_kind: 'question', body: 'Which sign?'};
  const item = await assignment({comments: [
    question, {...question, id: 'hidden', status: 'draft'},
    {...question, id: 'untimed', timestamp: null}, {...question, id: 'ordinary', comment_kind: 'text'}
  ]});
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const save = (revision, request, comments) => call('/lessons/original/student-comments', users.alice, {
    method: 'POST', body: {class_id: 'course', assignment_version: item.definition_revision,
      expected_student_revision: revision, client_request_id: request, comments}
  });
  const stored = () => decode(db.prepare('SELECT student_comments_data FROM lesson_student_comment_blobs').get().student_comments_data);
  const reply = parent => ({id: 'reply-' + parent, parent_comment_id: parent, body: 'Hello', created_at: now});
  const notes = ['hidden', 'untimed', 'ordinary'].map(reply);
  const choices = [reply('timed'), {...reply('timed'), body: 'Goodbye'}];
  const results = await Promise.all(choices.map(answer => save(0, answer.body, [...notes, answer])));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = results.findIndex(r => r.ok);
  const answer = stored().at(-1);
  assert.equal(answer.body, choices[winner].body);
  const accepted = snapshot();
  for (const comments of [
    [choices[1 - winner]], [], choices.map((c, i) => ({...c, id: 'candidate-' + i})),
    [{...notes[0], id: answer.id}, answer]
  ]) {
    const result = await save(1, crypto.randomUUID(), comments);
    assert.equal(result.status, 409);
    assert.equal((await result.json()).error.code, 'CHECKPOINT_LOCKED');
    assert.deepEqual(snapshot(), accepted);
  }
  const edited = notes.map(c => ({...c, body: 'Revised'}));
  assert.equal((await save(1, 'edit', [answer, ...edited])).status, 200);
  assert.deepEqual(stored()[0], answer);
  assert.deepEqual(stored().slice(1).map(c => c.body), edited.map(c => c.body));
});
