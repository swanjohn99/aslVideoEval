import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createPublishedAssignment} from '../../classroom-functional/support.mjs';

async function syntheticVideoWithDuration(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const stream = canvas.captureStream(10);
    const chunks = [];
    const recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    const ctx = canvas.getContext('2d');
    for (let frame = 0; frame < 26; frame++) {
      ctx.fillStyle = frame % 2 ? '#0369a1' : '#fef3c7';
      ctx.fillRect(0, 0, 160, 120);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    const blob = new Blob(chunks, {type: 'video/webm'});
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return {name: 'quiz-clip.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes)};
}

async function expandUnit(page, ids) {
  await classRow(page, ids.classId).locator('[data-class-focus-key]').click();
  await classRow(page, ids.unitId).locator('[data-class-focus-key]').click();
}

test('Issue #635: Quiz mode toggle, destructive confirmation, shared sliding Questions panel, preflight guards, reload persistence, Library and read-only', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page} = teacher;
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const ids = await createPublishedAssignment(teacher);
  await addClassChild(page, classRow(page, ids.unitId), 'lesson', 'Regular Lesson');
  const lessonId = await page
    .locator(`[id="unit-panel-${ids.unitId}"] [data-content-id]:not([data-content-id="${ids.assignmentId}"])`)
    .first()
    .getAttribute('data-content-id');
  await addClassChild(page, classRow(page, ids.unitId), 'assignment', 'Draft Quiz Flow');
  const draftId = await page
    .locator(`[id="unit-panel-${ids.unitId}"] [data-content-id]:not([data-content-id="${ids.assignmentId}"]):not([data-content-id="${lessonId}"])`)
    .first()
    .getAttribute('data-content-id');
  assert.ok(draftId, 'Draft assignment ID must exist');
  assert.ok(lessonId, 'Lesson ID must exist');

  const authoring = page.locator('[data-authoring]');

  // 1. Lesson: no Quiz mode toggle.
  await contentRow(page, lessonId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(await authoring.locator('[data-quiz-mode-toggle]:visible').count(), 0, 'Lessons must never show Quiz mode toggle');
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 2. Published assignment without video: preflight blocks BEFORE destructive dialog and shows actionable notice near toggle.
  await contentRow(page, ids.assignmentId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  const pubToggle = authoring.getByTestId('quiz-mode-toggle');
  await pubToggle.waitFor({state: 'visible'});
  assert.equal(await pubToggle.isChecked(), false);
  await pubToggle.click();
  assert.equal(await authoring.locator('[data-quiz-switch-dialog][open]').count(), 0, 'Preflight must block before opening destructive confirmation dialog');
  assert.equal(await pubToggle.isChecked(), false, 'Toggle must stay OFF when preflight blocks');
  const pubNotice = authoring.locator('[data-quiz-mode-notice]');
  await pubNotice.waitFor({state: 'visible'});
  assert.match((await pubNotice.textContent()) || '', /instruction video|Draft/i);

  // 2b. Adding a comment-native instruction video to the published assignment enables atomic staged Quiz switch + save (no "requires a video reference" error).
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideoWithDuration(page));
  await page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  await authoring.locator('[data-comments] .unit-comment').filter({hasText: /Replace video/}).first().waitFor({timeout: 120000});
  await pubToggle.click();
  const pubSwitchDialog = authoring.locator('dialog[data-quiz-switch-dialog][open]');
  await pubSwitchDialog.waitFor({state: 'visible'});
  await pubSwitchDialog.getByTestId('quiz-switch-confirm').click();
  await pubSwitchDialog.waitFor({state: 'hidden'});
  const pubPanel = authoring.locator('#studio-evaluation-panel');
  await pubPanel.waitFor({state: 'visible'});
  await pubPanel.locator('[data-quiz-staged-banner]').waitFor({state: 'visible'});
  await pubPanel.getByTestId('panel-add-quick-question').click();
  const pubForm = pubPanel.locator('[data-authoring-quiz-form]');
  await pubForm.locator('[data-authoring-quiz-prompt]').fill('Published comment-video quiz question?');
  await pubForm.locator('[data-authoring-quiz-choices]').fill('Sign A\nSign B');
  await pubForm.locator('[data-authoring-quiz-correct]').selectOption('0');
  await pubForm.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();
  assert.equal(await pubPanel.locator('[data-quiz-staged-banner]').isVisible(), false, 'Staged banner must clear once published quiz commits');
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 3. Editable draft assignment with real video + timed instruction: Cancel, Escape, Confirm Regular -> Quiz.
  await contentRow(page, draftId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  const toggle = authoring.getByTestId('quiz-mode-toggle');
  await toggle.waitFor({state: 'visible'});
  assert.equal(await toggle.isChecked(), false);

  // Upload a real video instruction so video toolbar & seeking are exercised.
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideoWithDuration(page));
  await page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  const videoRow = authoring.locator('[data-comments] .unit-comment').filter({hasText: /Replace video/}).first();
  await videoRow.waitFor({timeout: 120000});
  await page.waitForFunction(() => {
    const dur = document.querySelector('[data-authoring] [data-duration]')?.textContent?.trim();
    return Boolean(dur && dur !== '00:00');
  });
  await videoRow.click();

  // Verify regular mode shows Add timed instruction (not Add Quick Question).
  const stageBtn = authoring.locator('[data-feedback]');
  await stageBtn.waitFor({state: 'visible'});
  assert.match((await stageBtn.textContent()) || '', /Add timed instruction/i);
  assert.doesNotMatch((await stageBtn.textContent()) || '', /Add Quick Question/);

  // Cancel switch via Cancel button preserves state.
  await toggle.click();
  const switchDialog = authoring.locator('dialog[data-quiz-switch-dialog][open]');
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-cancel').click();
  await switchDialog.waitFor({state: 'hidden'});
  assert.equal(await toggle.isChecked(), false, 'Cancel must leave Quiz mode OFF');
  assert.match((await stageBtn.textContent()) || '', /Add timed instruction/i);

  // Cancel switch via Escape preserves state.
  await toggle.click();
  await switchDialog.waitFor({state: 'visible'});
  await page.keyboard.press('Escape');
  await switchDialog.waitFor({state: 'hidden'});
  assert.equal(await toggle.isChecked(), false, 'Escape must leave Quiz mode OFF');

  // Confirm Regular -> Quiz.
  await toggle.click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await authoring.locator('[data-authoring-status]').filter({hasText: /Switched to Quiz mode/}).waitFor();

  assert.equal(await toggle.isChecked(), true, 'Confirmed switch must turn Quiz mode ON');
  assert.equal(((await stageBtn.textContent()) || '').trim(), 'Add Quick Question', 'Toolbar button must have exact Add Quick Question label');

  // Exact shared sliding panel (#studio-evaluation-panel) opens in Questions mode with zero feedback-library controls.
  const sharedPanel = authoring.locator('#studio-evaluation-panel');
  await sharedPanel.waitFor({state: 'visible'});
  assert.equal(await sharedPanel.getAttribute('data-panel-mode'), 'questions');
  assert.equal(await sharedPanel.getAttribute('aria-label'), 'Questions');
  assert.equal(await sharedPanel.locator('h2', {hasText: 'Questions'}).count(), 1);
  assert.equal(await sharedPanel.locator('#studio-evaluation-editor-library').isVisible(), false, 'No Add from Library in Questions');
  assert.equal(await sharedPanel.locator('#studio-evaluation-feedback-save-library').isVisible(), false, 'No Save to Library in Questions');
  assert.equal(await sharedPanel.locator('#studio-evaluation-private-note').isVisible(), false, 'No private instructor note in Questions');

  // Close and reopen shared panel via its Close button.
  await sharedPanel.locator('#studio-evaluation-close-feedback').click();
  await sharedPanel.waitFor({state: 'hidden'});
  await authoring.getByTestId('open-quiz-questions').click();
  await sharedPanel.waitFor({state: 'visible'});
  await sharedPanel.locator('#studio-evaluation-close-feedback').click();
  await sharedPanel.waitFor({state: 'hidden'});

  // Opening the new-question form at 0s and then seeking the video to 2s automatically syncs the timestamp input.
  await authoring.getByTestId('open-quiz-questions').click();
  await sharedPanel.waitFor({state: 'visible'});
  await sharedPanel.getByTestId('panel-add-quick-question').click();
  const form = sharedPanel.locator('[data-authoring-quiz-form]');
  await form.waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-player]').evaluate(async video => {
    if (video.readyState < 1) {
      await new Promise(resolve => video.addEventListener('loadedmetadata', resolve, {once: true}));
    }
    await new Promise(resolve => {
      video.addEventListener('seeked', resolve, {once: true});
      video.currentTime = 2;
    });
  });
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-authoring] [data-authoring-quiz-seconds]');
    return input && Math.abs(Number(input.value) - 2) < 0.05;
  });
  await form.locator('[data-authoring-quiz-cancel]').click();
  await sharedPanel.locator('#studio-evaluation-close-feedback').click();
  await sharedPanel.waitFor({state: 'hidden'});

  // Clicking Add Quick Question on the video toolbar at 2s also captures 2s.
  await stageBtn.click();
  await sharedPanel.waitFor({state: 'visible'});
  await form.waitFor({state: 'visible'});
  assert.ok(Math.abs(Number(await form.locator('[data-authoring-quiz-seconds]').inputValue()) - 2) < 0.05);
  await form.locator('[data-authoring-quiz-prompt]').fill('What sign appears at 2s?');
  await form.locator('[data-authoring-quiz-choices]').fill('Hello\nGoodbye');
  await form.locator('[data-authoring-quiz-correct]').selectOption('0');
  await form.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();

  // Add a written-response question at 0s (ordered before 2s).
  await sharedPanel.getByTestId('panel-add-quick-question').click();
  await form.locator('[data-authoring-quiz-prompt]').fill('Describe the opening handshape.');
  await form.locator('[data-authoring-quiz-seconds]').fill('0');
  await form.locator('[data-authoring-quiz-type]').selectOption('written_response');
  await form.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();

  const rowPrompts = await sharedPanel.locator('[data-authoring-quiz-row-prompt]').allTextContents();
  assert.deepEqual(rowPrompts, ['Describe the opening handshape.', 'What sign appears at 2s?']);

  // Reset player to 0s, then click the 00:02 question timestamp and verify real player seeks to ~2s.
  await authoring.locator('[data-authoring-player]').evaluate(async video => {
    await new Promise(resolve => {
      video.addEventListener('seeked', resolve, {once: true});
      video.currentTime = 0;
    });
  });
  await sharedPanel.locator('[data-authoring-quiz-row-time]').nth(1).click();
  await page.waitForFunction(() => {
    const v = document.querySelector('[data-authoring] [data-authoring-player]');
    return v && Math.abs(v.currentTime - 2) < 0.5;
  });

  // Toggle Allow written response alongside quiz.
  const writtenToggle = sharedPanel.locator('[data-authoring-quiz-written]');
  await writtenToggle.check();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz settings saved.'}).waitFor();

  // 4. Reload /classes and verify persisted Quiz mode, questions, and written_response_enabled.
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await page.reload();
  await expandUnit(page, ids);
  await contentRow(page, draftId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), true, 'Quiz mode must persist after reload');
  await authoring.getByTestId('open-quiz-questions').click();
  await sharedPanel.waitFor({state: 'visible'});
  assert.deepEqual(
    await sharedPanel.locator('[data-authoring-quiz-row-prompt]').allTextContents(),
    ['Describe the opening handshape.', 'What sign appears at 2s?']
  );
  assert.equal(await sharedPanel.locator('[data-authoring-quiz-written]').isChecked(), true);

  // 5. Quiz -> Regular (Cancel preserves; Confirm discards; switching back does NOT restore).
  await authoring.getByTestId('quiz-mode-toggle').click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-cancel').click();
  await switchDialog.waitFor({state: 'hidden'});
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), true);
  assert.equal(await sharedPanel.locator('[data-authoring-quiz-row-prompt]').count(), 2);

  await authoring.getByTestId('quiz-mode-toggle').click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await authoring.locator('[data-authoring-status]').filter({hasText: /Switched to regular assignment/}).waitFor();
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), false);
  await sharedPanel.waitFor({state: 'hidden'});

  // Switch back to Quiz: discarded questions must NOT be restored.
  await authoring.getByTestId('quiz-mode-toggle').click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await sharedPanel.waitFor({state: 'visible'});
  assert.equal(await sharedPanel.locator('[data-authoring-quiz-row-prompt]').count(), 0, 'Discarded questions must never be restored');

  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // 6. Read-only tab: no editable Quiz mode toggle, Questions panel is read-only.
  const readerPage = await teacher.context.newPage();
  readerPage.on('pageerror', err => pageErrors.push(err.message));
  await readerPage.goto('/classes?view=teaching');
  await readerPage.waitForFunction(() => document.querySelector('#notice')?.textContent?.includes('Read-only tab'));
  await expandUnit(readerPage, ids);
  await contentRow(readerPage, draftId).locator('.classes-edit-in-studio').click();
  const roAuthoring = readerPage.locator('[data-authoring]');
  await roAuthoring.waitFor({state: 'visible'});
  assert.equal(await roAuthoring.locator('[data-quiz-mode-toggle]').count(), 0, 'Read-only view must not render Quiz mode toggle');
  await roAuthoring.getByTestId('open-quiz-questions').click();
  const roPanel = roAuthoring.locator('#studio-evaluation-panel');
  await roPanel.waitFor({state: 'visible'});
  assert.equal(await roPanel.locator('[data-authoring-quiz-add]').isVisible(), false, 'Read-only Questions must hide Add Quick Question');
  await roAuthoring.locator('[data-authoring-back]').click();
  await roAuthoring.waitFor({state: 'hidden'});
  await readerPage.close();

  // 7. Unit Library nested assignment item: Regular -> Quiz -> add question -> reload -> Quiz -> Regular (verifies no "unit library item unknown assessment").
  await page.goto('/library?type=unit');
  await page.locator('#add-class').click();
  const unitDialog = page.locator('dialog.classes-node-editor[open]');
  await unitDialog.waitFor({state: 'visible'});
  await unitDialog.locator('[data-name]').fill('Quiz Unit Library');
  await unitDialog.locator('[data-save]').click();
  await unitDialog.waitFor({state: 'hidden'});
  const libUnitRow = page.locator('[data-library-entry-id]').filter({hasText: 'Quiz Unit Library'}).first();
  await libUnitRow.waitFor({state: 'visible'});
  const libUnitId = await libUnitRow.getAttribute('data-library-entry-id');
  await libUnitRow.locator('[data-class-focus-key]').click();
  await page.getByTestId('add-assignment-menu').locator('summary').click();
  await page.getByTestId('add-assignment-menu').getByTestId('add-library-assignment').click();
  const childDialog = page.locator('dialog.classes-node-editor[open]');
  await childDialog.waitFor({state: 'visible'});
  await childDialog.locator('[data-name]').fill('Unit Lib Quiz Assignment');
  await childDialog.locator('[data-save]').click();
  await childDialog.waitFor({state: 'hidden'});
  const libAssignRow = page.locator('[data-content-id]').filter({hasText: 'Unit Lib Quiz Assignment'}).first();
  await libAssignRow.waitFor({state: 'visible'});
  await libAssignRow.locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});

  await authoring.getByTestId('quiz-mode-toggle').click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await authoring.locator('[data-authoring-status]').filter({hasText: /Switched to Quiz mode/}).waitFor();
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), true);
  await sharedPanel.waitFor({state: 'visible'});

  await sharedPanel.getByTestId('panel-add-quick-question').click();
  await form.locator('[data-authoring-quiz-prompt]').fill('Unit library question?');
  await form.locator('[data-authoring-quiz-choices]').fill('Yes\nNo');
  await form.locator('[data-authoring-quiz-correct]').selectOption('0');
  await form.locator('[data-authoring-quiz-save]').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Quiz question saved.'}).waitFor();

  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await page.reload();
  const reloadedUnitRow = page.locator(`[data-library-entry-id="${libUnitId}"]`);
  await reloadedUnitRow.locator('[data-class-focus-key]').click();
  await page.locator('[data-content-id]').filter({hasText: 'Unit Lib Quiz Assignment'}).first().locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), true, 'Unit Library quiz mode must persist after reload');
  await authoring.getByTestId('open-quiz-questions').click();
  await sharedPanel.waitFor({state: 'visible'});
  assert.deepEqual(await sharedPanel.locator('[data-authoring-quiz-row-prompt]').allTextContents(), ['Unit library question?']);

  // Switch Unit Library assignment back to Regular and verify persistence.
  await authoring.getByTestId('quiz-mode-toggle').click();
  await switchDialog.waitFor({state: 'visible'});
  await switchDialog.getByTestId('quiz-switch-confirm').click();
  await switchDialog.waitFor({state: 'hidden'});
  await authoring.locator('[data-authoring-status]').filter({hasText: /Switched to regular assignment/}).waitFor();
  assert.equal(await authoring.getByTestId('quiz-mode-toggle').isChecked(), false);
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  assert.deepEqual(pageErrors, [], 'No uncaught page errors allowed');
});
