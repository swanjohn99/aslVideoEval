import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../classroom-functional/support.mjs';
import {videoPayload} from './mp4-helper.mjs';
import {correction, player, seek, tile} from '../helpers/studio-video.mjs';
import {
  acquireStudentSubmission,
  activeMediaConfig,
  recordInUnifiedDialog,
  verifyAcceptedMediaPlayback,
} from '../helpers/media-acquisition.mjs';

const TIMEOUT = 240000;
const marker = '[data-evaluation-markers] button';
const field = '#studio-evaluation-';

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

async function attachTeacherCorrectionVideo(page, {fixture = 'short', captureMs = 2500} = {}) {
  const {mode} = activeMediaConfig();
  if (mode === 'upload') {
    const chooser = page.waitForEvent('filechooser');
    await page.locator(field + 'editor-upload').click();
    await (await chooser).setFiles(await videoPayload(fixture));
  } else {
    await page.locator(field + 'editor-record').click();
    await recordInUnifiedDialog(page, {captureMs});
  }
  await page.locator(correction).waitFor({state: 'visible', timeout: 60000});
}

async function submitStudentVideoOffline(page, context, {body, fixture = 'short', captureMs = 2500} = {}) {
  const {mode} = activeMediaConfig();
  const studio = page.locator('#unit-discussion');
  await studio.locator('[data-open-composer]').click();
  if (body) await studio.locator('[contenteditable="true"]').fill(body);
  if (mode === 'upload') {
    await studio.locator('[data-comment-file]').setInputFiles(await videoPayload(fixture));
    await context.setOffline(true);
    await page.locator('dialog.student-record-dialog button.primary').click();
    return;
  }
  // Studio has no offline service worker, so record/inspect completes before
  // connectivity drops prior to Save (ensuring lazy-loaded mediabunny.mjs is loaded).
  await studio.locator('[data-record-feedback]').click();
  const dialog = page.locator('dialog.unified-record-dialog');
  await dialog.waitFor({state: 'visible'});
  const config = activeMediaConfig();
  await page.waitForFunction(() => {
    const dlg = document.querySelector('dialog.unified-record-dialog');
    const startBtn = dlg?.querySelector(':scope > div:last-of-type button:nth-of-type(1)');
    return Boolean(startBtn && !startBtn.disabled && !startBtn.hidden);
  }, undefined, {timeout: config.promptTimeoutMs});
  const controls = dialog.locator(':scope > div:last-of-type');
  await controls.locator('button').nth(0).click();
  await controls.locator('button').nth(1).waitFor({state: 'visible', timeout: 15000});
  await page.waitForTimeout(captureMs);
  await controls.locator('button').nth(0).click();
  const saveBtn = controls.locator('button').nth(4);
  await saveBtn.waitFor({state: 'visible', timeout: 20000});
  await context.setOffline(true);
  await saveBtn.click();
}

