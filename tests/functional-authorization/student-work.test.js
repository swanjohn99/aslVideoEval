import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, submission, decode, now} from './fixture.mjs';
import {planAssignmentSync} from '../../web/classes-data/assignment-splits.js';
import {definitionRevision} from '../../shared/classes-data/model.js';
import {loadParticipation} from '../../cloudflare/assignment-sync.js';

async function response(result, status = 200) {
  const body = await result.json();
  assert.equal(result.status, status, JSON.stringify(body));
  return body;
}

async function seed(t, linked = false) {
  const context = fixture(t);
  const item = await assignment(linked ? {library_id: 'library', reuse_mode: 'link'} : {});
  if (linked) context.db.exec("INSERT INTO library_blobs(entry_id,owner_id,library_type,revision,data,updated_at) VALUES('library','teacher','assignment',1,x'00',1000)");
  const course = courseFor(item);
  await saveCourse(context.env, course);
  for (const id of ['alice', 'bob', 'excluded', 'removed']) context.enroll(id);
  return {...context, item, course};
}

test('role denials and stale student/teacher writes preserve exact accepted response and private feedback bytes', async t => {
  const {call, users, snapshot, item} = await seed(t);
  await response(await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item)}));
  const teacherPath = '/teacher/responses/original/alice';
  assert.equal((await response(await call(teacherPath, users.teacher))).response.submitted_data.written.text, 'Accepted original signing response');
  const beforeFeedback = snapshot();
  const staleStudent = await response(await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item, 'stale-student', 0, 'Discard accepted text')}), 409);
  assert.equal(staleStudent.error.code, 'REVISION_CONFLICT');
  assert.deepEqual(snapshot(), beforeFeedback);
  await response(await call(teacherPath + '/feedback', users.teacher, {method: 'POST', body: {expected_teacher_revision: 0, client_request_id: 'private-feedback', teacher_feedback: {written: 'Draft assessment', private_note: 'Teacher-only note'}, publish: false, lock: false}}));
  const accepted = snapshot();
  for (const user of [users['other-teacher'], users.alice, users.bob]) {
    await response(await call(teacherPath, user), 403);
    await response(await call(teacherPath + '/feedback', user, {method: 'POST', body: {expected_teacher_revision: 1, client_request_id: 'forged-' + user.id, teacher_feedback: {written: 'Unauthorized overwrite'}, publish: true}}), 403);
    assert.deepEqual(snapshot(), accepted, user.id + ' rejection must not alter work or feedback');
  }
  const staleTeacher = await response(await call(teacherPath + '/feedback', users.teacher, {method: 'POST', body: {expected_teacher_revision: 0, client_request_id: 'stale-teacher', teacher_feedback: {written: 'Stale teacher text'}, publish: true}}), 409);
  assert.equal(staleTeacher.error.code, 'REVISION_CONFLICT');
  assert.deepEqual(snapshot(), accepted);
  const own = (await response(await call('/student/responses/original', users.alice))).response;
  assert.equal(own.submitted_data.written.text, 'Accepted original signing response');
  assert.equal(Object.hasOwn(own, 'teacher_feedback_data'), false);
  assert.equal(own.published_feedback_data, null);
  assert.equal((await response(await call('/student/responses/original?student_id=alice', users.bob))).response, null);
});

test('accepted replay after membership revocation is denied without modifying accepted work, while own-work history remains readable', async t => {
  const {call, users, snapshot, item, db} = await seed(t);
  const body = submission(item);
  await response(await call('/student/responses/original', users.alice, {method: 'POST', body}));
  const accepted = snapshot();
  const replay = await response(await call('/student/responses/original', users.alice, {method: 'POST', body}));
  assert.equal(replay.replayed, true);
  assert.deepEqual(snapshot(), accepted);
  db.prepare("DELETE FROM class_blob_memberships WHERE user_id='alice'").run();
  for (const next of [body, submission(item, 'after-removal', 1, 'Revoked write')]) {
    await response(await call('/student/responses/original', users.alice, {method: 'POST', body: next}), 403);
    assert.deepEqual(snapshot(), accepted);
  }
  await response(await call('/student/classes/course', users.alice), 404);
  const history = (await response(await call('/student/responses/original', users.alice))).response;
  assert.equal(history.submitted_data.written.text, 'Accepted original signing response');
  assert.deepEqual(snapshot(), accepted);
});

test('assignment access revocation rejects new submission and start writes without creating or changing student work', async t => {
  const {call, users, snapshot, item} = await seed(t);
  await response(await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item)}));
  await response(await call('/teacher/classes/course/assignments/original/access', users.teacher, {method: 'PUT', body: {action: 'remove', user_id: 'bob'}}));
  const accepted = snapshot();
  await response(await call('/student/responses/original', users.bob, {method: 'POST', body: submission(item, 'bob-submit')}), 403);
  await response(await call('/student/responses/original/start', users.bob, {method: 'POST', body: {class_id: 'course', assignment_version: item.definition_revision}}), 403);
  assert.deepEqual(snapshot(), accepted);
  assert.equal((await response(await call('/student/responses/original', users.bob))).response, null);
  assert.equal((await response(await call('/student/responses/original', users.alice))).response.submitted_data.written.text, 'Accepted original signing response');
});

