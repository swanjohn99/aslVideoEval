import test from 'node:test';
import assert from 'node:assert/strict';
import {assignment, courseFor, fixture, gzip, now, saveCourse, submission} from './fixture.mjs';
import {canReadCommentVideo} from '../../cloudflare/response-comment-blobs.js';

const canonicalComment = ({id, itemId = 'original', studentId, authorId, authorRole, purpose, status = 'published', assetId = null, text = ''}) => ({
  id,
  owner: {scope: 'class', classId: 'course', itemId, ...(studentId ? {studentId} : {})},
  authorId,
  authorRole,
  purpose,
  content: {
    richText: text ? [{type: 'p', children: [{type: 'text', text}]}] : [],
    videos: assetId ? [{instanceId: `vi-${id}`, assetId}] : []
  },
  status,
  parentId: null,
  videoInstanceId: null,
  timestampMs: null,
  createdAt: now,
  updatedAt: now
});

test('removed students retain only their own assignment thread and public feedback, read-only', async t => {
  const {db, env, users, enroll, call, snapshot} = fixture(t);
  const item = await assignment();
  await saveCourse(env, courseFor(item));
  const path = '/lessons/original/comments';
  const save = (user, revision) => call('/lessons/original/student-comments', user, {
    method: 'POST',
    body: {
      class_id: 'course',
      assignment_version: item.definition_revision,
      expected_student_revision: revision,
      client_request_id: 'save-' + user.id + revision,
      comments: [canonicalComment({id: user.id, studentId: user.id, authorId: user.id, authorRole: 'student', purpose: 'discussion', text: user.id})]
    }
  });
  for (const user of [users.alice, users.bob]) {
    enroll(user.id);
    assert.equal((await save(user, 0)).status, 200);
    if (user.id === 'alice') {
      assert.equal((await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item)})).status, 200);
    }
    const replies = [
      canonicalComment({id: 'returned', studentId: user.id, authorId: 'teacher', authorRole: 'teacher', purpose: 'reply', assetId: user.id + '-reply'}),
      canonicalComment({id: 'unpublished', studentId: user.id, authorId: 'teacher', authorRole: 'teacher', purpose: 'reply', assetId: 'draft', status: 'draft'})
    ];
    db.prepare('UPDATE lesson_student_comment_blobs SET teacher_replies_data=?,teacher_revision=2 WHERE student_id=?')
      .run(gzip({schemaVersion: 2, comments: replies}), user.id);
  }
  db.prepare(`INSERT INTO lesson_teacher_comment_blobs(lesson_id,class_id,teacher_id,teacher_comments_data,revision,updated_at)
    VALUES('original','course','teacher',?,5,?)`).run(
    gzip({schemaVersion: 2, comments: [canonicalComment({id: 'prompt', authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', assetId: 'instruction'})]}),
    now
  );
  const media = id => canReadCommentVideo(env.DB, 'alice', {id, owner_id: 'teacher'}, {allowExpired: true});
  assert.equal(await media('instruction'), true);
  assert.equal(await media('bob-reply'), false);
  assert.equal(await media('alice-reply'), true);
  const before = snapshot();
  const removed = await call('/teacher/classes/course/members', users.teacher, {method: 'DELETE', body: {user_ids: ['alice', 'removed']}});
  assert.equal(removed.status, 200);
  const read = async suffix => {
    const response = await call(path + suffix);
    assert.equal(response.status, 200);
    return response.json();
  };
  const result = await read('?class_id=course');
  assert.equal(result.comments_private, true);
  assert.deepEqual(result.teacher_comments, []);
  assert.equal(result.teacher_revision, 0);
  assert.deepEqual(result.student_threads.map(row => row.student_id), ['alice']);
  const [own] = result.student_threads;
  assert.deepEqual(own.replies.map(reply => reply.content.videos[0].assetId), ['alice-reply']);
  assert.deepEqual((await read('?class_id=course&student_ids=bob')).student_threads, []);
  const revisions = await read('/revisions?class_id=course');
  assert.equal(revisions.teacher_revision, 0);
  assert.deepEqual(revisions.student_revisions.map(r => [r.student_id, r.teacher_revision]), [['alice', 2]]);
  for (const id of ['alice-reply']) assert.equal(await media(id), true, id);
  for (const id of ['instruction', 'bob-reply', 'draft']) assert.equal(await media(id), false, id);
  assert.equal(await canReadCommentVideo(env.DB, 'alice', {id: 'alice-reply', owner_id: 'teacher'}), false);
  assert.equal((await save(users.alice, 1)).status, 403);
  assert.equal((await call(path + '?class_id=course', users.excluded)).status, 403);
  assert.deepEqual(snapshot(), before);
  db.prepare("DELETE FROM assignment_response_blobs WHERE student_id='alice'").run();
  assert.equal((await call(path + '?class_id=course&private=1')).status, 403);
  assert.equal(await media('alice-reply'), false);
});
