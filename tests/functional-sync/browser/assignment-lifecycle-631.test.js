import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createClassContent, createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

const timeout = 240000;

function phase(step, cue) {
  if (process.env.ASL_BROWSER_VERBOSE === '1') console.log('Step ' + step + '\nLook for ' + cue);
}

async function enrollStudent(session, teacher, classId, account, className) {
  const learner = await session(account);
  const invitation = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + classId + '/invitation');
  await learner.page.goto(invitation.path);
  await learner.page.locator('#coupon').fill('123');
  await learner.page.locator('#join').click();
  await learner.page.getByText(`You joined ${className}.`, {exact: true}).waitFor();
  const status = await jsonResponse(learner.context, '/api/auth/status');
  return {...learner, userId: status.user.id};
}

async function freshSession(session, account, actor) {
  const state = {cookies: (await actor.context.storageState()).cookies, origins: []};
  await actor.context.close();
  return session(account, state);
}

async function decodeTeacherClass(page, classId) {
  return page.evaluate(async id => {
    const {decodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/teacher/classes/' + id);
    if (!response.ok) throw Error('Teacher class read failed: ' + response.status);
    return decodeClass(new Uint8Array(await response.arrayBuffer()));
  }, classId);
}

async function waitTeacherClass(page, classId, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await decodeTeacherClass(page, classId);
    if (predicate(last)) return last;
    await page.waitForTimeout(500);
  }
  return last;
}

