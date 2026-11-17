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
    assert.equal(await teacherPage.locator('#add-feedback').isHidden(), true);
    assert.equal(await teacherPage.locator('#feedback-panel').isVisible(), true, 'feedback editor stays open');
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);
    // Save only writes the one-way in-progress lock in D1. It does not change playback.
    await teacherPage.locator('#save-preview').click();
    await teacherPage.waitForFunction(() => document.querySelector('#save-preview').textContent === 'Saved');
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, true);
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    assert.equal(await teacherPage.locator('#save-preview').textContent(), 'Saved');
    assert.equal(await teacherPage.locator('#feedback-panel').isVisible(), true);
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);

    // Pausing creates a local-only entry. Done without a response discards it.
    await teacherPage.locator('#play').click();
    await teacherPage.waitForFunction(() => !document.querySelector('#student-video').paused);
    await teacherPage.locator('#play').click();
    await teacherPage.locator('#feedback-editor').waitFor({state: 'visible'});
    await teacherPage.locator('#done-feedback').click();
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 0);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback.length, 0);

    // The next pause accepts real feedback without a Feedback button.
    await teacherPage.evaluate(async () => {
      const video = document.querySelector('#student-video');
      if (video.paused) await video.play();
    });
    await teacherPage.locator('#play').click();
    await teacherPage.locator('#feedback-editor').waitFor({state: 'visible'});

    // Moving the seek slider with a mouse and then using a keyboard arrow must
    // move the *draft's* timestamp immediately (without creating a saved row).
    const seekControl = teacherPage.locator('#seek');
    const track = await seekControl.boundingBox();
    assert.ok(track, 'video seek bar is visible');
    await teacherPage.mouse.click(track.x + track.width * .7, track.y + track.height / 2);
    const mousePosition = Number(await seekControl.inputValue());
    await teacherPage.waitForFunction(target => Math.abs(Number(document.querySelector('#feedback-start').value) - target) < .03
      && Math.abs(Number(document.querySelector('#feedback-end').value) - target) < .03, mousePosition);
    await seekControl.focus();
    await teacherPage.keyboard.press('ArrowLeft');
    const keyboardPosition = Number(await seekControl.inputValue());
    assert.ok(mousePosition - keyboardPosition > .04, 'keyboard shortcut seeks backwards');
    await teacherPage.waitForFunction(target => Math.abs(Number(document.querySelector('#feedback-start').value) - target) < .03
      && Math.abs(Number(document.querySelector('#feedback-end').value) - target) < .03, keyboardPosition);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback.length, 0,
      'seeking an unfinished draft does not store feedback');
    await teacherPage.locator('#feedback-note').fill('Watch your handshape.');
    await teacherPage.getByText('Private instructor note', {exact: true}).click();
    await teacherPage.locator('#private-note').fill('Private teacher assessment');
    await teacherPage.locator('#done-feedback').click();
    await teacherPage.waitForFunction(() => document.querySelectorAll('#timeline-markers button').length === 1);
    await teacherPage.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Saved'));
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:'));
    const workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(workspace.state.submissions[0].feedback[0].clips.length, 0);
    assert.equal(workspace.state.submissions[0].feedback[0].note, 'Watch your handshape.');
    assert.ok(Math.abs(workspace.state.submissions[0].feedback[0].start - keyboardPosition) < .03,
      'Done persists the last mouse/keyboard-seeked feedback timestamp');
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 1);
    // Navigating playback after Done must not shift the saved timestamp.
    // A reloaded page may not have selected a feedback item in its editor;
    // the retained timeline block and D1 value are the actual persisted data.
    const savedMarker = await teacherPage.locator('#timeline-markers button').first().textContent();
    await teacherPage.locator('#seek').evaluate(input => {
      input.value = String(Number(input.max) * .15);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    });
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 1);
    assert.equal(await teacherPage.locator('#timeline-markers button').first().textContent(), savedMarker);
    const afterSeek = (await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0].feedback[0];
    assert.ok(Math.abs(afterSeek.start - keyboardPosition) < .03,
      'saved feedback in D1 remains anchored while the playhead moves');
    assert.equal(await teacherPage.locator('#save-preview').textContent(), 'Saved');
    const originalAssetId = workspace.state.submissions[0].asset_id;
    await teacherPage.locator('#publish-review').click();
    await teacherPage.locator('#publish-review').waitFor({state: 'hidden'});
    assert.equal(await teacherPage.locator('#add-feedback').isHidden(), true);
    assert.equal(await teacherPage.locator('#feedback-panel').isVisible(), true);
    assert.equal(await teacherPage.locator('#done-feedback').isHidden(), true);
    assert.equal(await teacherPage.locator('#timeline-markers button').count(), 1);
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
    // A pause-based feedback point can be later than 00:00. Click its retained
    // timestamp marker to jump to the logical insertion before checking text.
    await studentPage.locator('#timeline-markers button').first().click();
    await studentPage.waitForFunction(() => document.querySelector('#feedback-subtitle').textContent.includes('Watch your handshape.'));
    assert.equal(await studentPage.locator('#student-preview').isHidden(), true);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
