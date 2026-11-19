import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

// No mocked media or APIs: workerd serves the application and local D1/R2.
test('teacher and student complete the Cloudflare workflow in separate browser sessions', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const teacher = await app.account('browser-teacher'), student = await app.account('browser-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Browser ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Introductions'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Introduce yourself', description: 'Introduce yourself.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'}),
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']});
    async function session(actor) {
      const context = await browser.newContext({permissions: ['camera', 'microphone']});
      await context.addCookies([{name: 'still_session', value: actor.cookie.split('=')[1], url: app.origin}]);
      return context.newPage();
    }
    const teacherPage = await session(teacher), studentPage = await session(student);
    const errors = [], diagnostics = [];
    teacherPage.on('console', message => {if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text());});
    teacherPage.on('response', response => {if (response.status() >= 400) diagnostics.push(`${response.status()} ${response.url()}`);});
    for (const page of [teacherPage, studentPage]) page.on('pageerror', error => errors.push(error.message));
    const studioPath = `/index.html?view=teaching&class=${course.id}&assignment=${assignment.id}`;
    const studentPath = '/studio?view=participating';
    await studentPage.goto(app.origin + studentPath);
    await studentPage.locator('select[aria-label="Assignment"]').selectOption(assignment.id);
    const bytes = await readFile(new URL('../data/library/media/1962a3e05c9b40bab9ed5afc50c5c3ea.mp4', import.meta.url));
    await studentPage.locator('#student-video-file').setInputFiles({name: 'introduction.mp4', mimeType: 'video/mp4', buffer: bytes});
    await studentPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:') && !document.querySelector('dialog[open]'))
      .catch(async error => {throw new Error(`${error.message}\n${JSON.stringify({url:studentPage.url(),toast:await studentPage.locator('#toast').textContent(),save:await studentPage.locator('#save-state').textContent(),errors,diagnostics})}`);});
    await studentPage.goto(app.origin + studentPath);
    await studentPage.locator('select[aria-label="Assignment"]').selectOption(assignment.id);
    await studentPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    await teacherPage.goto(app.origin + '/login');
    await teacherPage.evaluate(async () => {
      const cache = await caches.open('still-cloud-exports-legacy-test');
      await cache.put(new Request(location.origin + '/browser-exports/legacy.mp4'), new Response('old export'));
    });
    await teacherPage.goto(app.origin + studioPath);
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    await teacherPage.waitForFunction(async () => !(await caches.keys()).some(name => name.startsWith('still-cloud-exports-')));
    assert.equal(await teacherPage.locator('#export').isHidden(), true);
    assert.equal(await teacherPage.locator('#student-preview').isVisible(), false);
    assert.equal(await teacherPage.locator('#add-feedback').isVisible(), true);
    assert.equal(await teacherPage.locator('#feedback-panel').isHidden(), true, 'feedback editor starts closed');
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);
    // A fresh review remains unlocked until the teacher presses panel Done.
    assert.equal(await teacherPage.locator('#save-preview').count(), 0);
    assert.equal(await teacherPage.locator('#publish-review').isDisabled(), true);
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, false);

    // Playback controls never create feedback implicitly.
    await teacherPage.locator('#play').click();
    await teacherPage.waitForFunction(() => !document.querySelector('#student-video').paused);
    await teacherPage.locator('#play').click();
    assert.equal(await teacherPage.locator('#feedback-panel').isHidden(), true);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback.length, 0);

    // Add feedback is explicit. Done discards an empty draft and resumes playback.
    await teacherPage.keyboard.press('m');
    await teacherPage.locator('#feedback-editor').waitFor({state: 'visible'});
    assert.equal(await teacherPage.locator('#student-video').evaluate(video => video.paused), true);
    await teacherPage.locator('#done-feedback').click();
    await teacherPage.locator('#feedback-panel').waitFor({state: 'hidden'});
    await teacherPage.waitForFunction(() => !document.querySelector('#student-video').paused);
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback.length, 0);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].status, 'In progress');
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, true);
    assert.equal(await teacherPage.locator('#publish-review').isDisabled(), true, 'blank Done is not publishable');

    // A nonempty draft remains anchored at its creation time when seeking saves it.
    await teacherPage.locator('#add-feedback').click();
    await teacherPage.locator('#feedback-editor').waitFor({state: 'visible'});
    const draftTimestamp = Number(await teacherPage.locator('#feedback-start').inputValue());
    await teacherPage.locator('#add-feedback').click();
    assert.equal(Number(await teacherPage.locator('#feedback-start').inputValue()), draftTimestamp,
      'repeated Add feedback keeps the same draft');
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);
    await teacherPage.locator('#feedback-note').fill('Watch your handshape.');
    await teacherPage.getByText('Private instructor note', {exact: true}).click();
    await teacherPage.locator('#private-note').fill('Private teacher assessment');
    const seekControl = teacherPage.locator('#seek');
    const seekTarget = Number(await seekControl.getAttribute('max')) * .7;
    let failNextFeedbackSave = true;
    await teacherPage.route('**/api/state?view=teaching', async route => {
      if (failNextFeedbackSave && route.request().method() === 'POST') {
        failNextFeedbackSave = false;
        await route.abort('failed');
      } else await route.continue();
    });
    await seekControl.evaluate((input, target) => {
      input.value = String(target * .8);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      input.value = String(target);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }, seekTarget);
    await teacherPage.waitForFunction(() => document.querySelector('#toast').textContent.includes('Could not finish feedback'));
    assert.equal(await teacherPage.locator('#feedback-panel').isVisible(), true, 'failed save retains the editor');
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback.length, 0);
    await seekControl.evaluate((input, target) => {
      input.value = String(target);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }, seekTarget);
    await teacherPage.locator('#feedback-panel').waitFor({state: 'hidden'});
    await teacherPage.waitForFunction(() => document.querySelectorAll('#timeline-markers button').length === 1);
    await teacherPage.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Saved'));
    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(workspace.state.submissions[0].feedback.length, 1);
    assert.equal(workspace.state.submissions[0].status, 'In progress');
    assert.equal(workspace.state.submissions[0].in_progress_locked, true);
    assert.equal(await teacherPage.locator('#publish-review').isDisabled(), false);
    assert.equal(workspace.state.submissions[0].feedback[0].note, 'Watch your handshape.');
    assert.ok(Math.abs(workspace.state.submissions[0].feedback[0].start - draftTimestamp) < .03,
      'transport navigation preserves the draft anchor');
    assert.ok(Math.abs(Number(await seekControl.inputValue()) - seekTarget) < .03);

    // Editing saved feedback and stepping away keeps the same item selected and anchored.
    const savedId = workspace.state.submissions[0].feedback[0].id;
    await teacherPage.locator('#timeline-markers button').click();
    await teacherPage.locator('#feedback-editor').waitFor({state: 'visible'});
    // Editing a comment must not destroy/recreate the sidebar cards on input.
    await teacherPage.evaluate(() => {
      window.__feedbackSidebarCard = document.querySelector('#video-list [data-entry-id]');
    });
    await teacherPage.locator('#feedback-note').fill('Watch your handshape and palm orientation.');
    assert.equal(await teacherPage.evaluate(() =>
      document.querySelector('#video-list [data-entry-id]') === window.__feedbackSidebarCard), true,
    'comment input preserves existing sidebar tile nodes');
    // An uncommitted value (e.g. before a final change event) must also be
    // picked up before the seek-bar transition closes the feedback editor.
    await teacherPage.locator('#feedback-note').evaluate(input => {
      input.value = 'Watch your handshape, palm orientation, and movement.';
    });
    await seekControl.focus();
    const beforeStep = Number(await seekControl.inputValue());
    await teacherPage.keyboard.press('ArrowRight');
    await teacherPage.locator('#feedback-panel').waitFor({state: 'hidden'});
    await teacherPage.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Saved'));
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(workspace.state.submissions[0].feedback.length, 1);
    assert.equal(workspace.state.submissions[0].feedback[0].id, savedId);
    assert.equal(workspace.state.submissions[0].feedback[0].note, 'Watch your handshape, palm orientation, and movement.');
    assert.equal(workspace.state.submissions[0].status, 'In progress', 'later Done saves retain the one-way lock');
    assert.equal(workspace.state.submissions[0].in_progress_locked, true);
    assert.ok(Math.abs(workspace.state.submissions[0].feedback[0].start - draftTimestamp) < .03,
      'editing and seeking never replaces or moves saved feedback');
    assert.ok(Number(await seekControl.inputValue()) - beforeStep > .04, 'keyboard shortcut seeks forward after saving');

    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    assert.equal(await teacherPage.locator('#feedback-panel').isHidden(), true);
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 1);

    // An explicit timestamp edit persists. Teacher playback crosses it uninterrupted.
    await teacherPage.locator('#timeline-markers button').click();
    await teacherPage.locator('#feedback-start').fill('1.00');
    await teacherPage.locator('#feedback-start').dispatchEvent('change');
    await teacherPage.locator('#done-feedback').click();
    await teacherPage.locator('#feedback-panel').waitFor({state: 'hidden'});
    await teacherPage.evaluate(() => {const video = document.querySelector('#student-video'); video.pause(); video.currentTime = 0;});
    await teacherPage.locator('#play').click();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').currentTime > 1.25);
    assert.equal(await teacherPage.locator('#student-video').evaluate(video => video.paused), false,
      'teacher playback ignores feedback markers');
    assert.equal(await teacherPage.locator('#feedback-panel').isHidden(), true);

    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.ok(Math.abs(workspace.state.submissions[0].feedback[0].start - 1) < .03);
    assert.equal(workspace.state.submissions[0].status, 'In progress', 'panel Done preserves the review lock');
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, true);
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    assert.equal(await teacherPage.locator('#save-preview').count(), 0);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].status, 'In progress');
    const originalAssetId = workspace.state.submissions[0].asset_id;
    await teacherPage.locator('#publish-review').click();
    await teacherPage.locator('#publish-review').waitFor({state: 'hidden'});
    assert.equal(await teacherPage.locator('#add-feedback').isDisabled(), true);
    assert.equal(await teacherPage.locator('#feedback-panel').isHidden(), true);
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 1);
    await teacherPage.locator('#timeline-markers button').click();
    assert.equal(await teacherPage.locator('#feedback-panel').isVisible(), true);
    assert.equal(await teacherPage.locator('#feedback-note').isEditable(), false);
    await teacherPage.locator('#done-feedback').click();
    await teacherPage.locator('#feedback-panel').waitFor({state: 'hidden'});
    const delivered = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(JSON.stringify(delivered).includes('Private teacher assessment'), false);
    assert.equal(delivered.state.submissions[0].published, true);
    assert.equal(delivered.state.submissions[0].feedback.length, 1, 'student receives the published playback timeline');
    const publishedAssetId = delivered.state.submissions[0].asset_id;
    assert.equal(publishedAssetId, originalAssetId);
    assert.equal((await app.api(`/media/${originalAssetId}`, {cookie: student.cookie})).status, 200);
    const cacheResult = await teacherPage.evaluate(async ids => {
      const names = await caches.keys();
      const media = await caches.open(names.find(name => name.startsWith('still-cloud-media-')));
      return {published: !!await media.match(new Request(location.origin + `/media/${ids.published}`)), original: !!await media.match(new Request(location.origin + `/media/${ids.original}`)), names};
    }, {published: publishedAssetId, original: originalAssetId});
    assert.equal(cacheResult.published, true);
    assert.equal(cacheResult.original, true);
    assert.equal(cacheResult.names.some(name => name.startsWith('still-cloud-exports-')), false);
    await studentPage.goto(app.origin + studentPath);
    await studentPage.locator('select[aria-label="Assignment"]').selectOption(assignment.id);
    await studentPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    const studentCache = await studentPage.evaluate(async ids => {
      const names = await caches.keys(), media = await caches.open(names.find(name => name.startsWith('still-cloud-media-')));
      return {published: !!await media.match(new Request(location.origin + `/media/${ids.published}`)), original: !!await media.match(new Request(location.origin + `/media/${ids.original}`))};
    }, {published: publishedAssetId, original: originalAssetId});
    assert.equal(studentCache.published, true);
    assert.equal(studentCache.original, true);
    assert.equal(await studentPage.locator('#student-upload').isDisabled(), true);
    assert.equal(await studentPage.locator('#add-feedback').isHidden(), true);
    assert.equal(await studentPage.locator('#publish-review').isHidden(), true);
    assert.equal(await studentPage.locator('#timeline-markers button').count(), 1);
    await studentPage.evaluate(async () => {
      const video = document.querySelector('#student-video');
      video.currentTime = 0;
      await video.play();
    });
    await studentPage.waitForFunction(() => {
      const video = document.querySelector('#student-video');
      return video.paused && Math.abs(video.currentTime - 1) < .15;
    });
    assert.equal(await studentPage.locator('#feedback-panel').isVisible(), true,
      'student playback still pauses to show published feedback');
    // Subtitle and automatic inserted-feedback playback are intentionally disabled.
    // Verify source playback, timestamp pausing and resize interaction manually
    // using the HOSTED.md Cloudflare staging checklist.
    assert.equal(await studentPage.locator('#student-preview').isHidden(), true);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