async function decodeStudentClass(page, classId) {
  if (!page.url().startsWith('http')) await page.goto('/classes');
  return page.evaluate(async id => {
    const {decodeStudentClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/student/classes/' + id);
    if (!response.ok) return {status: response.status, course: null};
    return {status: response.status, course: await decodeStudentClass(new Uint8Array(await response.arrayBuffer()))};
  }, classId);
}

function isoOffsetDays(days) {
  const date = new Date(Date.now() + days * 86400000);
  return date.toISOString().slice(0, 10);
}

async function pickCalendarDate(editor, side, isoDate) {
  const [targetYear, targetMonth, targetDay] = isoDate.split('-').map(Number);
  const targetYm = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
  const triggerIndex = side === 'start' ? 0 : 1;
  await editor.locator('.schedule-calendar-trigger').nth(triggerIndex).click();
  const panel = editor.locator('.schedule-calendar:not([hidden])');
  await panel.waitFor();
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  for (let step = 0; step < 24; step++) {
    const heading = (await panel.locator('.schedule-calendar-header strong').textContent()).trim();
    const [mName, yStr] = heading.split(/\s+/);
    const currentYm = `${Number(yStr)}-${String(monthNames.indexOf(mName) + 1).padStart(2, '0')}`;
    if (currentYm === targetYm) break;
    await panel.locator(currentYm < targetYm ? '[data-calendar-month="next"]' : '[data-calendar-month="previous"]').click();
  }
  const dayButtons = panel.locator('.schedule-calendar-day');
  const count = await dayButtons.count();
  for (let i = 0; i < count; i++) {
    const btn = dayButtons.nth(i);
    const text = (await btn.textContent()).replace(/[^\d]/g, '');
    if (Number(text) === targetDay) {
      await btn.click();
      break;
    }
  }
  await panel.waitFor({state: 'hidden'});
}

async function publishNodeRow(page, row) {
  await row.locator('[data-publication-state="draft"]').click();
  await row.getByTestId('publish-node').click();
  await row.locator('[data-publication-state="published"]').waitFor();
  await page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
}

test('ASSIGN-1 & ASSIGN-2: mixed written and video responses, edit/resubmit, teacher reply, published feedback, Review done, and fresh-session isolation', {timeout}, async t => {
  phase('1. Create published mixed-format assignment and enroll two students.', 'Assignment saves expected response format "both" and persists after reload.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const ids = await createPublishedAssignment(teacher);

  await teacher.page.locator('[data-organizer-focus="all"]').click();
  const row = contentRow(teacher.page, ids.assignmentId);
  await row.locator('.schedule-date-button').click();
  const editor = teacher.page.locator('dialog.classes-node-editor[open]');
  await editor.locator('label.classes-choice-card:has(input[value="both"])').click();
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  const persisted = await decodeTeacherClass(teacher.page, ids.classId);
  assert.equal(persisted.units[0].items[0].assessment.response_mode, 'both');

  const student = await enrollStudent(session, teacher, ids.classId, 'student', 'Functional ASL');
  const classmate = await enrollStudent(session, teacher, ids.classId, 'classmate', 'Functional ASL');

  phase('2. Student submits written-only response, edits via draft/resubmit, and adds a mixed video+text response.', 'Both responses persist in the private assignment thread.');
  await student.page.goto(studioPath(ids, 'participating'), {timeout: 60000});
  const studentStudio = student.page.locator('#unit-discussion');
  const initialWritten = 'Initial written reflection before revision.';
  const revisedWritten = 'Revised written reflection explaining my sign choices.';
  await studentStudio.locator('[data-open-composer]').click();
  await studentStudio.locator('#unit-stage-composer [contenteditable="true"]').fill(initialWritten);
  await studentStudio.locator('[data-save-draft]').click();
  const draftCard = studentStudio.locator('.unit-comment').filter({hasText: initialWritten});
  await draftCard.waitFor();

  // Edit draft written response in focused editor, save, and publish it.
  await draftCard.locator('[data-comment-edit]').click();
  await studentStudio.locator('[data-focused-text-body] [contenteditable="true"]').fill(revisedWritten);
  await studentStudio.locator('[data-comment-edit-save]').click();
  const revisedDraftCard = studentStudio.locator('.unit-comment').filter({hasText: revisedWritten});
  await revisedDraftCard.waitFor();
  await revisedDraftCard.locator('button.unit-text-button').filter({hasText: 'Publish'}).click();
  await revisedDraftCard.locator('button.unit-text-button').filter({hasText: 'To draft'}).waitFor();

  // Add a mixed video + written response using the real synthetic MP4 fixture.
  const mixedCaption = 'Signed demonstration paired with written explanation.';
  const clip = await videoPayload('standard');
  await studentStudio.locator('[data-open-composer]').click();
  await studentStudio.locator('#unit-stage-composer [contenteditable="true"]').fill(mixedCaption);
  await studentStudio.locator('[data-comment-file]').setInputFiles(clip);
  const videoPost = student.page.waitForResponse(
    res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/classes-data/lessons/' + ids.assignmentId + '/student-comments',
    {timeout: 120000}
  );
  await student.page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  assert.equal((await videoPost).status(), 200);
  await studentStudio.locator('.unit-comment').filter({hasText: mixedCaption}).locator('.unit-video-tile').waitFor({timeout: 60000});

  const discussionPath = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
  const beforeReview = await jsonResponse(student.context, discussionPath);
  const studentThread = beforeReview.student_threads.find(entry => entry.student_id === student.userId);
  assert.equal(studentThread.comments.length, 2);
  const videoComment = studentThread.comments.find(c => c.asset_id);
  assert.ok(videoComment?.asset_id && !videoComment.asset_id.startsWith('local:'));

  phase('3. Teacher replies to written response, publishes video feedback with private note, and marks Review done.', 'Student group switches to Reviewed state and persists after reload.');
  await teacher.page.goto(studioPath(ids, 'teaching'), {timeout: 60000});
  const teacherStudio = teacher.page.locator('#unit-discussion');
  await teacherStudio.getByText(revisedWritten, {exact: true}).waitFor();

  // Teacher replies to written response via real Studio UI.
  const teacherReply = 'Thoughtful written explanation — clear reasoning.';
  const teacherWrittenCard = teacherStudio.locator('.unit-comment').filter({hasText: revisedWritten});
  await teacherWrittenCard.locator('button.unit-text-button').filter({hasText: 'Reply'}).click();
  await teacherStudio.locator('#unit-stage-composer [contenteditable="true"]').fill(teacherReply);
  await teacherStudio.locator('[data-submit]').click();
  await teacherStudio.getByText(teacherReply, {exact: true}).waitFor();

  // Teacher evaluates video component with published feedback + private note.
  const publishedFeedback = 'Great clarity on the signing component.';
  const privateNote = 'Teacher-only private rubric note for grading.';
  await teacherStudio.locator('.unit-comment').filter({hasText: mixedCaption}).locator('.unit-video-tile').click();
  await teacherStudio.locator('[data-feedback]').click();
  const evalPanel = teacherStudio.locator('#studio-evaluation-panel');
  await evalPanel.locator('#studio-evaluation-feedback-note').fill(publishedFeedback);
  await evalPanel.locator('details').filter({has: teacher.page.locator('#studio-evaluation-private-note')}).locator('summary').click();
  await evalPanel.locator('#studio-evaluation-private-note').fill(privateNote);
  await evalPanel.locator('#studio-evaluation-done-feedback').click();
  const marker = teacherStudio.locator('[data-evaluation-markers] [data-feedback-id]');
  await marker.waitFor();
  const feedbackId = await marker.getAttribute('data-feedback-id');
  await marker.click();
  await evalPanel.getByTestId('publish-evaluation').click();
  await evalPanel.getByText('Feedback published.', {exact: true}).waitFor();
  await evalPanel.locator('#studio-evaluation-close-feedback').click();

  // Teacher marks student review complete (Review done).
  const reviewBtn = teacherStudio.locator('.unit-review-done').first();
  await reviewBtn.waitFor();
  await reviewBtn.click();
  await teacherStudio.locator('.is-reviewed .unit-review-done').filter({hasText: 'Reopen review'}).waitFor();

  phase('4. Verify fresh-session persistence and role isolation across teacher, student, and classmate.', 'Teacher retains Reviewed status and private note; student sees published reply/feedback only; classmate is denied.');
  const freshTeacher = await freshSession(session, 'teacher', teacher);
  const freshStudent = await freshSession(session, 'student', student);
  const freshClassmate = await freshSession(session, 'classmate', classmate);

  await freshTeacher.page.goto(studioPath(ids, 'teaching'), {timeout: 60000});
  const ftStudio = freshTeacher.page.locator('#unit-discussion');
  await ftStudio.locator('.is-reviewed .unit-review-done').filter({hasText: 'Reopen review'}).waitFor();
  await ftStudio.getByText(revisedWritten, {exact: true}).waitFor();
  await ftStudio.getByText(teacherReply, {exact: true}).waitFor();

  await freshStudent.page.goto(studioPath(ids, 'participating'));
  const fsStudio = freshStudent.page.locator('#unit-discussion');
  await fsStudio.getByText(revisedWritten, {exact: true}).waitFor();
  await fsStudio.getByText(teacherReply, {exact: true}).waitFor();
  await fsStudio.locator('.unit-comment').filter({hasText: mixedCaption}).locator('.unit-video-tile').click();
  await fsStudio.locator(`[data-evaluation-markers] [data-feedback-id="${feedbackId}"]`).click();
  assert.equal(await fsStudio.locator('#studio-evaluation-published-feedback-note').inputValue(), publishedFeedback);
  assert.equal(await fsStudio.getByText(privateNote, {exact: true}).count(), 0);
  assert.equal(JSON.stringify(await jsonResponse(freshStudent.context, discussionPath)).includes(privateNote), false);

  await freshClassmate.page.goto(studioPath(ids, 'participating'));
  const fcStudio = freshClassmate.page.locator('#unit-discussion');
  await fcStudio.locator('[data-open-composer]').waitFor();
  assert.equal(await fcStudio.getByText(revisedWritten, {exact: true}).count(), 0);
  assert.equal(await fcStudio.getByText(mixedCaption, {exact: true}).count(), 0);
  assert.equal(await fcStudio.getByText(publishedFeedback, {exact: true}).count(), 0);
  assert.equal((await freshClassmate.context.request.get('/media/' + videoComment.asset_id)).status(), 403);
});

test('ASSIGN-3: continuous/timed recording and attempt limits persist in Classes UI and project truthfully to Student Studio', {timeout}, async t => {
  phase('1. Configure continuous recording, 90s timed limit, and max 2 attempts in Classes UI.', 'Settings save cleanly and persist after full page reload.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const ids = await createPublishedAssignment(teacher);
  await teacher.page.locator('[data-organizer-focus="all"]').click();

  const row = contentRow(teacher.page, ids.assignmentId);
  await row.locator('.schedule-date-button').click();
  const editor = teacher.page.locator('dialog.classes-node-editor[open]');
  await editor.locator('[data-continuous]').check();
  await editor.locator('[data-timed]').check();
  await editor.locator('[data-limit]').fill('90');
  await editor.locator('[data-attempts]').fill('2');
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  await teacher.page.reload();
  await teacher.page.locator('[data-organizer-focus="all"]').click();
  await classRow(teacher.page, ids.classId).locator('[data-class-focus-key]').click();
  await classRow(teacher.page, ids.unitId).locator('[data-class-focus-key]').click();
  await contentRow(teacher.page, ids.assignmentId).locator('.schedule-date-button').click();
  const reopened = teacher.page.locator('dialog.classes-node-editor[open]');
  assert.equal(await reopened.locator('[data-continuous]').isChecked(), true);
  assert.equal(await reopened.locator('[data-timed]').isChecked(), true);
  assert.equal(await reopened.locator('[data-limit]').inputValue(), '90');
  assert.equal(await reopened.locator('[data-attempts]').inputValue(), '2');
  await reopened.locator('[data-cancel]').click();

  const persisted = await decodeTeacherClass(teacher.page, ids.classId);
  assert.deepEqual(persisted.units[0].items[0].assessment, {
    type: 'submission',
    response_mode: 'choice',
    continuous_recording: true,
    timed_recording: true,
    time_limit_seconds: 90,
    max_attempts: 2
  });

  phase('2. Student enrolls and verifies projected restrictions without fabricated timed attempt service.', 'Student projection matches configured rules.');
  const student = await enrollStudent(session, teacher, ids.classId, 'student', 'Functional ASL');
  const projected = await student.page.evaluate(async classId => {
    const {decodeStudentClass} = await import('/classes-data/workspace-compression-worker.js');
    const {projectStudentStudioData} = await import('/classes-data/student-studio-projection.js');
    const res = await fetch('/api/classes-data/student/classes/' + classId);
    const course = await decodeStudentClass(new Uint8Array(await res.arrayBuffer()));
    return projectStudentStudioData([course], [], Date.now()).assignments[0];
  }, ids.classId);
  assert.equal(projected.continuous_recording_only, true);
  assert.equal(projected.extra_time_seconds, 90);
  assert.equal(projected.max_attempts, 2);
});

test('ASSIGN-4: teacher configures timezone, parent window, future start, grace period, and manual closure; Student UI and API agree', {timeout}, async t => {
  phase('1. Teacher configures class timezone, parent dates, future assignment start, due date, and 2-day grace period.', 'Calculated due and final submission dates update and save.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {classId, unitId, itemId: assignmentId} = await createClassContent(teacher.page, {
    className: 'Scheduled ASL',
    unitName: 'Timing Unit',
    kind: 'assignment',
    itemName: 'Windowed Assignment',
    publish: false
  });
  const ids = {classId, unitId, assignmentId};
  await teacher.page.locator('[data-organizer-focus="all"]').click();

  // Set class timezone and parent window (yesterday -> +10 days).
  await classRow(teacher.page, classId).locator('.schedule-date-button').click();
  let editor = teacher.page.locator('dialog.classes-node-editor[open]');
  await editor.locator('[data-zone]').selectOption('America/New_York');
  await pickCalendarDate(editor, 'start', isoOffsetDays(-1));
  await pickCalendarDate(editor, 'end', isoOffsetDays(10));
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  // Set assignment future start (+2 days), due (+5 days), and grace period (2 days).
  await contentRow(teacher.page, assignmentId).locator('.schedule-date-button').click();
  editor = teacher.page.locator('dialog.classes-node-editor[open]');
  await pickCalendarDate(editor, 'start', isoOffsetDays(2));
  await pickCalendarDate(editor, 'end', isoOffsetDays(5));
  const graceInput = editor.locator('[data-editor-section="assignment-deadline"] input[type="number"]');
  await graceInput.fill('2');
  assert.ok((await editor.locator('[data-academic]').textContent()).trim().length > 0);
  assert.ok((await editor.locator('[data-cutoff]').textContent()).trim().length > 0);
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  // Publish class, unit, and assignment.
  for (const row of [classRow(teacher.page, classId), classRow(teacher.page, unitId), contentRow(teacher.page, assignmentId)]) {
    await publishNodeRow(teacher.page, row);
  }

  phase('2. Student verifies Upcoming state in Classes and disabled Starts-on control + API 403 before start.', 'Student cannot submit before effective start.');
  const student = await enrollStudent(session, teacher, classId, 'student', 'Scheduled ASL');
  await student.page.goto('/classes');
  await student.page.locator('.classes-student-title').first().click();
  await student.page.locator('.classes-student-title').filter({hasText: 'Timing Unit'}).click();
  await student.page.locator('.classes-student-status').filter({hasText: 'Upcoming'}).waitFor();

  await student.page.goto(studioPath(ids, 'participating'), {timeout: 60000});
  const openBtn = student.page.locator('#unit-discussion [data-open-composer]');
  await openBtn.waitFor();
  assert.equal(await openBtn.isDisabled(), true);
  assert.match(await openBtn.textContent(), /Starts on/i);

  const scheduledCourse = await decodeTeacherClass(teacher.page, classId);
  const scheduledItem = scheduledCourse.units[0].items[0];
  const earlyWrite = await student.context.request.post('/api/classes-data/lessons/' + assignmentId + '/student-comments', {
    data: {
      class_id: classId,
      assignment_version: scheduledItem.definition_revision,
      expected_student_revision: 0,
      client_request_id: crypto.randomUUID(),
      comments: [{id: 'early-1', body: 'Too early write', status: 'published'}]
    }
  });
  assert.equal(earlyWrite.status(), 403);
  assert.equal((await earlyWrite.json()).error?.code, 'PARTICIPATION_NOT_OPEN');

  phase('3. Teacher clears assignment start to inherit open parent window, student submits work, then teacher triggers manual closure.', 'Inherited start opens submissions; manual closure disables UI, rejects new API writes, and preserves accepted work.');
  await contentRow(teacher.page, assignmentId).locator('.schedule-date-button').click();
  editor = teacher.page.locator('dialog.classes-node-editor[open]');
  await editor.locator('[data-clear-start]').click();
  await editor.locator('[data-save]').click();
  await editor.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  await student.page.goto(studioPath(ids, 'participating'), {timeout: 60000});
  const acceptedText = 'Accepted in-window student response.';
  await student.page.locator('#unit-discussion [data-open-composer]').click();
  await student.page.locator('#unit-discussion [contenteditable="true"]').fill(acceptedText);
  await student.page.locator('#unit-discussion [data-submit]').click();
  await student.page.locator('#unit-discussion .unit-comment').filter({hasText: acceptedText}).waitFor();

  // Trigger deliberate manual closure in Classes UI via the row More menu.
  const moreMenu = contentRow(teacher.page, assignmentId).locator('.hierarchy-row-actions details.row-menu');
  await moreMenu.locator('summary').click();
  await moreMenu.locator('.row-menu-options button').filter({hasText: 'Close for Submission'}).click();
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
  await moreMenu.locator('summary').click();
  await moreMenu.locator('.row-menu-options button').filter({hasText: 'Reopen submissions'}).waitFor();
  await moreMenu.locator('summary').click();

  await student.page.goto(studioPath(ids, 'participating'), {timeout: 60000});
  const closedBtn = student.page.locator('#unit-discussion [data-open-composer]:disabled');
  await closedBtn.waitFor({timeout: 15000});
  assert.match(await closedBtn.textContent(), /Ended on/i);
  await student.page.locator('#unit-discussion').getByText(acceptedText, {exact: true}).waitFor();

  const closedCourse = await decodeTeacherClass(teacher.page, classId);
  const closedItem = closedCourse.units[0].items[0];
  const lateWrite = await student.context.request.post('/api/classes-data/lessons/' + assignmentId + '/student-comments', {
    data: {
      class_id: classId,
      assignment_version: closedItem.definition_revision,
      expected_student_revision: 1,
      client_request_id: crypto.randomUUID(),
      comments: [{id: 'late-1', body: 'Rejected after manual close', status: 'published'}]
    }
  });
  assert.equal(lateWrite.status(), 403);
  assert.equal((await lateWrite.json()).error?.code, 'PARTICIPATION_CLOSED');
  const discussion = await jsonResponse(student.context, '/api/classes-data/lessons/' + assignmentId + '/comments?class_id=' + classId + '&private=1');
  assert.equal(discussion.student_threads[0].comments.length, 1);
  assert.equal(discussion.student_threads[0].comments[0].body, acceptedText);
});

test('ASSIGN-5: Selected students access, new joiner exclusion, grant, revoke with destructive warning, fresh restore, and class removal retaining personal work', {timeout}, async t => {
  phase('1. Create published class with two published assignments and enroll Student A.', 'Both assignments start with All students access.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {classId, unitId, itemId: restrictedId} = await createClassContent(teacher.page, {
    className: 'Access ASL',
    unitName: 'Access Unit',
    kind: 'assignment',
    itemName: 'Restricted Assignment',
    publish: true
  });
  await classRow(teacher.page, unitId).locator('[data-class-focus-key]').click();
  await addClassChild(teacher.page, classRow(teacher.page, unitId), 'assignment', 'Retained Work Assignment');
  const retainedRow = teacher.page.locator(`[id="unit-panel-${unitId}"] [data-content-id]`).filter({hasText: 'Retained Work Assignment'});
  const retainedId = await retainedRow.getAttribute('data-content-id');
  await publishNodeRow(teacher.page, retainedRow);

  const studentA = await enrollStudent(session, teacher, classId, 'student', 'Access ASL');

  phase('2. Switch Restricted Assignment to Selected students and enroll Student B.', 'Newly joined Student B has no access to Restricted Assignment but sees All-students assignment.');
  await contentRow(teacher.page, restrictedId).locator('.classes-access-trigger').click();
  const accessDialog = teacher.page.locator('dialog.student-access-dialog[open]');
  await accessDialog.locator('[data-granted-list] [data-student-id]').waitFor();
  await accessDialog.locator('[data-mode-radio="selected"]').click();
  await accessDialog.locator('[data-mode-radio="selected"]:checked').waitFor();
  await accessDialog.locator('[data-footer-close]').click();
  await accessDialog.waitFor({state: 'hidden'});

  const studentB = await enrollStudent(session, teacher, classId, 'classmate', 'Access ASL');
  const studentBCourse = await decodeStudentClass(studentB.page, classId);
  assert.deepEqual(studentBCourse.course.units[0].items.map(item => item.id), [retainedId]);
  const deniedAccess = await studentB.context.request.get('/api/classes-data/lessons/' + restrictedId + '/comments?class_id=' + classId + '&private=1');
  assert.equal(deniedAccess.status(), 403);

  phase('3. Grant Student B access, submit work on both assignments, then test cancel vs confirm revoke with destructive warning.', 'Cancel preserves work; confirm permanently deletes assignment work and revokes access.');
  await contentRow(teacher.page, restrictedId).locator('.classes-access-trigger').click();
  await accessDialog.locator(`[data-denied-list] [data-student-id="${studentB.userId}"] [data-action]`).click();
  await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"]`).waitFor();
  await accessDialog.locator('[data-footer-close]').click();
  await accessDialog.waitFor({state: 'hidden'});

  // Student B submits work on Restricted Assignment (Studio) and Retained Work Assignment (response blob).
  const restrictedWork = 'Student B work that will be deleted on assignment revocation.';
  await studentB.page.goto(studioPath({classId, unitId, assignmentId: restrictedId}, 'participating'), {timeout: 60000});
  await studentB.page.locator('#unit-discussion [data-open-composer]').click();
  await studentB.page.locator('#unit-discussion [contenteditable="true"]').fill(restrictedWork);
  await studentB.page.locator('#unit-discussion [data-submit]').click();
  await studentB.page.locator('#unit-discussion .unit-comment').filter({hasText: restrictedWork}).waitFor();

  const retainedItem = studentBCourse.course.units[0].items.find(item => item.id === retainedId);
  const retainedRes = await studentB.context.request.post('/api/classes-data/student/responses/' + retainedId, {
    data: {class_id: classId, assignment_version: retainedItem.definition_revision, expected_student_revision: 0, client_request_id: crypto.randomUUID(), patch: {written: {text: 'Retained personal submission'}}}
  });
  assert.equal(retainedRes.status(), 200);

  // Teacher clicks Remove on Student B -> deliberate confirmation dialog with destructive warning.
  await contentRow(teacher.page, restrictedId).locator('.classes-access-trigger').click();
  await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"] [data-action]`).click();
  const confirmDialog = teacher.page.locator('dialog.student-access-confirm-dialog[open]');
  await confirmDialog.waitFor();
  const warningText = (await confirmDialog.locator('[data-confirm-warning]').textContent()) || '';
  assert.equal(await confirmDialog.locator('[data-confirm-warning]').isVisible(), true);
  assert.match(warningText, /permanent|delete/i);

  // Cancel preserves access and work.
  await confirmDialog.locator('[data-confirm-cancel]').click();
  await confirmDialog.waitFor({state: 'hidden'});
  assert.equal(await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"]`).count(), 1);

  // Confirm permanently deletes assignment work and revokes access.
  await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"] [data-action]`).click();
  await confirmDialog.waitFor();
  await confirmDialog.locator('[data-confirm-ok]').click();
  await confirmDialog.waitFor({state: 'hidden'});
  await accessDialog.locator(`[data-denied-list] [data-student-id="${studentB.userId}"]`).waitFor();
  await accessDialog.locator('[data-footer-close]').click();
  await accessDialog.waitFor({state: 'hidden'});

  let freshB = await freshSession(session, 'classmate', studentB);
  const afterRevokeCourse = await decodeStudentClass(freshB.page, classId);
  assert.deepEqual(afterRevokeCourse.course.units[0].items.map(item => item.id), [retainedId]);
  assert.equal((await freshB.context.request.get('/api/classes-data/lessons/' + restrictedId + '/comments?class_id=' + classId + '&private=1')).status(), 403);

  phase('4. Restore assignment access (no confirmation) and verify fresh start; then remove Student B from class and verify personal work retention.', 'Restored access starts fresh; class removal revokes online class access while retaining accepted personal work.');
  await contentRow(teacher.page, restrictedId).locator('.classes-access-trigger').click();
  await accessDialog.locator(`[data-denied-list] [data-student-id="${studentB.userId}"] [data-action]`).click();
  await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"]`).waitFor();
  assert.equal(await teacher.page.locator('dialog.student-access-confirm-dialog[open]').count(), 0);
  await accessDialog.locator('[data-footer-close]').click();
  await accessDialog.waitFor({state: 'hidden'});

  freshB = await freshSession(session, 'classmate', freshB);
  await freshB.page.goto(studioPath({classId, unitId, assignmentId: restrictedId}, 'participating'), {timeout: 60000});
  await freshB.page.locator('#unit-discussion [data-open-composer]').waitFor();
  assert.equal(await freshB.page.locator('#unit-discussion').getByText(restrictedWork, {exact: true}).count(), 0);

  // Remove Student B from the class via Class Student Access dialog.
  await classRow(teacher.page, classId).locator('.classes-access-trigger').click();
  await accessDialog.locator(`[data-granted-list] [data-student-id="${studentB.userId}"] [data-action]`).click();
  await confirmDialog.waitFor();
  await confirmDialog.locator('[data-confirm-ok]').click();
  await confirmDialog.waitFor({state: 'hidden'});
  await accessDialog.locator(`[data-denied-list] [data-student-id="${studentB.userId}"]`).waitFor();
  await accessDialog.locator('[data-footer-close]').click();
  await accessDialog.waitFor({state: 'hidden'});

  freshB = await freshSession(session, 'classmate', freshB);
  const removedClassRead = await decodeStudentClass(freshB.page, classId);
  assert.ok([403, 404].includes(removedClassRead.status), 'Removed student must be denied class read, got ' + removedClassRead.status);
  const retainedRead = await jsonResponse(freshB.context, '/api/classes-data/student/responses/' + retainedId);
  assert.equal(retainedRead.response.submitted_data.written.text, 'Retained personal submission');
  // Student A remains unaffected.
  const studentARead = await decodeStudentClass(studentA.page, classId);
  assert.equal(studentARead.status, 200);
});

test('ASSIGN-6: Library UI link, student start, protected Library edit splits cleanly, repeated edit preserves old snapshots, non-protected edit does not split', {timeout}, async t => {
  phase('1. Create assignment in Assignment Library with initial v1 instructions via embedded Studio Authoring.', 'Library entry saves v1 instructions cleanly.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  await teacher.page.goto('/library?type=assignment');
  await teacher.page.locator('[data-create-template]:enabled').click();
  const libEditor = teacher.page.locator('dialog.classes-node-editor[open]');
  await libEditor.locator('[data-name]').fill('Linked Library Prompt');
  await libEditor.locator('[data-save]').click();
  await libEditor.waitFor({state: 'detached'});
  await teacher.page.locator('[data-studio-open]:visible').first().waitFor();

  await teacher.page.locator('[data-studio-open]:visible').first().click();
  const author = teacher.page.locator('[data-authoring]');
  await author.waitFor({state: 'visible'});
  await author.locator('[data-add-instruction]:visible').click();
  const authorEditor = author.locator('[data-authoring-editor]');
  await authorEditor.waitFor({state: 'visible'});
  await authorEditor.locator('[contenteditable="true"]').fill('Library instructions v1');
  await authorEditor.locator('[data-submit]').click();
  await author.locator('[data-comments]').getByText('Library instructions v1', {exact: true}).waitFor({state: 'visible'});
  await authorEditor.waitFor({state: 'hidden'});
  await teacher.page.locator('[data-authoring-back]').click();
  await author.waitFor({state: 'hidden'});

  phase('2. Link the Library assignment into a published class, enroll Alice and Bob, Alice starts work, and Carol joins.', 'Alice has durable participation; Bob has not started.');
  await teacher.page.goto('/classes');
  await teacher.page.locator('#add-class').click();
  let dlg = teacher.page.locator('dialog.classes-node-editor[open]');
  await dlg.locator('[data-name]').fill('Library Split ASL');
  await dlg.locator('[data-save]').click();
  await dlg.waitFor({state: 'detached'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  const classId = await teacher.page.locator('.class-accordion-row[data-accordion-id]').getAttribute('data-accordion-id');
  await classRow(teacher.page, classId).locator('[data-class-focus-key]').click();
  await addClassChild(teacher.page, classRow(teacher.page, classId), 'unit', 'Linked Unit');
  const unitId = await teacher.page.locator(`[id="class-panel-${classId}"] .unit-accordion-row[data-accordion-id]`).getAttribute('data-accordion-id');
  await classRow(teacher.page, unitId).locator('[data-class-focus-key]').click();

  // Link assignment from Assignment Library via Library picker.
  const addMenu = classRow(teacher.page, unitId).getByTestId('add-assignment-menu');
  await addMenu.locator('summary').click();
  await addMenu.locator('.row-menu-options button').last().click();
  await teacher.page.locator('dialog [data-link]').click();
  await teacher.page.getByRole('dialog').waitFor({state: 'hidden'});
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  const originalId = await teacher.page.locator(`[id="unit-panel-${unitId}"] [data-content-id]`).getAttribute('data-content-id');
  await teacher.page.locator('[data-organizer-focus="all"]').click();
  for (const row of [classRow(teacher.page, classId), classRow(teacher.page, unitId), contentRow(teacher.page, originalId)]) {
    await publishNodeRow(teacher.page, row);
  }

  const alice = await enrollStudent(session, teacher, classId, 'student', 'Library Split ASL');
  const bob = await enrollStudent(session, teacher, classId, 'classmate', 'Library Split ASL');

  // Alice starts and submits work on v1.
  const aliceWork = 'Alice v1 submission on linked assignment.';
  await alice.page.goto(studioPath({classId, unitId, assignmentId: originalId}, 'participating'), {timeout: 60000});
  await alice.page.locator('#unit-discussion').getByText('Library instructions v1', {exact: true}).waitFor();
  await alice.page.locator('#unit-discussion [data-open-composer]').click();
  await alice.page.locator('#unit-discussion [contenteditable="true"]').fill(aliceWork);
  await alice.page.locator('#unit-discussion [data-submit]').click();
  await alice.page.locator('#unit-discussion .unit-comment').filter({hasText: aliceWork}).waitFor();

  phase('3. Update protected instructions to v2 in Assignment Library and reconcile in Classes.', 'Original detaches for Alice (v1); linked sibling replacement appears for Bob (v2); newly joined Carol is excluded from both.');
  await teacher.page.goto('/library?type=assignment');
  await teacher.page.locator('[data-studio-open]:visible').first().click();
  await author.waitFor({state: 'visible'});
  await author.locator('[data-add-instruction]:visible').click();
  await authorEditor.waitFor({state: 'visible'});
  await authorEditor.locator('[contenteditable="true"]').fill('Library instructions v2');
  await authorEditor.locator('[data-submit]').click();
  await author.locator('[data-comments]').getByText('Library instructions v2', {exact: true}).waitFor({state: 'visible'});
  await authorEditor.waitFor({state: 'hidden'});
  await teacher.page.locator('[data-authoring-back]').click();
  await author.waitFor({state: 'hidden'});

  // Return to Classes so linked Library reconciliation runs without Studio-dependent reconciliation.
  await teacher.page.goto('/classes');
  await teacher.page.locator('[data-organizer-focus="all"]').click();
  const afterSplit1 = await waitTeacherClass(teacher.page, classId, course => course.units[0].items.length === 2, 30000);
  const splitSummary = JSON.stringify(afterSplit1.units[0].items.map(i => ({id: i.id, reuse_mode: i.reuse_mode || null, library_id: i.library_id || null, bodies: (i.comments || []).map(c => c.body)})));
  assert.equal(afterSplit1.units[0].items.length, 2, splitSummary);
  const [preservedV1, siblingV2] = afterSplit1.units[0].items;
  assert.equal(preservedV1.id, originalId, splitSummary);
  assert.equal(preservedV1.reuse_mode || null, null, splitSummary);
  assert.equal(siblingV2.reuse_mode, 'link', splitSummary);
  assert.notEqual(siblingV2.id, originalId, splitSummary);

  // Newly joining Carol must NOT receive access to either split assignment.
  const carol = await enrollStudent(session, teacher, classId, 'student2', 'Library Split ASL');

  const freshAlice = await freshSession(session, 'student', alice);
  const freshBob = await freshSession(session, 'classmate', bob);
  const freshCarol = await freshSession(session, 'student2', carol);

  const aliceCourse = await decodeStudentClass(freshAlice.page, classId);
  const bobCourse = await decodeStudentClass(freshBob.page, classId);
  const carolCourse = await decodeStudentClass(freshCarol.page, classId);
  assert.deepEqual(aliceCourse.course.units[0].items.map(i => i.id), [originalId]);
  assert.deepEqual(bobCourse.course.units[0].items.map(i => i.id), [siblingV2.id]);
  assert.deepEqual(carolCourse.course.units[0].items.map(i => i.id), []);

  // Verify Alice still sees v1 and her preserved work; Bob sees v2.
  await freshAlice.page.goto(studioPath({classId, unitId, assignmentId: originalId}, 'participating'), {timeout: 60000});
  await freshAlice.page.locator('#unit-discussion').getByText('Library instructions v1', {exact: true}).waitFor();
  await freshAlice.page.locator('#unit-discussion').getByText(aliceWork, {exact: true}).waitFor();
  assert.equal(await freshAlice.page.locator('#unit-discussion').getByText('Library instructions v2', {exact: true}).count(), 0);

  await freshBob.page.goto(studioPath({classId, unitId, assignmentId: siblingV2.id}, 'participating'), {timeout: 60000});
  await freshBob.page.locator('#unit-discussion').getByText('Library instructions v2', {exact: true}).waitFor();
  assert.equal(await freshBob.page.locator('#unit-discussion').getByText(aliceWork, {exact: true}).count(), 0);

  phase('4. Non-protected edit in Assignment Library does not split; repeated protected edit leaves v1 untouched.', 'Expected response format change updates in place; subsequent v3 edit leaves Alice v1 untouched.');
  // Non-protected edit in Assignment Library: change expected_response_format (does NOT split).
  await teacher.page.goto('/library?type=assignment');
  await teacher.page.locator('[data-title]').first().click();
  dlg = teacher.page.locator('dialog.classes-node-editor[open]');
  await dlg.locator('label.classes-choice-card:has(input[value="written"])').click();
  await dlg.locator('[data-save]').click();
  await dlg.waitFor({state: 'detached'});
  await teacher.page.locator('[data-studio-open]:visible').first().waitFor();

  await teacher.page.goto('/classes');
  await teacher.page.locator('[data-organizer-focus="all"]').click();
  await teacher.page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
  const afterNonProtected = await decodeTeacherClass(teacher.page, classId);
  assert.equal(afterNonProtected.units[0].items.length, 2, 'Non-protected Library edit must not create a new split');

  // Bob starts work on siblingV2, then teacher makes a second protected edit (v3) in Assignment Library.
  const bobWork = 'Bob v2 submission before v3 update.';
  await freshBob.page.locator('#unit-discussion [data-open-composer]').click();
  await freshBob.page.locator('#unit-discussion [contenteditable="true"]').fill(bobWork);
  await freshBob.page.locator('#unit-discussion [data-submit]').click();
  await freshBob.page.locator('#unit-discussion .unit-comment').filter({hasText: bobWork}).waitFor();

  await teacher.page.goto('/library?type=assignment');
  await teacher.page.locator('[data-studio-open]:visible').first().click();
  await author.waitFor({state: 'visible'});
  await author.locator('[data-add-instruction]:visible').click();
  await authorEditor.waitFor({state: 'visible'});
  await authorEditor.locator('[contenteditable="true"]').fill('Library instructions v3');
  await authorEditor.locator('[data-submit]').click();
  await author.locator('[data-comments]').getByText('Library instructions v3', {exact: true}).waitFor({state: 'visible'});
  await authorEditor.waitFor({state: 'hidden'});
  await teacher.page.locator('[data-authoring-back]').click();
  await author.waitFor({state: 'hidden'});

  await teacher.page.goto('/classes');
  await teacher.page.locator('[data-organizer-focus="all"]').click();
  const afterSplit2 = await waitTeacherClass(teacher.page, classId, course => {
    const v2 = course.units[0].items.find(i => i.id === siblingV2.id);
    return Boolean(v2 && !v2.reuse_mode && !v2.library_id);
  }, 30000);
  const v2Item = afterSplit2.units[0].items.find(i => i.id === siblingV2.id);
  assert.equal(v2Item?.reuse_mode || null, null);
  assert.equal(v2Item?.library_id || null, null);
  assert.equal(afterSplit2.units[0].items.length, 2, 'No replacement is created when no authorized not-started students remain');
  assert.equal(JSON.stringify(afterSplit2.units[0].items[0].comments).includes('Library instructions v3'), false);
  assert.equal(JSON.stringify(afterSplit2.units[0].items[1].comments).includes('Library instructions v3'), false);
});
