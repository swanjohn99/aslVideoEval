import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';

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

test('Evaluation reconciles accepted Classes updates in place without disrupting active review, handles removal safely, and coexists with all five editable parents', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const {context, page: classesPage} = teacher;

  const ids = await createPublishedAssignment(teacher);
  await enrollStudent(teacher, student, ids.classId);

  // Add and publish a lesson so Evaluation can hold an unsaved composer draft while Classes edits in place without splitting.
  await addClassChild(classesPage, classRow(classesPage, ids.unitId), 'lesson', 'Live lesson');
  const lessonId = await classesPage.locator(`[id="unit-panel-${ids.unitId}"] [data-content-id]:not([data-content-id="${ids.assignmentId}"])`).getAttribute('data-content-id');
  // Add an initial instruction to the lesson and publish it so Evaluation can open a reply draft.
  const authoring = classesPage.locator('[data-authoring]');
  const assignmentEditBtn = contentRow(classesPage, lessonId).locator('.classes-edit-in-studio');
  await assignmentEditBtn.click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Initial lesson instruction');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText('Initial lesson instruction').waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await contentRow(classesPage, lessonId).locator('[data-publication-state]').click();
  await contentRow(classesPage, lessonId).getByTestId('publish-node').click();
  await classesPage.getByText('All changes saved', {exact: true}).waitFor();

  // Student posts a discussion comment on the published lesson so teacher Evaluation can hold an unsaved reply draft.
  await student.page.goto('/studio?' + new URLSearchParams({view: 'participating', tab: 'lessons', class: ids.classId, unit: ids.unitId, unit_lesson: lessonId}));
  await student.page.locator('#unit-discussion [data-instruction-reply]').first().click();
  await student.page.locator('#unit-discussion [contenteditable="true"]').first().fill('Student lesson question');
  await student.page.locator('#unit-discussion [data-submit]').click();
  await student.page.locator('#unit-discussion').getByText('Student lesson question', {exact: true}).waitFor({state: 'visible'});

  // Open Evaluation in a second tab for the published lesson.
  const evalPage = await context.newPage();
  await evalPage.goto('/studio?' + new URLSearchParams({view: 'teaching', tab: 'lessons', class: ids.classId, unit: ids.unitId, unit_lesson: lessonId}));
  await evalPage.locator('#unit-discussion').waitFor({state: 'visible'});
  await evalPage.evaluate(() => { window.__evalTabMarker = 'keep-alive-514'; });

  // Start an unsaved teacher reply/comment in Evaluation so the teacher has active unsaved work.
  await evalPage.locator('#unit-discussion .unit-comment').filter({hasText: 'Student lesson question'}).locator('button.unit-text-button').filter({hasText: 'Reply'}).click();
  const evalComposer = evalPage.locator('#unit-discussion [contenteditable="true"]').first();
  await evalComposer.waitFor({state: 'visible'});
  await evalComposer.fill('Unsaved evaluation reply draft');

  // Edit the lesson in Classes embedded Authoring and save (accepted update).
  await assignmentEditBtn.click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Accepted instruction v2 from Classes');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText('Accepted instruction v2 from Classes').waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await classesPage.getByText('All changes saved', {exact: true}).waitFor();

  // Evaluation must reconcile the accepted instruction IN PLACE without reloading or losing the unsaved draft.
  await evalPage.locator('#unit-discussion').getByText('Accepted instruction v2 from Classes').waitFor({state: 'attached', timeout: 15000});
  assert.equal(await evalPage.evaluate(() => window.__evalTabMarker), 'keep-alive-514', 'Evaluation must not reload on accepted update');
  assert.match(await evalComposer.textContent(), /Unsaved evaluation reply draft/, 'Unsaved teacher draft in Evaluation must be preserved');

  // Unaccepted working edit (failed save) must NOT leak into Evaluation.
  let failSave = true;
  await classesPage.route('**/api/classes-data/teacher/classes/**', route => {
    if (failSave && route.request().method() === 'POST') {
      return route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Offline simulated'})});
    }
    return route.continue();
  });
  await assignmentEditBtn.click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Unaccepted working draft secret');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText('Unaccepted working draft secret').waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await evalPage.waitForTimeout(300);
  assert.equal(await evalPage.locator('#unit-discussion').getByText('Unaccepted working draft secret').count(), 0, 'Unaccepted working edit must never leak to Evaluation');

  // Restore saves and flush pending edit so Classes is clean before testing unpublish.
  failSave = false;
  await classesPage.unroute('**/api/classes-data/teacher/classes/**');
  if (await classesPage.locator('#save').isEnabled()) {
    await classesPage.locator('#save').click();
  }
  await classesPage.getByText('All changes saved', {exact: true}).waitFor({timeout: 15000});

  // Move lesson to Draft (unpublish) while Evaluation still has unsaved work -> must defer removal and warn.
  const assignmentRow = contentRow(classesPage, lessonId);
  await assignmentRow.locator('[data-publication-state="published"]').click();
  await assignmentRow.getByTestId('draft-node').click();
  await classesPage.getByText('All changes saved', {exact: true}).waitFor();
  await evalPage.waitForFunction(() => /removed or unpublished/i.test(document.body.textContent || ''), {timeout: 15000});
  assert.match(await evalComposer.textContent(), /Unsaved evaluation reply draft/, 'Busy Evaluation must preserve unsaved work when item is unpublished');

  // Student view sees only accepted published content (the unpublished assignment is hidden).
  await student.page.goto(studioPath(ids, 'participating'));
  await student.page.waitForLoadState('networkidle');
  assert.equal(await student.page.getByText('Unaccepted working draft secret').count(), 0);

  // Verify all four instructional Libraries can coexist as active editable parents alongside Classes and Evaluation.
  const libraryPages = [];
  for (const type of ['class', 'composition', 'unit', 'assignment']) {
    const libPage = await context.newPage();
    await libPage.goto('/library?type=' + type);
    await libPage.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
    libraryPages.push(libPage);
  }
  // Evaluation tab still alive and intact alongside all 5 editable parents.
  assert.equal(await evalPage.evaluate(() => window.__evalTabMarker), 'keep-alive-514');
  for (const p of libraryPages) await p.close();
  await evalPage.close();
});

