import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore, isProtectedDomainPin} from '../web/browser-media-store.js';
import {createCommentController} from '../web/classes-data/comment-controller.js';
import {acceptLessonVideoComment} from '../web/unit-discussion.js';

function setup(t, request) {
  const accountId = 'teacher';
  const store = createBrowserMediaStore({accountId, indexedDB: new IDBFactory()});
  const mediaSession = {
    store, userId: accountId, ready: Promise.resolve(),
    saveLocal: ({blob}) => store.saveLocal({blob, owner: accountId}),
    acceptMedia: args => store.acceptMedia({...args, owner: accountId})
  };
  const controller = createCommentController({
    accountId, isTeacher: true, mediaSession, request, autoFlush: false, channelFactory: null
  });
  t.after(() => { controller.close(); store.close(); });
  const options = {
    file: new File(['clip'], 'reply.webm', {type: 'video/webm'}),
    storage: {mediaSession, records: new Map()}, commentController: controller,
    userId: accountId, isTeacher: true, selected: {id: 'lesson', class_id: 'class', allow_video_comments: true},
    intent: {parentId: 'question', studentId: 'student', videoInstanceId: 'prompt'}, capturedMs: 4000
  };
  return {controller, store, options};
}

test('video reply retains the captured lesson, student, timestamp and request across retry', async t => {
  const calls = [];
  const {controller, store, options} = setup(t, async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({path, body});
    if (calls.length === 1) throw Object.assign(Error('Offline'), {status: 503});
    return {teacher_revision: 1, replies: body.replies};
  });
  const accepted = await acceptLessonVideoComment(options);
  options.selected = {id: 'other', class_id: 'other'};
  await controller.flushPending();
  assert.equal(calls.length, 0);
  await store.completeJob(accepted.jobId, {asset_id: 'video'}, 'teacher');
  await controller.flushPending();
  assert.equal(calls.length, 1);
  assert.ok((await store.getMedia(accepted.mediaId, 'teacher')).pins.some(isProtectedDomainPin));
  await controller.flushPending();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  const {path, body} = calls[1];
  assert.equal(path, '/api/classes-data/lessons/lesson/student-comments/student/replies');
  assert.equal(body.class_id, 'class');
  assert.equal(body.expected_teacher_revision, 0);
  assert.equal(body.client_request_id, accepted.clientRequestId);
  assert.equal(body.replies.length, 1);
  assert.equal(body.replies[0].parentId, 'question');
  assert.equal(body.replies[0].timestampMs, 4000);
  assert.equal(body.replies[0].content.videos[0].assetId, 'video');
  await controller.recover();
  assert.equal(calls.length, 2);
  assert.equal((await store.getMedia(accepted.mediaId, 'teacher')).pins.some(isProtectedDomainPin), false);
});

test('teacher standalone video is rejected before local acceptance', async t => {
  const {options, store} = setup(t, assert.fail);
  await assert.rejects(acceptLessonVideoComment({...options, intent: {}}), {code: 'FORBIDDEN', status: 403});
  assert.deepEqual(await store.listJobs('teacher'), []);
});

test('permanent rejection retains one review item and stops automatic retry', async t => {
  let attempts = 0;
  const {options, store, controller} = setup(t, async () => {
    attempts++;
    throw Object.assign(Error('Permission lost'), {code: 'FORBIDDEN', status: 403});
  });
  const accepted = await acceptLessonVideoComment(options);
  await store.completeJob(accepted.jobId, {asset_id: 'video'}, 'teacher');
  await controller.flushPending();
  await controller.flushPending();
  assert.equal(attempts, 1);
  assert.equal((await controller.listReviewItems()).length, 1);
  assert.ok((await store.getMedia(accepted.mediaId, 'teacher')).pins.some(isProtectedDomainPin));
});