test('timestamp feedback and teacher video correction work across upload and opt-in recording modes', {timeout: TIMEOUT}, async t => {
  const {mode} = activeMediaConfig();
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const classmate = await session('classmate');
  const ids = await createPublishedAssignment(teacher);
  await enrollLearner(teacher, student, ids.classId);
  await enrollLearner(teacher, classmate, ids.classId);

  const discussionPath = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
  const studentBody = 'Phase 2 student video (' + mode + ').';
  await student.page.goto(studioPath(ids, 'participating'));
  // Capture >= 3.5s in recording modes so the 2s marker stays safely inside recorded duration.
  await acquireStudentSubmission(student.page, {
    assignmentId: ids.assignmentId,
    body: studentBody,
    fixture: 'short',
    captureMs: 3500,
  });

  const teacherPage = teacher.page;
  const teacherStudio = teacherPage.locator('#unit-discussion');
  await teacherPage.goto(studioPath(ids, 'teaching'));
  await teacherPage.locator(tile).click();
  const [, seeked] = await seek(teacherPage, player, 2);
  assert.ok(Math.abs(seeked - 2) <= 0.35, 'Expected teacher player seek near 2s, got ' + seeked);

  const note = 'Timed correction at 00:02 (' + mode + ').';
  await teacherStudio.locator('[data-feedback]').click();
  await teacherPage.locator(field + 'feedback-note').fill(note);
  await attachTeacherCorrectionVideo(teacherPage, {fixture: 'short', captureMs: 2500});
  await teacherPage.locator(field + 'done-feedback').click();
  await teacherPage.locator('#studio-evaluation-panel').waitFor({state: 'hidden'});
  await teacherStudio.locator(marker).filter({hasText: '00:02'}).waitFor();

  // Draft feedback must not leak to the student before publication.
  const draftView = await jsonResponse(student.context, '/api/classes-data/student/responses/' + ids.assignmentId);
  assert.equal(draftView.response?.published_feedback_data ?? null, null);

  // Reload teacher Studio and publish the saved marker.
  await teacherPage.reload();
  await teacherPage.locator(tile).click();
  await teacherStudio.locator(marker).filter({hasText: '00:02'}).click();
  const publishedPost = teacherPage.waitForResponse(
    response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/feedback') &&
      response.status() === 200,
    {timeout: 30000}
  );
  await teacherPage.getByTestId('publish-evaluation').click();
  await publishedPost;

  const publishedView = await jsonResponse(student.context, '/api/classes-data/student/responses/' + ids.assignmentId);
  const annotations = publishedView.response?.published_feedback_data?.annotations || [];
  assert.equal(annotations.length, 1);
  const feedbackEntry = annotations[0];
  assert.equal(feedbackEntry.timestampMs, 2000);
  assert.equal(feedbackEntry.content?.richText?.[0]?.children?.[0]?.text, note);
  const correctionAssetId = feedbackEntry.content?.videos?.[0]?.assetId;
  assert.ok(correctionAssetId && !correctionAssetId.startsWith('local:'), 'Expected server-accepted correction video asset_id');

  // Classmate cannot read the teacher correction media.
  assert.equal((await classmate.context.request.get('/media/' + correctionAssetId)).status(), 403);

  // Fresh student session opens the 00:02 marker and plays/seeks the teacher's video correction.
  const studentState = await authOnlyState(student.context);
  await student.context.close();
  const reopenedStudent = await session('student', studentState);
  await reopenedStudent.page.goto(studioPath(ids, 'participating'));
  await reopenedStudent.page.locator(tile).click();
  await reopenedStudent.page.locator('#unit-discussion').locator(marker).filter({hasText: '00:02'}).click();
  const readOnlyNote = reopenedStudent.page.locator('#studio-evaluation-published-feedback-note');
  assert.equal(await readOnlyNote.inputValue(), note);
  assert.equal(await readOnlyNote.isEditable(), false);
  await verifyAcceptedMediaPlayback(reopenedStudent.page, correction, {
    assetId: correctionAssetId,
    seekSeconds: 1.0,
    minDurationSeconds: 1.5,
    mode,
  });
});

test('offline queued student video commits on reconnect and plays cleanly across media modes', {timeout: TIMEOUT}, async t => {
  const {mode} = activeMediaConfig();
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const ids = await createPublishedAssignment(teacher);
  await enrollLearner(teacher, student, ids.classId);

  const path = studioPath(ids, 'participating');
  const discussionPath = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
  await student.page.goto(path);
  await student.page.locator('#unit-discussion [data-open-composer]:enabled').waitFor();

  await submitStudentVideoOffline(student.page, student.context, {
    body: 'Offline queued video (' + mode + ').',
    fixture: 'short',
    captureMs: 2500,
  });

  await student.page.locator(tile).waitFor({timeout: 15000});

  await student.page.close();
  const recovered = await student.context.newPage();
  const syncedPost = recovered.waitForResponse(
    response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/classes-data/student/responses/' + ids.assignmentId &&
      response.status() === 200,
    {timeout: 60000}
  );
  await student.context.setOffline(false);
  await recovered.goto(path);
  await syncedPost;

  const synced = await jsonResponse(student.context, '/api/classes-data/student/responses/' + ids.assignmentId);
  assert.ok((synced.response?.student_revision ?? 0) >= 1, 'Expected synced student_revision >= 1');
  const syncedComments = synced.response?.submitted_data?.comments || [];
  assert.equal(syncedComments.length, 1);
  const assetId = syncedComments[0]?.content?.videos?.[0]?.assetId || syncedComments[0]?.asset_id;
  assert.ok(assetId && !assetId.startsWith('local:'), 'Expected server-accepted asset_id after reconnect');

  // Fresh student session verifies the synced recording plays and seeks cleanly.
  const studentState = await authOnlyState(student.context);
  await student.context.close();
  const reopenedStudent = await session('student', studentState);
  await reopenedStudent.page.goto(path);
  await reopenedStudent.page.locator(tile).click();
  await verifyAcceptedMediaPlayback(reopenedStudent.page, player, {
    assetId,
    seekSeconds: 1.0,
    minDurationSeconds: 1.5,
    mode,
  });
});
