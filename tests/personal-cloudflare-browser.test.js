import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('Studio mixes unit videos with submissions and supports timestamped unit discussion', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const teacher = await app.account('unit-teacher'), student = await app.account('unit-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL foundations'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Handshape and movement'}}, 201);
    const emptyUnit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Next unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Class response', description: 'Show what you noticed.'}}, 201);
    const emptyClass = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Empty class'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    const buffer = await readFile(new URL('../data/library/media/1962a3e05c9b40bab9ed5afc50c5c3ea.mp4', import.meta.url));
    await app.upload(teacher, {kind: 'assignment', assignment_id: assignment.id, filename: 'Assignment prompt.mp4'}, buffer);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id, filename: 'Student response.mp4'}, buffer);
    await app.upload(teacher, {kind: 'unit_feedback', unit_id: emptyUnit.id, title: 'Independent unit example'}, buffer);
    browser = await chromium.launch({headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const teacherContext = await browser.newContext({viewport: {width: 1440, height: 1000}});
    await teacherContext.addCookies([{name: 'still_session', value: teacher.cookie.split('=')[1], url: app.origin}]);
    const teacherPage = await teacherContext.newPage(), errors = [];
    teacherPage.on('pageerror', error => errors.push(error.message));
    await teacherPage.goto(app.origin + '/classes');
    assert.equal(await teacherPage.getByRole('link', {name: /Post \/ discuss unit videos/}).count(), 0);
    await teacherPage.goto(`${app.origin}/studio?view=teaching&class=${course.id}&unit=${unit.id}`);
    await teacherPage.locator('#unit-discussion').waitFor({state: 'visible'});
    assert.equal(await teacherPage.locator('#video-path select').count(), 2);
    assert.equal(await teacherPage.locator('#video-path select[aria-label="Assignment"]').count(), 0);
    let uploadAttempts = 0;
    await teacherPage.route('**/api/uploads', async route => {
      if (++uploadAttempts === 2) {await route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Temporary upload failure.'})}); return;}
      await route.continue();
    });
    await teacherPage.getByRole('button', {name: /Post videos/}).click();
    await teacherPage.locator('[data-files]').setInputFiles([
      {name: 'Example one.mp4', mimeType: 'video/mp4', buffer}, {name: 'Example two.mp4', mimeType: 'video/mp4', buffer},
    ]);
    await teacherPage.getByText(/Temporary upload failure.*saved/).waitFor();
    assert.equal(await teacherPage.locator('[data-files]').evaluate(input => input.files.length), 1);
    await teacherPage.getByRole('button', {name: /Retry remaining video/}).click();
    await teacherPage.waitForFunction(() => document.querySelectorAll('.unit-video-card').length === 3);
    assert.equal(await teacherPage.locator('.unit-video-card').count(), 3);
    assert.match(await teacherPage.locator('.unit-video-card').first().innerText(), /Unit video · Posted by teacher/);
    assert.equal(await teacherPage.locator('.unit-video-card').first().locator('.video-list-name').count(), 1);
    await teacherPage.locator('.unit-video-card').filter({hasText: 'Example one'}).click();
    await teacherPage.locator('.unit-player video').waitFor({state: 'visible'});
    assert.equal(await teacherPage.locator('.unit-watch h1').textContent(), 'Example one');
    const videoId = new URL(teacherPage.url()).searchParams.get('unit_video');
    assert.equal(new URL(teacherPage.url()).searchParams.has('assignment'), false);
    await teacherPage.locator('#video-path select[aria-label="Unit"]').selectOption(emptyUnit.id);
    await teacherPage.getByRole('button', {name: 'Remove video'}).waitFor();
    assert.equal(await teacherPage.locator('.unit-watch h1').textContent(), 'Independent unit example');
    await teacherPage.locator('#video-path select[aria-label="Class"]').selectOption(emptyClass.id);
    await teacherPage.getByText('No units yet', {exact: true}).waitFor();
    await teacherPage.locator('#video-path select[aria-label="Class"]').selectOption(course.id);
    await teacherPage.locator('.unit-video-card').filter({hasText: 'Example one'}).click();

    const studentContext = await browser.newContext({viewport: {width: 1440, height: 1000}});
    await studentContext.addCookies([{name: 'still_session', value: student.cookie.split('=')[1], url: app.origin}]);
    const page = await studentContext.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${app.origin}/feedback?class=${course.id}&unit=${unit.id}&video=${videoId}`);
    await page.locator('#unit-comment-body:not([disabled])').waitFor();
    assert.equal(new URL(page.url()).pathname, '/studio');
    assert.equal(new URL(page.url()).searchParams.get('unit_video'), videoId);
    assert.equal(await page.locator('.unit-video-card').count(), 3);
    assert.equal(await page.locator('#video-list .video-list-card.selected').count(), 1);
    assert.equal(await page.locator('.video-list-card:not(.unit-video-card)').filter({hasText: 'Class response'}).count(), 1);
    const listTop = await page.locator('#video-list').evaluate(list => {list.scrollTop = 80; return list.scrollTop;});
    await page.locator('.unit-player video').evaluate(async video => {await video.play(); video.currentTime = 0.5;});
    await page.locator('#unit-comment-body').focus();
    assert.equal(await page.locator('.unit-player video').evaluate(video => video.paused), true);
    await page.locator('#unit-comment-body').fill('Why does the handshape change here?');
    await page.locator('.unit-video-card').filter({hasText: 'Example two'}).click();
    assert.equal(await page.locator('#unit-comment-body').inputValue(), '');
    await page.locator('.unit-video-card').filter({hasText: 'Example one'}).click();
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.entryId), videoId);
    assert.equal(await page.locator('#unit-comment-body').inputValue(), 'Why does the handshape change here?');
    assert.equal(await page.locator('#video-list').evaluate(list => list.scrollTop), listTop);
    const listOrder = await page.locator('#video-list .video-list-card').allInnerTexts();
    await page.locator('.video-list-card:not(.unit-video-card)').filter({hasText: 'Class response'}).click();
    assert.equal(await page.locator('#unit-discussion').isVisible(), false);
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').count(), 1);
    assert.equal(await page.locator('#video-list').evaluate(list => list.scrollTop), listTop);
    await page.locator('.unit-video-card').filter({hasText: 'Example one'}).click();
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').count(), 0);
    assert.deepEqual(await page.locator('#video-list .video-list-card').allInnerTexts(), listOrder);
    await page.locator('#unit-comment-body').press('Enter');
    await page.locator('.unit-comment').getByText('Why does the handshape change here?', {exact: true}).waitFor();
    const comment = await app.ok(`/api/feedback/videos/${videoId}/comments`, {cookie: student.cookie});
    assert.ok(comment.comments[0].timestamp >= 0.5 && comment.comments[0].timestamp < 1.5);
    assert.equal(await page.locator('.unit-marker').count(), 1);
    await page.locator('.unit-player video').evaluate(video => video.pause());
    await page.locator('.unit-comment-time').click();
    assert.ok(Math.abs(await page.locator('.unit-player video').evaluate(video => video.currentTime) - comment.comments[0].timestamp) < 0.1);
    await page.locator('.unit-video-card').filter({hasText: 'Example two'}).click();
    assert.equal(await page.locator('.unit-comment').count(), 0);
    await page.locator('.unit-video-card').filter({hasText: 'Example one'}).click();
    await page.locator('.unit-comment').waitFor();
    await page.reload();
    await page.locator('.unit-comment').waitFor();
    await page.getByLabel('Comment filter').selectOption('teacher');
    await page.getByText('No comments match this filter.', {exact: true}).waitFor();
    await page.getByLabel('Comment filter').selectOption('all');
    await page.locator('.unit-player video').evaluate(async video => {
      await video.play(); await new Promise(resolve => video.requestVideoFrameCallback(resolve)); video.pause();
    });
    await page.screenshot({path: 'test-results/unit-feedback-desktop.png', fullPage: true});
    await teacherPage.locator('[data-refresh]').click();
    await teacherPage.locator('.unit-comment').waitFor();
    await teacherPage.locator('.unit-comment footer').getByRole('button', {name: 'Delete'}).click();
    await teacherPage.locator('.unit-comment').waitFor({state: 'hidden'});
    await teacherPage.locator('.unit-actions').getByRole('button', {name: 'Record video'}).click();
    await teacherPage.getByRole('heading', {name: 'Record unit video'}).waitFor();
    await teacherPage.getByRole('button', {name: 'Record', exact: true}).click();
    await teacherPage.waitForTimeout(1100);
    assert.equal(await teacherPage.getByRole('button', {name: 'Stop', exact: true}).isVisible(), true,
      await teacherPage.locator('.student-record-dialog').textContent());
    await teacherPage.getByRole('button', {name: 'Pause', exact: true}).click();
    await teacherPage.getByRole('button', {name: 'Resume', exact: true}).click();
    await teacherPage.getByRole('button', {name: 'Stop', exact: true}).click();
    await teacherPage.getByRole('button', {name: 'Submit video', exact: true}).click();
    await teacherPage.waitForFunction(() => document.querySelectorAll('.unit-video-card').length === 4);
    await teacherPage.getByRole('heading', {name: 'Record unit video'}).waitFor({state: 'hidden'});
    await teacherPage.locator('#video-path select[aria-label="Unit"]').selectOption(emptyUnit.id);
    teacherPage.once('dialog', dialog => void dialog.accept());
    await teacherPage.getByRole('button', {name: 'Remove video'}).click();
    await teacherPage.locator('.unit-video-card').filter({hasText: 'Independent unit example'}).waitFor({state: 'detached'});
    assert.equal(new URL(teacherPage.url()).searchParams.has('unit_video'), false);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});

test('Google is the only login action and cancellation offers another attempt', async () => {
  const app = await personalCloudflareFixture({bindings: {GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret', APP_ORIGIN: 'https://personal.test'}});
  let browser;
  try {
    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + '/login');
    await page.locator('#google-sign-in:not([hidden])').waitFor();
    assert.equal(await page.getByRole('link', {name: 'Continue with Google'}).getAttribute('href'), '/api/auth/google/start');
    assert.equal(await page.locator('input[type=password], .turnstile, #signup-form').count(), 0);
    assert.equal(await page.getByRole('heading', {name: 'Video assignments and feedback for language courses'}).isVisible(), true);
    assert.equal(await page.getByRole('heading', {name: 'Your feedback library grows with you'}).isVisible(), true);
    assert.equal(await page.locator('.product-preview').isVisible(), true);
    assert.match(await page.locator('body').getAttribute('class'), /(?:^|\s)landing-mode(?:\s|$)/);
    await page.goto(app.origin + '/login?error=google_cancelled');
    await page.getByText('Sign-in was cancelled. You can try again.', {exact: true}).waitFor();
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});

test('teacher and student can play submission and assignment videos while breadcrumbs remain visible', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const teacher = await app.account('playback-teacher'), student = await app.account('playback-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Playback class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Playback unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Playback assignment', description: 'Watch the example and sign a response.'}}, 201);
    const empty = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Empty assignment', description: 'No submissions yet.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    // This checked-in MP4 contains real video frames; the default upload fixture only contains an MP4 header.
    const video = new Uint8Array(await readFile(new URL('../data/library/media/1962a3e05c9b40bab9ed5afc50c5c3ea.mp4', import.meta.url)));
    await app.upload(teacher, {kind: 'assignment', assignment_id: assignment.id}, video);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id}, video);
    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const context = await browser.newContext();
    const errors = [];
    const open = async (actor, path) => {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await context.addCookies([{name: 'still_session', value: actor.cookie.split('=')[1], url: app.origin}]);
      await page.goto(app.origin + path);
      await page.locator('#video-path select[aria-label="Assignment"]').waitFor();
      return page;
    };
    const teacherPage = await open(teacher, `/studio?view=teaching&class=${course.id}&assignment=${assignment.id}`);
    const path = teacherPage.locator('#video-path');
    assert.equal(await path.locator('select[aria-label="Class"]').inputValue(), course.id);
    assert.equal(await path.locator('select[aria-label="Unit"]').inputValue(), unit.id);
    assert.equal(await path.locator('select[aria-label="Assignment"]').inputValue(), assignment.id);
    await teacherPage.locator('#student-video').evaluate(element => element.play());
    await teacherPage.waitForFunction(() => document.querySelector('#student-video').currentTime > 0.2);
    await path.locator('select[aria-label="Assignment"]').selectOption(empty.id);
    assert.equal(await path.locator('select[aria-label="Assignment"]').inputValue(), empty.id);
    assert.equal(await path.locator('select[aria-label="Class"]').inputValue(), course.id);
    await path.locator('select[aria-label="Assignment"]').selectOption(assignment.id);
    await teacherPage.locator('#video-list .video-list-card').first().click();
    assert.equal(await path.locator('select[aria-label="Assignment"]').inputValue(), assignment.id);
    await teacherPage.close();

    const studentPage = await open(student, '/studio?view=participating');
    assert.equal(await studentPage.locator('#video-path select[aria-label="Assignment"]').inputValue(), assignment.id);
    await studentPage.locator('#student-video').evaluate(element => element.play());
    await studentPage.waitForFunction(() => document.querySelector('#student-video').currentTime > 0.2);
    await studentPage.locator('#view-assignment').click();
    const assignmentVideo = studentPage.locator('#student-assignment-landing video');
    await assignmentVideo.waitFor({state: 'visible'});
    assert.equal(await studentPage.locator('#student-video').isHidden(), true);
    assert.equal(await studentPage.locator('#render-status').evaluate(element => element.hidden), true);
    await assignmentVideo.evaluate(element => element.play());
    await studentPage.waitForFunction(() => document.querySelector('#student-assignment-landing video').currentTime > 0.2);
    await studentPage.locator('#view-assignment').click();
    await studentPage.locator('#student-video').waitFor({state: 'visible'});
    assert.equal(await studentPage.locator('#render-status').evaluate(element => element.hidden), true);
    assert.equal(await studentPage.locator('#render-status').isHidden(), true);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});

test('timed evaluation prepares locally, consumes Yes once and uploads a combined native-resolution video', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const teacher = await app.account('timed-browser-teacher'), student = await app.account('timed-browser-student');
    const course = await app.ok('/api/classes', {cookie:teacher.cookie, body:{name:'Timed browser class'}}, 201);
    const unit = await app.ok('/api/units', {cookie:teacher.cookie, body:{class_id:course.id,title:'Timed browser unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie,
      body:{unit_id:unit.id,name:'Timed browser assignment',description:'Watch and respond.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie:teacher.cookie, body:{emails:[student.email]}}, 201);
    const source = new Uint8Array(await readFile(new URL('../data/library/media/1962a3e05c9b40bab9ed5afc50c5c3ea.mp4', import.meta.url)));
    await app.upload(teacher, {kind:'assignment',assignment_id:assignment.id}, source);
    await app.ok(`/api/assignments/${assignment.id}`, {cookie:teacher.cookie, method:'PATCH',
      body:{name:'Timed browser assignment',description:'Watch and respond.',extra_time_seconds:3,max_attempts:2}});
    browser = await chromium.launch({headless:true, args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'],
      ...(process.env.ASL_TEST_BROWSER ? {executablePath:process.env.ASL_TEST_BROWSER} : {channel:'chrome'})});
    const teacherContext = await browser.newContext({viewport:{width:1200,height:900}});
    await teacherContext.addCookies([{name:'still_session',value:teacher.cookie.split('=')[1],url:app.origin}]);
    const teacherPage = await teacherContext.newPage(); await teacherPage.goto(app.origin + '/classes');
    let teacherRow = teacherPage.locator('.assignment-row').filter({hasText:'Timed browser assignment'});
    await teacherRow.getByRole('button', {name:'Edit'}).click();
    assert.equal(await teacherPage.locator('#assignment-extra-time').inputValue(), '3');
    await teacherPage.locator('#text-dialog').getByRole('button', {name:'Cancel'}).click();
    const context = await browser.newContext({viewport:{width:1200,height:900}});
    await context.addCookies([{name:'still_session',value:student.cookie.split('=')[1],url:app.origin}]);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + '/studio?view=participating');
    const start = page.getByRole('button', {name:'Start evaluation'});
    await start.waitFor();
    assert.equal(await page.locator('#student-assignment-landing video').count(), 0);
    await start.click();
    const dialog = page.locator('.timed-evaluation-dialog'); await dialog.waitFor();
    assert.equal(await dialog.locator('.timed-video-slot').count(), 2);
    await page.setViewportSize({width:390,height:800});
    assert.equal(await dialog.locator('.timed-live').isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.setViewportSize({width:1200,height:900});
    await dialog.getByRole('button', {name:'No', exact:true}).click();
    await dialog.waitFor({state:'detached'});
    assert.equal((await app.ok('/api/lms/dashboard', {cookie:student.cookie})).classes_participating[0].units[0].assignments[0].evaluation_attempt, null);

    await start.click(); await page.locator('.timed-evaluation-dialog').waitFor();
    const dimensions = await page.locator('.timed-evaluation-dialog').evaluate(node => {
      const [teacherVideo, camera] = node.querySelectorAll('video');
      const settings = camera.srcObject.getVideoTracks()[0].getSettings();
      return {teacherWidth:teacherVideo.videoWidth,teacherHeight:teacherVideo.videoHeight,teacherDuration:teacherVideo.duration,
        studentWidth:settings.width,studentHeight:settings.height};
    });
    await page.getByRole('button', {name:'Yes, start evaluation'}).click();
    const stop = dialog.getByRole('button', {name:'Stop recording'});
    await stop.waitFor();
    assert.equal(await stop.isDisabled(), true);
    await page.getByText('The End', {exact:true}).waitFor({timeout:20000});
    assert.equal(await stop.isEnabled(), true);
    await stop.click();
    await page.locator('.timed-evaluation-dialog').waitFor({state:'detached',timeout:45000});
    const workspace = await app.ok('/api/state?view=participating', {cookie:student.cookie});
    assert.equal(workspace.state.submissions.length, 1);
    const asset = workspace.assets.find(row => row.id === workspace.state.submissions[0].asset_id);
    const paneWidth = Math.ceil(Math.max(dimensions.teacherWidth, dimensions.studentWidth) / 2) * 2;
    const outputHeight = Math.ceil(Math.max(dimensions.teacherHeight, dimensions.studentHeight) / 2) * 2;
    assert.equal(asset.width, paneWidth * 2);
    assert.equal(asset.height, outputHeight);
    assert.ok(asset.duration >= dimensions.teacherDuration - .5 && asset.duration <= dimensions.teacherDuration + 4);
    await page.goto(app.origin + `/studio?view=participating&assignment=${assignment.id}`);
    const nextStart = page.getByRole('button', {name:'Start evaluation'});
    if (!await nextStart.isVisible()) await page.locator('#view-assignment').click();
    await nextStart.waitFor();
    await nextStart.click();
    assert.match(await page.locator('.timed-warning').textContent(), /deletes your previous recording/);
    await page.getByRole('button', {name:'No', exact:true}).click();
    assert.equal((await app.ok('/api/state?view=participating', {cookie:student.cookie})).state.submissions.length, 1);
    const hasAudio = await page.evaluate(async assetId => {
      const response = await fetch('/media/' + encodeURIComponent(assetId));
      const {Input, BlobSource, ALL_FORMATS} = await import('/vendor/mediabunny.mjs');
      const input = new Input({source:new BlobSource(await response.blob()),formats:ALL_FORMATS});
      try {return !!await input.getPrimaryAudioTrack();} finally {input.dispose();}
    }, asset.id);
    assert.equal(hasAudio, true);
    assert.equal((await app.ok(`/api/assignments/${assignment.id}/evaluation-attempts`, {cookie:teacher.cookie})).attempts[0].status, 'submitted');
    await teacherPage.reload();
    teacherRow = teacherPage.locator('.assignment-row').filter({hasText:'Timed browser assignment'});
    await teacherRow.getByRole('button', {name:'Edit'}).click();
    await teacherPage.locator('#evaluation-attempt-list').getByText(/submitted/).waitFor();
    assert.equal(await teacherPage.locator('#evaluation-attempt-list').getByRole('button', {name:'Reset attempt'}).isVisible(), true);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});

test('Review supports class-scoped and global participating video navigation', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const user = await app.account('review-user'), owner = await app.account('review-owner');
    const empty = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Empty teaching class'}}, 201);
    const taught = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Teaching class'}}, 201);
    const taughtUnit = await app.ok('/api/units', {cookie: user.cookie, body: {class_id: taught.id, title: 'Teaching unit'}}, 201);
    const taughtAssignment = await app.ok('/api/assignments', {cookie: user.cookie, body: {unit_id: taughtUnit.id, name: 'Teaching assignment', description: 'Teaching prompt'}}, 201);
    const enrolled = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Student class'}}, 201);
    const enrolledUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: enrolled.id, title: 'Student unit'}}, 201);
    const enrolledAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, name: 'Student assignment', description: 'Student prompt'}}, 201);
    const emptyAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, name: 'ZZ Empty assignment', description: 'Empty prompt'}}, 201);
    const recent = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Recent class'}}, 201);
    const recentUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: recent.id, title: 'Recent unit'}}, 201);
    const recentAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: recentUnit.id, name: 'Recent assignment', description: 'Recent prompt'}}, 201);
    await app.ok(`/api/classes/${enrolled.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);
    await app.ok(`/api/classes/${recent.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);
    await app.upload(user, {kind: 'submission', assignment_id: enrolledAssignment.id, filename: 'mine.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(1000, enrolledAssignment.id).run();
    await app.upload(user, {kind: 'submission', assignment_id: recentAssignment.id, filename: 'recent.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(2000, recentAssignment.id).run();

    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const context = await browser.newContext();
    await context.addCookies([{name: 'still_session', value: user.cookie.split('=')[1], url: app.origin}]);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + '/studio');
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    await page.waitForURL(/view=teaching/);
    assert.match(page.url(), /view=teaching/, JSON.stringify({errors, saveState: await page.locator('#save-state').textContent(), toast: await page.locator('#toast').textContent()}));
    assert.equal(await page.locator('#classes-link').textContent(), 'Classes');
    assert.equal(await page.locator('#classes-link').getAttribute('href'), '/classes');
    const classPicker = page.locator('#video-path select[aria-label="Class"]');
    assert.deepEqual(await classPicker.locator('option').allTextContents(), [
      'Empty teaching class — Teacher', 'Teaching class — Teacher', 'Recent class — Student', 'Student class — Student',
    ]);

    await classPicker.selectOption(empty.id);
    await page.getByText('No units yet', {exact: true}).waitFor();
    await page.goto(`${app.origin}/studio?view=teaching&class=${taught.id}&assignment=${taughtAssignment.id}`);
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    await page.waitForURL(new RegExp(`view=teaching.*class=${taught.id}.*assignment=${taughtAssignment.id}`));
    assert.equal(await page.locator('#classes-link').textContent(), 'Classes');
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    await page.waitForURL(/\/studio$/);
    await page.locator('#video-path select[aria-label="Class"]').waitFor({state: 'visible'});
    await page.locator('#video-list .video-list-card').first().waitFor();
    assert.equal(await page.locator('#video-list .video-list-card').count(), 3);
    assert.match(await page.locator('#video-list .video-list-card:not(.empty-submission-card)').first().textContent(), /Recent class.*Recent unit.*Recent assignment/s);
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), recent.id);
    assert.equal(await page.locator('#video-path select[aria-label="Unit"]').inputValue(), recentUnit.id);
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').inputValue(), recentAssignment.id);
    const initialOrder = await page.locator('#video-list .video-list-context').allTextContents();
    await page.locator('#video-list .video-list-card:not(.empty-submission-card)').nth(1).click();
    assert.equal(await page.locator('#video-list .video-list-card.selected').count(), 1);
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').inputValue(), enrolledAssignment.id);
    assert.deepEqual(await page.locator('#video-list .video-list-context').allTextContents(), initialOrder);
    assert.equal(await page.locator('#classes-link').isVisible(), true);
    assert.equal(await page.locator('.topbar #classes-link').count(), 1);

    // A second selection rerenders the breadcrumb and keeps stage actions in place.
    await page.locator('#video-list .video-list-card:not(.empty-submission-card)').first().click();
    assert.equal(await page.locator('.topbar #classes-link').count(), 1);
    assert.equal(await page.locator('.stage-actions .preview-toggle').count(), 1);

    // Breadcrumb choices promote their assignment without filtering the list.
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.equal(await page.locator('#video-list .video-list-card').count(), 3);
    assert.equal(new URL(page.url()).pathname, '/studio');

    // An empty assignment opens its details and offers an upload action.
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    await page.locator('#video-path select[aria-label="Assignment"]').selectOption(emptyAssignment.id);
    const emptyTile = page.locator('#video-list .empty-submission-card');
    await emptyTile.waitFor();
    assert.match(await emptyTile.textContent(), /No submission yet.*Empty assignment/s);
    assert.equal(await page.locator('#video-list .video-list-card').count(), 3);
    assert.equal(await page.locator('#student-upload').isEnabled(), true);
    await page.evaluate(() => {
      window.__studentFileClicks = 0;
      document.querySelector('#student-video-file').addEventListener('click', () => window.__studentFileClicks++);
    });
    await emptyTile.click();
    await page.locator('#student-assignment-landing:not([hidden])').waitFor();
    await page.locator('#student-assignment-landing').getByRole('button', {name: 'Upload video'}).evaluate(button => button.click());
    assert.equal(await page.evaluate(() => window.__studentFileClicks), 1);
    await app.upload(user, {kind: 'submission', assignment_id: emptyAssignment.id, filename: 'new.mp4'});
    await page.goto(app.origin + '/studio?view=participating');
    await page.locator('#video-list .video-list-card').first().waitFor();
    assert.equal(await page.locator('#video-list .empty-submission-card').count(), 0);
    assert.match(await page.locator('#video-list .video-list-context').first().textContent(), /Student class.*Empty assignment/s);
    assert.equal(new URL(page.url()).pathname, '/studio');

    await page.setViewportSize({width: 760, height: 800});
    assert.equal(await page.locator('#video-list-panel').isVisible(), true);
    assert.equal(await page.locator('#video-path').isVisible(), true);

    await page.goto(app.origin + '/studio?view=participating');
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    assert.equal(new URL(page.url()).pathname, '/studio');
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
