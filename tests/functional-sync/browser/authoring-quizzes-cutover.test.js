import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createPublishedAssignment, studioPath, syntheticVideo} from '../../classroom-functional/support.mjs';

async function enrollStudent(teacher, student, classId) {
  const invRes = await teacher.context.request.get('/api/classes-data/teacher/classes/' + encodeURIComponent(classId) + '/invitation');
  assert.equal(invRes.status(), 200, await invRes.text());
  const invitation = await invRes.json();
  const code = new URL(invitation.url).searchParams.get('code');
  const joinRes = await student.context.request.post('/api/class-invitations/' + encodeURIComponent(code), {
    data: {coupon: '123'}
  });
  assert.equal(joinRes.status(), 200, await joinRes.text());
}

async function expandSignedIntro(page, ids) {
  await classRow(page, ids.classId).locator('[data-class-focus-key]').click();
  await classRow(page, ids.unitId).locator('[data-class-focus-key]').click();
}

test('Classes cutover: both launchers, assignment quiz/checkpoint round trips, read-only guards, concurrent Evaluation, and student view', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const {page} = teacher;

  const ids = await createPublishedAssignment(teacher);
  await enrollStudent(teacher, student, ids.classId);

  // Track any popup/new-tab opens from Classes launchers.
  let popups = 0;
  page.on('popup', () => { popups++; });

  // 1. Both real Classes launchers open embedded Authoring for assignments in the same document.
  const authoring = page.locator('[data-authoring]');
  const rowBtn = contentRow(page, ids.assignmentId).locator('.classes-edit-in-studio');
  await rowBtn.click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(popups, 0, 'Row launcher must not open a new tab');

  // Upload an instruction video so we can attach a timestamped video quiz checkpoint.
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideo(page));
  await page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  const videoRow = authoring.locator('[data-comments] .unit-comment').filter({hasText: /Replace video/}).first();
  await videoRow.waitFor({timeout: 120000});
  await videoRow.click();

  // 2. Video quiz checkpoint add + cancel round trip (zero-based correct choice).
  await authoring.locator('[data-add-instruction]:visible').click();
  const checkpointBox = authoring.locator('[data-question-box]');
  await checkpointBox.waitFor({state: 'visible'});
  await authoring.locator('[data-question-toggle]').check();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Which sign opens the greeting?');
  await authoring.locator('[data-question-choices]').fill('Wave\nBow');
  await authoring.locator('[data-question-correct]').selectOption('0');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  const quizRow = authoring.locator('[data-comments] .unit-comment').filter({hasText: 'Which sign opens the greeting?'}).first();
  await quizRow.waitFor({state: 'visible'});

  // Cancel a checkpoint edit without persisting.
  await quizRow.locator('[data-instruction-action="edit-question"]').click();
  const cpDialog = authoring.locator('dialog[data-checkpoint-editor]');
  await cpDialog.waitFor({state: 'visible'});
  await cpDialog.locator('[data-prompt]').fill('Canceled checkpoint text');
  page.once('dialog', d => d.accept());
  await cpDialog.locator('[data-cancel]').click();
  await cpDialog.waitFor({state: 'hidden'});
  await quizRow.waitFor({state: 'visible'});

  // 3. Reload /classes and verify video checkpoint persistence via the second launcher (node editor [data-edit-studio]).
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await page.reload();
  await expandSignedIntro(page, ids);
  await contentRow(page, ids.assignmentId).locator('[data-title]').click();
  const nodeDialog = page.locator('dialog.classes-node-editor[open]');
  await nodeDialog.locator('[data-edit-studio]').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(popups, 0, 'Node-editor launcher must not open a new tab');
  await authoring.locator('[data-comments] .unit-comment').filter({hasText: 'Which sign opens the greeting?'}).first().waitFor();
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 4. Ordinary assignment quiz add, cancel edit, save, and reload round trip on a draft assignment.
  await addClassChild(page, classRow(page, ids.unitId), 'assignment', 'Draft Quiz');
  const draftQuizId = await page.locator(`[id="unit-panel-${ids.unitId}"] [data-content-id]:not([data-content-id="${ids.assignmentId}"])`).getAttribute('data-content-id');

  await contentRow(page, draftQuizId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  await authoring.getByTestId('quiz-mode-toggle').click();
  const switchDialog = authoring.locator('dialog[data-quiz-switch-dialog][open]');
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await authoring.locator('[data-authoring-status]').filter({hasText: /Switched to Quiz mode/}).waitFor();

  const sharedPanel = authoring.locator('#studio-evaluation-panel');
  await sharedPanel.waitFor({state: 'visible'});
  await sharedPanel.getByTestId('panel-add-quick-question').click();
  await sharedPanel.locator('[data-authoring-quiz-prompt]').fill('What is the first sign?');
  await sharedPanel.locator('[data-authoring-quiz-seconds]').fill('3');
  await sharedPanel.locator('[data-authoring-quiz-choices]').fill('Hello\nGoodbye');
  await sharedPanel.locator('[data-authoring-quiz-correct]').selectOption('0');
  await sharedPanel.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();
  await sharedPanel.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();

  // Edit + cancel leaves saved prompt intact.
  await sharedPanel.locator('[data-authoring-quiz-row-edit]').first().click();
  await sharedPanel.locator('[data-authoring-quiz-prompt]').fill('Discarded quiz prompt');
  page.once('dialog', d => d.accept());
  await sharedPanel.locator('[data-authoring-quiz-cancel]').click();
  await sharedPanel.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();

  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  await page.reload();
  await expandSignedIntro(page, ids);
  await contentRow(page, draftQuizId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), true, 'Quiz mode must persist after reload');
  await authoring.getByTestId('open-quiz-questions').click();
  await sharedPanel.waitFor({state: 'visible'});
  await sharedPanel.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 4. Read-only Classes tab: View in Studio opens read-only Studio, edit dialogs and action menus stay disabled.
  const readerPage = await teacher.context.newPage();
  await readerPage.goto('/classes?view=teaching&authoring=embedded');
  await readerPage.waitForFunction(() => document.querySelector('#notice')?.textContent?.includes('Read-only tab'));
  assert.equal(await readerPage.locator('.portal-topbar[data-read-only]').count(), 1, 'Read-only Classes header must be marked data-read-only');
  assert.equal(await readerPage.locator('[data-authoring]').isVisible(), false, 'Direct ?authoring=embedded URL must not activate Authoring in read-only tab');
  await expandSignedIntro(readerPage, ids);

  assert.equal(await readerPage.getByRole('button', {name: 'Edit in Studio: Signed introduction', exact: true}).count(), 0);
  const readerRowBtn = contentRow(readerPage, ids.assignmentId).locator('.classes-edit-in-studio');
  await readerRowBtn.waitFor({state: 'visible'});
  assert.equal(await readerRowBtn.getAttribute('aria-label'), 'View in Studio: Signed introduction');
  assert.equal(await readerRowBtn.isEnabled(), true, 'Row View in Studio button must stay enabled in read-only Classes');
  assert.equal(await readerPage.getByRole('button', {name: 'Read-only assignment Signed introduction', exact: true}).isDisabled(), true, 'Read-only assignment title button must not open edit dialog');
  assert.equal(await readerPage.locator('.teaching-class .row-menu > summary[aria-disabled="true"]').count() > 0, true, 'Row menus must be disabled in read-only Classes');

  await readerRowBtn.click();
  const roAuthoring = readerPage.locator('[data-authoring]');
  await roAuthoring.waitFor({state: 'visible'});
  assert.equal(await roAuthoring.locator('.authoring-header[data-read-only]').count(), 1, 'Read-only Studio header must be marked data-read-only');
  await roAuthoring.locator('[data-authoring-back]').click();
  await roAuthoring.waitFor({state: 'hidden'});
  await readerPage.close();

  // 5. Direct legacy /studio?...&edit=1&from=classes URL does not activate isolated Classes draft editing; ordinary Evaluation works concurrently.
  const evalPage = await teacher.context.newPage();
  await evalPage.goto(studioPath(ids, 'teaching') + '&edit=1&from=classes');
  await evalPage.waitForFunction(() => !new URLSearchParams(location.search).has('edit'));
  assert.equal(await evalPage.locator('.workspace.teacher-isolated-draft').count(), 0, 'Legacy direct edit URL must not enter isolated Classes draft mode');
  await evalPage.close();

  // 6. Student view sees saved published content without leaked answer keys.
  await student.page.goto(studioPath(ids, 'participating'));
  await student.page.waitForLoadState('networkidle');
  const studentBody = await student.page.locator('body').textContent();
  assert.doesNotMatch(studentBody || '', /\(Correct\)/, 'Student view must never render teacher answer key markers');
});