test('protected split preserves original bytes and per-student access through actual server readback', async t => {
  const {call, users, snapshot, item, course, db, env} = await seed(t, true);
  await response(await call('/teacher/classes/course/assignments/original/access', users.teacher, {method: 'PUT', body: {action: 'remove', user_id: 'excluded'}}));
  await response(await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item)}));
  await response(await call('/lessons/original/student-comments', users.alice, {method: 'POST', body: {class_id: 'course', assignment_version: item.definition_revision, expected_student_revision: 0, client_request_id: 'discussion', comments: [{id: 'comment', body: 'My original private discussion', status: 'published'}]}}));
  await response(await call('/teacher/responses/original/alice/feedback', users.teacher, {method: 'POST', body: {expected_teacher_revision: 0, client_request_id: 'publish-feedback', teacher_feedback: {written: 'Private original evaluation', private_note: 'Hidden original note'}, published_feedback: {written: 'Returned original feedback'}, publish: true}}));
  await response(await call('/student/responses/original/start', users.removed, {method: 'POST', body: {class_id: 'course', assignment_version: item.definition_revision}}));
  db.prepare("DELETE FROM class_blob_memberships WHERE user_id='removed'").run();
  const accepted = snapshot();
  const changed = structuredClone(course);
  changed.units[0].items[0].description = 'Replacement instructions';
  changed.units[0].items[0].definition_revision = await definitionRevision(changed.units[0].items[0]);
  const read = (classId, ids) => loadParticipation(env.DB, users.teacher.id, classId, ids);
  const ops = await planAssignmentSync(course, changed, read, now, () => 'replacement');
  assert.deepEqual(ops[0].authorized, ['alice', 'bob']);
  assert.deepEqual(ops[0].started, ['alice']);
  const beforeClass = db.prepare("SELECT * FROM class_blobs WHERE class_id='course'").get();
  const invalid = structuredClone(changed);
  invalid.units[0].items[0].description = 'Overwrite original protected instructions';
  invalid.units[0].items[0].definition_revision = await definitionRevision(invalid.units[0].items[0]);
  await assert.rejects(saveCourse(env, invalid, {base: 1, saveId: 'invalid-split', sync_ops: ops}), {code: 'INVALID_DOCUMENT'});
  assert.deepEqual(snapshot(), accepted);
  assert.deepEqual(db.prepare("SELECT * FROM class_blobs WHERE class_id='course'").get(), beforeClass);
  await assert.rejects(saveCourse(env, changed, {base: 1, saveId: 'stale-cohort', sync_ops: [{...ops[0], started: []}]}), {code: 'SPLIT_CONFLICT'});
  assert.deepEqual(snapshot(), accepted, 'rejected split must preserve all accepted work bytes');
  assert.deepEqual(db.prepare("SELECT * FROM class_blobs WHERE class_id='course'").get(), beforeClass);
  assert.equal(decode(db.prepare("SELECT teacher_data FROM class_blobs WHERE class_id='course'").get().teacher_data).units[0].items[0].description, 'Original instructions');
  await saveCourse(env, changed, {base: 1, saveId: 'valid-split', sync_ops: ops});
  assert.deepEqual(snapshot(), accepted, 'successful split must not relocate or rewrite student work');
  const persisted = decode(db.prepare("SELECT teacher_data FROM class_blobs WHERE class_id='course'").get().teacher_data);
  assert.deepEqual(persisted.units[0].items.map(value => [value.id, value.description, value.reuse_mode]), [['original', 'Original instructions', undefined], ['replacement', 'Replacement instructions', 'link']]);
  assert.equal(Object.hasOwn(persisted.units[0].items[0], 'library_id'), false);
  const original = (await response(await call('/student/responses/original', users.alice))).response;
  assert.equal(original.submitted_data.written.text, 'Accepted original signing response');
  assert.equal(original.published_feedback_data.written, 'Returned original feedback');
  assert.equal(Object.hasOwn(original, 'teacher_feedback_data'), false);
  const discussion = await response(await call('/lessons/original/comments?class_id=course', users.alice));
  assert.equal(JSON.stringify(discussion).includes('My original private discussion'), true);
  assert.equal(JSON.stringify(discussion).includes('Hidden original note'), false);
  const teacher = (await response(await call('/teacher/responses/original/alice', users.teacher))).response;
  assert.equal(teacher.teacher_feedback_data.private_note, 'Hidden original note');
  const aliceClass = decode(new Uint8Array(await (await call('/student/classes/course', users.alice)).arrayBuffer()));
  const bobClass = decode(new Uint8Array(await (await call('/student/classes/course', users.bob)).arrayBuffer()));
  assert.deepEqual(aliceClass.units[0].items.map(value => value.id), ['original']);
  assert.deepEqual(bobClass.units[0].items.map(value => value.id), ['replacement']);
  for (const user of [users.bob, users.excluded, users.removed]) {
    await response(await call('/lessons/original/comments?class_id=course', user), 403);
  }
  const replacement = persisted.units[0].items.find(value => value.id === 'replacement');
  await response(await call('/student/responses/replacement', users.bob, {method: 'POST', body: {...submission(replacement, 'replacement-submit'), patch: {written: {text: 'Independent replacement response'}}}}));
  const bob = (await response(await call('/student/responses/replacement', users.bob))).response;
  assert.equal(bob.submitted_data.written.text, 'Independent replacement response');
  assert.equal(bob.published_feedback_data, null);
  assert.equal((await response(await call('/student/responses/replacement', users.alice))).response, null);
  assert.equal((await response(await call('/student/responses/original', users.removed))).response.submitted_data, null);
  const after = snapshot();
  for (const table of accepted) {
    const current = after.find(value => value.table === table.table).rows;
    for (const row of table.rows) assert.ok(current.some(value => JSON.stringify(value) === JSON.stringify(row)), 'replacement submission must retain every original work row byte-for-byte');
  }
  for (const user of [users.alice, users.excluded, users.removed]) {
    await response(await call('/student/responses/replacement/start', user, {method: 'POST', body: {class_id: 'course', assignment_version: replacement.definition_revision}}), 403);
    assert.deepEqual(snapshot(), after);
  }
});
