import test from 'node:test';
import assert from 'node:assert/strict';
import {classRow, createClassContent, syntheticVideo} from './classroom-functional/support.mjs';
import {classroomBrowser, openWriting, jsonResponse} from './helpers/classroom-browser.mjs';

test('classroom lifecycle preserves a private submission and published feedback across sessions', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const page = teacher.page;
  const {classId, unitId, itemId} = await createClassContent(page, {
    className: 'Lifecycle ASL',
    unitName: 'Greetings',
    kind: 'assignment',
    itemName: 'Introduce yourself',
    publish: true
  });
  const invitationResponse = await teacher.context.request.get('/api/classes-data/teacher/classes/' + classId + '/invitation');
  assert.equal(invitationResponse.status(), 200, await invitationResponse.text());
  const invitation = await invitationResponse.json();
  await student.page.goto(invitation.path);
  await student.page.locator('#coupon').fill('123');
  await student.page.locator('#join').click();
  await student.page.getByText("You've joined the class!", {exact: true}).waitFor();
  const {assignmentId, studentId} = await openWriting(student.page, classId);
  assert.equal(assignmentId, itemId);
  const writing = 'Hello, my name is Alex. This is my classroom response.';
  const feedback = 'Clear introduction. Keep your handshape consistent.';
  await student.page.locator('main textarea').fill(writing);
  await student.page.locator('[data-written-submit]').click();
  await student.page.getByText(writing, {exact: true}).waitFor();

  const upload = await syntheticVideo(student.page);
  await student.page.goto('/studio?view=participating&class=' + classId + '&unit=' + unitId + '&assignment=' + itemId);
  const studentStudio = student.page.locator('#unit-discussion');
  await studentStudio.locator('[data-open-composer]').click();
  await studentStudio.locator('[data-comment-file]').setInputFiles(upload);
  const acceptedVideo = student.page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/classes-data/student/responses/' + itemId, {timeout: 120000});
  await student.page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  assert.equal((await acceptedVideo).status(), 200);
  await studentStudio.locator('.unit-comment:has(.unit-video-tile)').waitFor();

  const teacherPath = '/api/classes-data/teacher/responses/' + assignmentId + '/' + studentId;
  const studentPath = '/api/classes-data/student/responses/' + assignmentId;
  const submitted = (await jsonResponse(teacher.context, teacherPath)).response;
  assert.ok(JSON.stringify(submitted.submitted_data.comments).includes(writing));
  const videoComment = submitted.submitted_data.comments.find(c => c.purpose === 'videoSubmission');
  const videoInstanceId = videoComment.content.videos[0].instanceId;
  assert.ok(submitted.submitted_at);
  const draftAnn = {
    id: 'fb-ann-1',
    purpose: 'timedFeedback',
    videoInstanceId,
    timestampMs: 0,
    content: {richText: [{type: 'p', children: [{type: 'text', text: feedback}]}], videos: []},
    status: 'draft',
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  // Evaluation uses the real authenticated Worker API, not a mock teacher UI.
  const draft = await jsonResponse(teacher.context, teacherPath + '/feedback', {method: 'POST', data: {
    expected_teacher_revision: 0, client_request_id: crypto.randomUUID(),
    teacher_feedback: {schemaVersion: 2, comments: [], annotations: [draftAnn]}, publish: false
  }});
  assert.equal(draft.locked, true);
  const beforePublication = (await jsonResponse(student.context, studentPath)).response;
  assert.equal(beforePublication.published_feedback_data, null);
  assert.equal('teacher_feedback_data' in beforePublication, false);
  const published = await jsonResponse(teacher.context, teacherPath + '/feedback', {method: 'POST', data: {
    expected_teacher_revision: draft.teacher_revision, client_request_id: crypto.randomUUID(),
    teacher_feedback: {schemaVersion: 2, comments: [], annotations: [{...draftAnn, status: 'published'}]},
    publish: true, publish_all: true
  }});
  assert.ok(published.published_at);

  const teacherState = await teacher.context.storageState();
  const studentState = await student.context.storageState();
  await teacher.context.close();
  await student.context.close();
  // New contexts have no old tabs or IndexedDB: feedback must come from D1.
  const reopenedTeacher = await session('teacher', teacherState);
  const reopenedStudent = await session('student', studentState);
  await reopenedTeacher.page.goto('/classes');
  await reopenedTeacher.page.locator('[data-organizer-focus="all"]').click();
  await classRow(reopenedTeacher.page, classId).locator('[data-title]').waitFor();
  const saved = (await jsonResponse(reopenedTeacher.context, teacherPath)).response;
  assert.ok(JSON.stringify(saved.submitted_data.comments).includes(writing));
  assert.ok(JSON.stringify(saved.teacher_feedback_data.annotations).includes(feedback));
  assert.ok(JSON.stringify(saved.published_feedback_data.annotations).includes(feedback));
  await reopenedStudent.page.goto('/studio?view=participating&class=' + classId + '&unit=' + unitId + '&assignment=' + itemId);
  await reopenedStudent.page.getByText(writing, {exact: true}).waitFor();
  await reopenedStudent.page.locator('.unit-comment .unit-video-tile').click();
  await reopenedStudent.page.locator('[data-evaluation-markers] [data-feedback-id="fb-ann-1"]').click();
  assert.equal(await reopenedStudent.page.getByRole('textbox', {name: 'Published text feedback (read-only)'}).inputValue(), feedback);
  assert.equal('teacher_feedback_data' in (await jsonResponse(reopenedStudent.context, studentPath)).response, false);

  // Another enrolled student has class access but cannot read this response.
  const stranger = await session('classmate');
  const joined = await jsonResponse(stranger.context, '/api/class-invitations/' + new URL(invitation.url).searchParams.get('code'), {
    method: 'POST', data: {coupon: '123'}
  });
  assert.equal(joined.state, 'member');
  const denied = await stranger.context.request.get(teacherPath);
  assert.equal(denied.status(), 403, await denied.text());
  const own = await jsonResponse(stranger.context, studentPath + '?student_id=' + studentId);
  assert.equal(own.response, null);
  assert.equal(JSON.stringify(own).includes(writing), false);
  assert.equal(JSON.stringify(own).includes(feedback), false);
});