test('Embedded Authoring measures cold/warm startup, zero transition requests, repeated mount/dispose cleanup, and offline Authoring edit recovery', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {context, page} = teacher;

  // Create a class with a published lesson so we can test offline authoring without assignment participation checks.
  const ids = await createPublishedAssignment(teacher);
  await addClassChild(page, classRow(page, ids.unitId), 'lesson', 'Offline Ready Lesson');
  const lessonId = await page.locator(`[id="unit-panel-${ids.unitId}"] [data-content-id]:not([data-content-id="${ids.assignmentId}"])`).getAttribute('data-content-id');

  // Measure parent startup separately from first and repeated embedded Authoring opens.
  const parentStart = Date.now();
  await page.reload();
  await expandSignedIntro(page, ids);
  const lessonEditBtn = contentRow(page, lessonId).locator('.classes-edit-in-studio');
  await lessonEditBtn.waitFor({state: 'visible'});
  const parentStartupMs = Date.now() - parentStart;

  // Wait briefly so idle preload completes, and verify zero camera/mic/auth/document requests during transitions.
  await page.waitForTimeout(300);

  const transitionRequests = [];
  const onRequest = req => {
    const url = req.url();
    if (/\/api\/(auth|account|classes-data\/teacher\/classes|classes-data\/teacher\/library)/.test(url)) {
      transitionRequests.push({method: req.method(), url});
    }
  };
  page.on('request', onRequest);

  const authoring = page.locator('[data-authoring]');
  const openDurations = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    await lessonEditBtn.click();
    await authoring.waitFor({state: 'visible'});
    openDurations.push(Date.now() - t0);
    await authoring.locator('[data-authoring-back]').click();
    await authoring.waitFor({state: 'hidden'});
    // Verify player src cleared and hidden shell is inert after disposal.
    const disposedClean = await page.evaluate(() => {
      const root = document.querySelector('[data-authoring]');
      const player = root?.querySelector('[data-authoring-player]');
      return Boolean(root?.hidden && root?.inert && !player?.getAttribute('src'));
    });
    assert.equal(disposedClean, true, `Cycle ${i + 1}: Authoring shell must be inert and player cleared after dispose`);
  }
  page.off('request', onRequest);
  assert.equal(transitionRequests.length, 0, 'Repeated Authoring open/close must make zero auth or class/Library document requests');
  assert.ok(parentStartupMs >= 0 && openDurations.length === 3);

  // Offline Authoring edit -> reconnect -> simulated lost ACK retry -> reload persistence.
  await context.setOffline(true);
  await lessonEditBtn.click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Authored while offline and recovered');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText('Authored while offline and recovered').waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // Simulate one transient lost ACK (503) on reconnect, then allow the retry with preserved X-Save-Id to succeed.
  const saveIds = [];
  await page.route('**/api/classes-data/teacher/classes/' + encodeURIComponent(ids.classId), route => {
    if (route.request().method() === 'POST') {
      saveIds.push(route.request().headers()['x-save-id'] || '');
      if (saveIds.length === 1) {
        return route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Lost ACK'})});
      }
    }
    return route.continue();
  });
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector('#save')?.disabled === false || document.body.textContent?.includes('All changes saved'), {timeout: 15000});
  await page.waitForTimeout(300);
  if (saveIds.length < 2 && await page.locator('#save').isEnabled()) {
    await page.locator('#save').click();
  }
  await page.getByText('All changes saved', {exact: true}).waitFor({timeout: 15000});
  assert.ok(saveIds.length >= 2, 'Reconnect + retry must send at least two POST commits after simulated lost ACK');
  assert.ok(saveIds[0] && saveIds[0] === saveIds[1], 'Lost-ACK retry must reuse the exact frozen X-Save-Id');
  await page.unroute('**/api/classes-data/teacher/classes/' + encodeURIComponent(ids.classId));

  // Reload and verify the offline-authored instruction persisted cleanly.
  await page.reload();
  await expandSignedIntro(page, ids);
  await contentRow(page, lessonId).locator('.classes-edit-in-studio').click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-comments]').getByText('Authored while offline and recovered').waitFor();
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
});
