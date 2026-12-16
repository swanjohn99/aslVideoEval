import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommentController} from '../../web/classes-data/comment-controller.js';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';

const path = '/api/classes-data/lessons/l/comments?class_id=c';
const revisions = '/api/classes-data/lessons/l/comments/revisions?class_id=c';
const state = {teacher_revision: 1, comments_private: true, student_threads: []};

function transport() {
  const calls = [];
  return {
    calls,
    async request(url) {
      calls.push(url);
      if (url === path) return structuredClone(state);
      assert.equal(url, revisions);
      return {teacher_revision: 1, comments_private: true, student_revisions: []};
    },
  };
}

test('teacher verification expires at 5000 ms and unchanged metadata renews it', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 10000});
  const {calls, request} = transport();
  const controller = createCommentController({accountId: 'teacher', isTeacher: true, channelFactory: null, request});
  t.after(() => controller.close());
  await controller.load(path);
  for (let n = 1; n <= 2; n++) {
    t.mock.timers.tick(4999);
    assert.deepEqual(await controller.load(path), state);
    assert.equal(calls.length, n);
    t.mock.timers.tick(1);
    await controller.load(path);
    assert.equal(calls.length, n + 1);
  }
  assert.deepEqual(calls, [path, revisions, revisions]);
});

test('failed forced verification serves offline state but the next read retries immediately', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 10000});
  const {calls, request} = transport();
  let fail = true;
  const controller = createCommentController({
    accountId: 'teacher', isTeacher: true, channelFactory: null,
    async request(url) {
      if (fail && url === revisions) {
        fail = false;
        throw new TypeError('offline');
      }
      return request(url);
    },
  });
  t.after(() => controller.close());
  await controller.load(path);
  assert.deepEqual(await controller.load(path, {force: true}), state);
  assert.equal(fail, false);
  await controller.load(path);
  assert.deepEqual(calls, [path, revisions]);
});

test('Studio storage wires the default clock and separates teacher reuse from student checks', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 10000});
  const storage = new CloudflareStorage();
  storage.user = {id: 'account'};
  const {calls, request} = transport();
  const teacher = storage.getCommentController(true, request);
  const student = storage.getCommentController(false, request);
  t.after(() => { teacher.close(); student.close(); });
  await teacher.load(path);
  await storage.getCommentController(true, request).load(path);
  assert.deepEqual(calls, [path]);
  await student.load(path);
  await student.load(path);
  assert.deepEqual(calls, [path, path, revisions]);
  t.mock.timers.tick(5000);
  await teacher.load(path);
  assert.deepEqual(calls, [path, path, revisions, revisions]);
});
