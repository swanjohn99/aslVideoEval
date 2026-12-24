import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../classroom-functional/support.mjs';
import {items, player, tile} from '../helpers/studio-video.mjs';
import {
  acquireStudentSubmission,
  acquireTeacherInstruction,
  activeMediaConfig,
  verifyAcceptedMediaPlayback,
} from '../helpers/media-acquisition.mjs';

const TIMEOUT = 180000;

async function authOnlyState(context) {
  return {cookies: (await context.storageState()).cookies, origins: []};
}

async function enrollLearner(teacher, learner, classId) {
  const invite = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + classId + '/invitation');
  const code = new URL(invite.url).searchParams.get('code');
  await jsonResponse(learner.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST',
    data: {coupon: '123'},
  });
}

test('student submission journey preserves accepted asset, native playback, seek and role isolation across media modes', {timeout: TIMEOUT}, async t => {
  const {mode} = activeMediaConfig();
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const classmate = await session('classmate');
  const ids = await createPublishedAssignment(teacher);
  await enrollLearner(teacher, student, ids.classId);
  await enrollLearner(teacher, classmate, ids.classId);

  const body = 'Shared media-mode student submission (' + mode + ').';
  await student.page.goto(studioPath(ids, 'participating'));
  await acquireStudentSubmission(student.page, {assignmentId: ids.assignmentId, body, fixture: 'short', captureMs: 2500});

  const discussionPath = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
  const submitted = await jsonResponse(student.context, discussionPath);
  const studentId = (await jsonResponse(student.context, '/api/auth/status')).user.id;
  const thread = submitted.student_threads.find(row => row.student_id === studentId);
  assert.equal(thread?.comments.length, 1);
  const assetId = thread.comments[0].asset_id;
  assert.ok(assetId && !assetId.startsWith('local:'), 'Expected server-accepted asset_id');

  const mediaResponse = await student.context.request.get('/media/' + assetId);
  assert.equal(mediaResponse.status(), 200);
  const mediaBytes = await mediaResponse.body();
  assert.ok(mediaBytes.length > 0, 'Expected non-empty accepted media bytes');
  assert.equal((await classmate.context.request.get('/media/' + assetId)).status(), 403);

  // Fresh student session (cookies only, no IndexedDB) verifies persistence + native seek/playback.
  const studentState = await authOnlyState(student.context);
  await student.context.close();
  const reopenedStudent = await session('student', studentState);
  await reopenedStudent.page.goto(studioPath(ids, 'participating'));
  await reopenedStudent.page.locator(tile).click();
  await verifyAcceptedMediaPlayback(reopenedStudent.page, player, {
    assetId,
    seekSeconds: 1.0,
    minDurationSeconds: 1.5,
    mode,
  });
});

test('teacher instruction journey persists accepted video and plays cleanly for students across media modes', {timeout: TIMEOUT}, async t => {
  const {mode} = activeMediaConfig();
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const ids = await createPublishedAssignment(teacher);
  await enrollLearner(teacher, student, ids.classId);

  await acquireTeacherInstruction(teacher.page, {fixture: 'short', captureMs: 2500});
  const [instruction] = (await items({teacher, ids}))[0].comments;
  assert.ok(instruction?.asset_id && !instruction.asset_id.startsWith('local:'), 'Expected accepted instruction asset_id');

  const teacherMedia = await teacher.context.request.get('/media/' + instruction.asset_id);
  assert.equal(teacherMedia.status(), 200);
  assert.ok((await teacherMedia.body()).length > 0, 'Expected non-empty instruction media bytes');

  // Fresh student session opens Studio and plays/seeks the teacher's instruction video.
  const studentState = await authOnlyState(student.context);
  await student.context.close();
  const reopenedStudent = await session('student', studentState);
  await reopenedStudent.page.goto(studioPath(ids, 'participating'));
  await reopenedStudent.page.locator(tile).click();
  await verifyAcceptedMediaPlayback(reopenedStudent.page, player, {
    assetId: instruction.asset_id,
    seekSeconds: 1.0,
    minDurationSeconds: 1.5,
    mode,
  });
});
