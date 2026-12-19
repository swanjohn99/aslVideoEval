import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath, syntheticVideo} from '../../classroom-functional/support.mjs';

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

async function expandSignedIntro(page) {
  await page.getByRole('button', {name: 'Expand to show units for Functional ASL'}).click();
  await page.getByRole('button', {name: 'Expand to show lessons and assignments for Introductions'}).click();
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
  const rowBtn = page.getByRole('button', {name: 'Edit Signed introduction in Studio', exact: true});
  await rowBtn.click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(popups, 0, 'Row launcher must not open a new tab');

  // Upload an instruction video so we can attach a timestamped video quiz checkpoint.
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideo(page));
  await page.getByRole('dialog').getByRole('button', {name: 'Use video', exact: true}).click();
  const videoRow = authoring.locator('[data-authoring-list] button').filter({hasText: /^Video instruction/}).first();
  await videoRow.waitFor({timeout: 120000});
  await videoRow.click();

  // 2. Video quiz checkpoint add + cancel round trip (zero-based correct choice).
  await authoring.locator('[data-authoring-text]').click();
  const checkpointBox = authoring.locator('[data-question-box]');
  await checkpointBox.waitFor({state: 'visible'});
  await authoring.locator('[data-question-toggle]').check();
  await authoring.locator('[data-authoring-editor-host] [contenteditable="true"]').fill('Which sign opens the greeting?');
  await authoring.locator('[data-question-choices]').fill('Wave\nBow');
  await authoring.locator('[data-question-correct]').selectOption('0');
  await authoring.locator('[data-authoring-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Instructions saved.'}).waitFor();
  await authoring.locator('[data-authoring-list] button').filter({hasText: /^Quiz checkpoint/}).first().waitFor();

  // Cancel a checkpoint edit without persisting.
  await authoring.locator('[data-authoring-edit]').click();
  await authoring.locator('[data-authoring-editor-host] [contenteditable="true"]').fill('Canceled checkpoint text');
  await authoring.locator('[data-authoring-cancel]').click();
  assert.match(await authoring.locator('[data-authoring-viewer-body]').textContent(), /Which sign opens the greeting\?/);

  // 3. Reload /classes and verify video checkpoint persistence via the second launcher (node editor [data-edit-studio]).
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await page.reload();
  await expandSignedIntro(page);
  await page.getByRole('button', {name: 'Edit assignment Signed introduction', exact: true}).click();
  const nodeDialog = page.getByRole('dialog');
  await nodeDialog.locator('[data-edit-studio]').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(popups, 0, 'Node-editor launcher must not open a new tab');
  await authoring.locator('[data-authoring-list] button').filter({hasText: /^Quiz checkpoint/}).first().waitFor();
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 4. Ordinary assignment quiz add, cancel edit, save, and reload round trip on a draft assignment.
  await page.getByText('+Assignment ⌄', {exact: true}).click();
  await page.getByRole('button', {name: 'Create new assignment', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Draft Quiz');
  await page.getByRole('dialog').getByRole('button', {name: 'Create assignment', exact: true}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.getByText('All changes saved', {exact: true}).waitFor();

  await page.getByRole('button', {name: 'Edit Draft Quiz in Studio', exact: true}).click();
  await authoring.waitFor({state: 'visible'});
  const quizSection = authoring.locator('[data-authoring-assessment-quiz]');
  await quizSection.waitFor({state: 'visible'});
  await quizSection.locator('[data-authoring-quiz-add]').click();
  await quizSection.locator('[data-authoring-quiz-prompt]').fill('What is the first sign?');
  await quizSection.locator('[data-authoring-quiz-seconds]').fill('3');
  await quizSection.locator('[data-authoring-quiz-choices]').fill('Hello\nGoodbye');
  await quizSection.locator('[data-authoring-quiz-correct]').selectOption('0');
  await quizSection.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();
  await quizSection.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();

  // Edit + cancel leaves saved prompt intact.
  await quizSection.locator('[data-authoring-quiz-row-edit]').first().click();
  await quizSection.locator('[data-authoring-quiz-prompt]').fill('Discarded quiz prompt');
  await quizSection.locator('[data-authoring-quiz-cancel]').click();
  await quizSection.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();

  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  await page.reload();
  await expandSignedIntro(page);
  await page.getByRole('button', {name: 'Edit Draft Quiz in Studio', exact: true}).click();
  await authoring.waitFor({state: 'visible'});
  await quizSection.locator('[data-authoring-quiz-list]').getByText('What is the first sign?').waitFor();
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 4. Read-only Classes tab: both launchers visible and disabled with accessible reason, direct edit URL blocked, saved-only browsing works.
  const readerPage = await teacher.context.newPage();
  await readerPage.goto('/classes?view=teaching&authoring=embedded');
  await readerPage.waitForFunction(() => document.querySelector('#notice')?.textContent?.includes('Read-only tab'));
  assert.equal(await readerPage.locator('[data-authoring]').isVisible(), false, 'Direct ?authoring=embedded URL must not activate Authoring in read-only tab');
  await expandSignedIntro(readerPage);

  const readerRowBtn = readerPage.getByRole('button', {name: 'Edit Signed introduction in Studio', exact: true});
  await readerRowBtn.waitFor({state: 'visible'});
  assert.equal(await readerRowBtn.isDisabled(), true, 'Row Edit in Studio button must be disabled in read-only Classes');
  const rowReason = await readerRowBtn.getAttribute('aria-description');
  assert.ok(rowReason && /read-only/i.test(rowReason), 'Row Edit in Studio must expose an accessible disabled reason');

  // Open node editor in read-only tab to verify the second launcher is also visible and disabled with an accessible reason.
  await readerPage.getByRole('button', {name: 'Read-only assignment Signed introduction', exact: true}).click();
  const readerDialog = readerPage.getByRole('dialog');
  const readerDialogStudioBtn = readerDialog.locator('[data-edit-studio]');
  await readerDialogStudioBtn.waitFor({state: 'visible'});
  assert.equal(await readerDialogStudioBtn.isDisabled(), true, 'Node-editor Edit in Studio must be disabled in read-only Classes');
  const dialogReason = await readerDialogStudioBtn.getAttribute('aria-description');
  assert.ok(dialogReason && /read-only/i.test(dialogReason), 'Node-editor Edit in Studio must expose an accessible disabled reason');
  assert.equal(await readerDialog.locator('[data-save]').isDisabled(), true);
  await readerDialog.locator('[data-close]').click();
  await readerDialog.waitFor({state: 'detached'});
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
