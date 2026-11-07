import test from 'node:test';
import assert from 'node:assert/strict';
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
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, title: 'Introduce yourself'}}, 201);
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
    await studentPage.goto(app.origin + '/student');
    await studentPage.locator('#student-upload').waitFor({state: 'visible'});
    const bytes = await studentPage.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 120;
      const context = canvas.getContext('2d');
      const stream = canvas.captureStream(15), chunks = [], recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
      let frame = 0;
      const timer = setInterval(() => {context.fillStyle = frame++ % 2 ? '#164d7c' : '#56b6a9'; context.fillRect(0, 0, 160, 120);}, 60);
      const stopped = new Promise(resolve => {recorder.onstop = resolve;});
      recorder.ondataavailable = event => chunks.push(event.data); recorder.start();
      await new Promise(resolve => setTimeout(resolve, 2200)); recorder.stop(); await stopped;
      clearInterval(timer); stream.getTracks().forEach(track => track.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    });
    await studentPage.route('**/api/uploads', route => route.abort('failed'));
    await studentPage.locator('#student-video-file').setInputFiles({name: 'introduction.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes)});
    await studentPage.locator('#pending-cloud-upload').waitFor({state: 'visible'});
    await studentPage.unroute('**/api/uploads');
    await studentPage.reload();
    await studentPage.getByRole('button', {name: 'Retry upload', exact: true}).click();
    await studentPage.waitForFunction(() => document.querySelector('#student-video').src.startsWith('blob:') && !document.querySelector('dialog[open]'));
    await studentPage.reload();
    await studentPage.waitForFunction(() => document.querySelector('#student-video').readyState >= 2);
    await teacherPage.goto(app.origin + '/login');
    await teacherPage.evaluate(async () => {
      const cache = await caches.open('still-cloud-exports-legacy-test');
      await cache.put(new Request(location.origin + '/browser-exports/legacy.mp4'), new Response('old export'));
    });
    await teacherPage.goto(app.origin + studioPath);
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').readyState >= 2);
    await teacherPage.waitForFunction(async () => !(await caches.keys()).some(name => name.startsWith('still-cloud-exports-')));
    assert.equal(await teacherPage.locator('#export').isHidden(), true);
    assert.equal(await teacherPage.locator('#student-preview').isVisible(), false);
    await teacherPage.locator('#add-feedback').click();
    await teacherPage.locator('#feedback-note').fill('Watch your handshape.');
    await teacherPage.getByText('Private instructor note', {exact: true}).click();
    await teacherPage.locator('#private-note').fill('Private teacher assessment');
    await teacherPage.locator('#editor-record').click();
    await teacherPage.locator('#record-start').click();
    await teacherPage.locator('#record-stop').waitFor({state: 'visible'});
    await teacherPage.waitForTimeout(1700);
    await teacherPage.locator('#record-stop').click();
    await teacherPage.locator('#record-use').waitFor({state: 'visible'});
    await teacherPage.waitForFunction(() => !document.querySelector('#record-use').disabled);
    await teacherPage.locator('#trim-start').evaluate(input => {input.value = '0.25'; input.dispatchEvent(new Event('input', {bubbles: true}));});
    const trimmed = teacherPage.waitForResponse(response => response.url().endsWith('/complete') && response.request().method() === 'POST');
    await teacherPage.locator('#record-use').click();
    await trimmed;
    await teacherPage.waitForFunction(() => !document.querySelector('#recorder-dialog').open, null, {timeout: 15000}).catch(async () => {throw new Error('Recording did not save: ' + await teacherPage.locator('#toast').textContent() + '\n' + diagnostics.join('\n'));});
    await teacherPage.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Saved'));
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').readyState >= 2);
    const workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(workspace.state.submissions[0].feedback[0].clips.length, 1);
    const clip = workspace.assets.find(asset => asset.id === workspace.state.submissions[0].feedback[0].clips[0].asset_id);
    assert.equal(clip.trim_start, undefined, 'trimmed video starts at zero');
    assert.equal(clip.mime, 'video/mp4');
    await teacherPage.locator('#save-preview').click();
    await teacherPage.waitForFunction(() => document.querySelector('#save-preview').textContent === 'Undo');
    await teacherPage.reload();
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').readyState >= 2);
    assert.equal(await teacherPage.locator('#save-preview').textContent(), 'Undo');
    const originalAssetId = workspace.state.submissions[0].asset_id;
    await teacherPage.locator('#publish-review').click();
    await teacherPage.waitForFunction(() => document.querySelector('#publish-review').textContent === 'Published');
    const delivered = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(JSON.stringify(delivered).includes('Private teacher assessment'), false);
    assert.equal(delivered.state.submissions[0].published, true);
    assert.equal(delivered.state.submissions[0].feedback.length, 0, 'the published MP4 is the student-facing review');
    const publishedAssetId = delivered.state.submissions[0].asset_id;
    assert.notEqual(publishedAssetId, originalAssetId);
    assert.equal((await app.api(`/media/${originalAssetId}`, {cookie: student.cookie})).status, 403);
    const cacheResult = await teacherPage.evaluate(async ids => {
      const names = await caches.keys();
      const media = await caches.open(names.find(name => name.startsWith('still-cloud-media-')));
      return {published: !!await media.match(new Request(location.origin + `/media/${ids.published}`)), original: !!await media.match(new Request(location.origin + `/media/${ids.original}`)), names};
    }, {published: publishedAssetId, original: originalAssetId});
    assert.equal(cacheResult.published, true);
    assert.equal(cacheResult.original, false);
    assert.equal(cacheResult.names.some(name => name.startsWith('still-cloud-exports-')), false);
    await studentPage.reload();
    await studentPage.waitForFunction(() => document.querySelector('#student-video').readyState >= 2);
    const studentCache = await studentPage.evaluate(async ids => {
      const names = await caches.keys(), media = await caches.open(names.find(name => name.startsWith('still-cloud-media-')));
      return {published: !!await media.match(new Request(location.origin + `/media/${ids.published}`)), original: !!await media.match(new Request(location.origin + `/media/${ids.original}`))};
    }, {published: publishedAssetId, original: originalAssetId});
    assert.equal(studentCache.published, true);
    assert.equal(studentCache.original, false);
    assert.equal(await studentPage.locator('#student-upload').isDisabled(), true);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
