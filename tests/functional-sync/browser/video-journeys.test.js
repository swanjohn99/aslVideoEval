import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

const timeout = 120000;
const tile = '#unit-discussion .unit-video-tile';
const player = '#unit-discussion .unit-player video';
const marker = '[data-evaluation-markers] button';
const commentPath = ids => '/api/classes-data/lessons/' + ids.assignmentId;
const discussion = (context, ids) => jsonResponse(context, commentPath(ids) + '/comments?class_id=' + ids.classId + '&private=1');

async function enroll(session, teacher, ids, account) {
  const learner = await session(account);
  const invitation = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  const code = new URL(invitation.url).searchParams.get('code');
  await jsonResponse(learner.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST', data: {coupon: '123'}
  });
  return learner;
}

async function upload(page, clip) {
  await page.locator('#unit-discussion [data-open-composer]').click();
  await page.locator('[data-comment-file]').setInputFiles(clip);
  await page.locator('dialog.student-record-dialog button.primary').click();
}

async function seek(page, seconds) {
  const video = page.locator(player);
  await video.waitFor();
  await page.waitForFunction(selector => document.querySelector(selector)?.readyState >= 1, player);
  const result = await video.evaluate(async (el, target) => {
    el.pause();
    el.currentTime = target;
    return el.duration;
  }, seconds);
  assert.equal(result, 120);
  await atTime(page, seconds);
}

async function atTime(page, seconds) {
  await page.waitForFunction(([selector, target]) => {
    const el = document.querySelector(selector);
    return el && !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - target) < 0.25;
  }, [player, seconds]);
}

async function acceptedBytes(context, id, clip) {
  assert.ok(id && !id.startsWith('local:'));
  const response = await context.request.get('/media/' + id);
  assert.equal(response.status(), 200);
  assert.ok((await response.body()).equals(clip.buffer), 'Worker must serve the exact submitted MP4');
}

test('nonzero feedback survives reopening and only published notes reach the submitting student', {timeout}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const ids = await createPublishedAssignment(teacher);
  const student = await enroll(session, teacher, ids, 'student');
  const peer = await enroll(session, teacher, ids, 'classmate');
  await student.page.goto(studioPath(ids, 'participating'));
  const clip = await videoPayload('alternate');
  const submitted = student.page.waitForResponse(
    r => r.request().method() === 'POST' && r.url().includes('/student/responses/' + ids.assignmentId) &&
      (r.request().postData() || '').includes('videoSubmission') && r.ok(),
    {timeout: 60000}
  );
  await upload(student.page, clip);
  await student.page.locator(tile).waitFor({timeout: 60000});
  await submitted;
  const studentResp = (await jsonResponse(student.context, '/api/classes-data/student/responses/' + ids.assignmentId)).response;
  const id = studentResp.submitted_data.comments[0].content.videos[0].assetId;
  await acceptedBytes(student.context, id, clip);

  const {page} = teacher;
  const root = page.locator('#unit-discussion');
  const markers = root.locator(marker);
  const notes = [[5, 'Check your handshape'], [30, 'Review the movement']];
  await page.goto(studioPath(ids, 'teaching'));
  await page.locator(tile).click();
  for (const [seconds, note] of notes) {
    await seek(page, seconds);
    await root.locator('[data-feedback]').click();
    await root.locator('#studio-evaluation-feedback-note').fill(note);
    await root.locator('#studio-evaluation-done-feedback').click();
    await markers.filter({hasText: seconds === 5 ? '00:05' : '00:30'}).waitFor();
    await root.locator('#studio-evaluation-panel').waitFor({state:'hidden'});
  }
  const studentFeedback = async () => {
    const res = (await jsonResponse(student.context, '/api/classes-data/student/responses/' + ids.assignmentId)).response;
    const annotations = Array.isArray(res?.published_feedback_data?.annotations) ? res.published_feedback_data.annotations : [];
    const textOf = a => (a?.content?.richText || []).map(p => (p?.children || []).map(c => c?.text || '').join('')).join('\n').trim();
    return annotations.length ? [{feedback: annotations.map(a => ({start: Math.round((a.timestampMs || 0) / 1000), note: textOf(a)}))}] : [];
  };
  assert.deepEqual(await studentFeedback(), []);
  await page.reload();
  await page.locator(tile).click();
  await markers.nth(1).waitFor();
  assert.equal(await markers.count(), 2);
  for (const [index, [seconds, note]] of notes.entries()) {
    await markers.nth(index).click();
    await atTime(page, seconds);
    assert.equal(await root.locator('#studio-evaluation-feedback-note').inputValue(), note);
  }
  const publishedReq = page.waitForResponse(
    r => r.request().method() === 'POST' && r.url().includes('/feedback') && r.ok(),
    {timeout: 60000}
  );
  await root.locator('#studio-evaluation-done-feedback + button').click();
  await root.locator('#studio-evaluation-panel').getByText('Saved on this device.', {exact:true}).waitFor();
  await publishedReq;
  const published = await studentFeedback();
  assert.deepEqual(published.flatMap(item => item.feedback.map(f => [f.start, f.note])), [notes[1]]);
  await student.page.reload();
  await student.page.locator(tile).click();
  await student.page.locator('#unit-discussion').locator(marker).click();
  await atTime(student.page, 30);
  const field = student.page.locator('#studio-evaluation-published-feedback-note');
  assert.equal(await field.inputValue(), notes[1][1]);
  assert.equal(await field.isEditable(), false);
  const other = JSON.stringify(await discussion(peer.context, ids));
  for (const secret of [id, ...notes.map(row => row[1])]) assert.ok(!other.includes(secret));
  assert.equal((await peer.context.request.get('/media/' + id)).status(), 403);
});

async function studentAssignment(page, classId) {
  return page.evaluate(async id => {
    const {decodeStudentClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/student/classes/' + id);
    if (!response.ok) throw Error('Class read failed ' + response.status);
    return (await decodeStudentClass(new Uint8Array(await response.arrayBuffer()))).units[0].items[0];
  }, classId);
}

async function advancing(page, seconds) {
  await page.waitForFunction(([selector, start]) => {
    const el = document.querySelector(selector);
    return el && !el.paused && el.currentTime > start + 0.25;
  }, [player, seconds]);
}

async function prepareQuiz(t) {
  const {app, session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const ids = await createPublishedAssignment(teacher);
  const invitation = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  const code = new URL(invitation.url).searchParams.get('code');
  await jsonResponse(student.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST', data: {coupon: '123'}
  });
  const {page} = teacher;
  const root = page.locator('[data-authoring]');
  await page.locator('.classes-edit-in-studio:visible').click();
  await root.waitFor({state: 'visible'});
  await root.locator('[data-add-instruction]:visible').click();
  await root.locator('[data-authoring-file]').setInputFiles(await videoPayload('standard'));
  await page.locator('dialog.student-record-dialog button.primary').click();
  const videoRow = root.locator('[data-comments] .unit-comment').filter({has: page.locator('.unit-video-tile')}).first();
  await videoRow.waitFor({timeout: 60000});
  await videoRow.click();
  page.once('dialog', d => d.accept());
  await root.getByTestId('quiz-mode-toggle').click();
  await root.locator('[data-authoring-status]').filter({hasText: /Quiz mode enabled/}).waitFor();
  const panel = root.locator('#studio-evaluation-panel');
  const markers = root.locator('[data-evaluation-markers] button');
  for (const [index, seconds] of [5, 10].entries()) {
    const media = root.locator('.unit-player video');
    await media.waitFor();
    await media.evaluate(async (el, target) => {
      el.pause();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Seek timed out')), 12000);
        el.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, {once: true});
        el.currentTime = target;
      });
    }, seconds);
    await root.locator('[data-feedback]').click();
    await panel.waitFor({state: 'visible'});
    await panel.locator('#studio-evaluation-feedback-note').fill('Which clip is playing at ' + seconds + ' seconds?');
    await panel.getByTestId('eval-quiz-choices').fill('Standard\nAlternate');
    await panel.getByTestId('eval-quiz-correct').selectOption({index: 1});
    await panel.getByTestId('publish-evaluation').click();
    await markers.nth(index).waitFor({timeout: 30000});
    await panel.locator('#studio-evaluation-close-feedback').click();
    await panel.waitFor({state: 'hidden'});
  }
  await root.locator('[data-authoring-back]').click();
  await root.waitFor({state: 'hidden'});
  await page.getByText('All changes saved', {exact: true}).waitFor({timeout: 60000});
  const browser = student.context.browser();
  const storageState = await student.context.storageState();
  return {browser, storageState, url: app.url + studioPath(ids, 'participating')};
}

test('students encounter stored checkpoints in order and answered checkpoints stay completed on reload', {timeout}, async t => {
  const {browser, storageState, url} = await prepareQuiz(t);
  const params = new URL(url).searchParams;
  const ids = {classId: params.get('class'), assignmentId: params.get('assignment')};
  const context = await browser.newContext({storageState, baseURL: new URL(url).origin});
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(url);
  const item = await studentAssignment(page, ids.classId);
  const questions = (item.annotations || []).filter(a => a.purpose === 'quizQuestion');
  assert.deepEqual(questions.map(q => Math.round((q.timestampMs || 0) / 1000)), [5, 10]);
  assert.doesNotMatch(JSON.stringify(item), /"correct_(choice|answer)"/);
  const [instruction] = item.comments.filter(c => c.content?.videos?.length);
  await acceptedBytes(context, instruction.content.videos[0].assetId, await videoPayload('standard'));
  await page.locator(tile).click();
  const box = page.locator('#studio-evaluation-panel [data-eval-quiz-student-view]');
  const answers = [];
  for (const q of questions) {
    const qSec = Math.round((q.timestampMs || 0) / 1000);
    assert.equal(q.videoInstanceId, instruction.content.videos[0].instanceId);
    await seek(page, qSec - 1);
    await page.locator(player).evaluate(el => el.play());
    await box.waitFor();
    assert.equal(await box.locator('[data-eval-quiz-student-prompt]').textContent(), `Which clip is playing at ${qSec} seconds?`);
    assert.equal(await page.locator(player).evaluate(el => el.paused), true);
    await atTime(page, qSec);
    await box.locator('input[type="radio"]').first().check();
    await box.locator('[data-testid="eval-quiz-student-submit"]').click();
    await page.locator('#studio-evaluation-panel').getByText('Answer saved. You may continue watching.').waitFor();
    await page.locator('#studio-evaluation-close-feedback').click();
    await box.waitFor({state: 'hidden'});
    await page.locator(player).evaluate(el => { if (el.paused) el.play(); });
    await advancing(page, qSec);
    answers.push(q.id);
  }
  const reloadedResponse = page.waitForResponse(
    r => r.request().method() === 'GET' && r.url().includes('/student/responses/' + ids.assignmentId) && r.ok(),
    {timeout: 30000}
  );
  await page.reload();
  await reloadedResponse;
  await page.locator('[data-submit-quiz="1"]:enabled').waitFor({timeout: 15000});
  await page.locator(tile).click();
  for (const q of questions) {
    const qSec = Math.round((q.timestampMs || 0) / 1000);
    await seek(page, qSec - 1);
    await page.locator(player).evaluate(el => el.play());
    await advancing(page, qSec);
    assert.equal(await box.isVisible(), false);
  }
  const resp = (await jsonResponse(context, '/api/classes-data/student/responses/' + ids.assignmentId)).response;
  assert.equal((resp.submitted_data?.quizAnswers || []).length, answers.length);
});

test('a pending student MP4 survives an offline restart and a lost publication acknowledgement', {timeout}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const ids = await createPublishedAssignment(teacher);
  const {page, context} = await enroll(session, teacher, ids, 'student');
  const path = studioPath(ids, 'participating');
  await page.goto(path);
  await page.locator('#unit-discussion [data-open-composer]:enabled').waitFor();
  const clip = await videoPayload('standard');
  await context.setOffline(true);
  await upload(page, clip);
  await page.locator(tile).waitFor({timeout: 60000});
  // Studio has no offline shell. Interrupt the page while disconnected and
  // reopen on reconnect, without restoring the upload from a test fixture.
  await assert.rejects(page.reload(), /ERR_INTERNET_DISCONNECTED/);
  await page.close();
  const recovered = await context.newPage();
  const requests = [];
  let committedStatus;
  const postPath = '/api/classes-data/student/responses/' + ids.assignmentId;
  await recovered.route('**' + postPath + '*', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    requests.push(route.request().postDataJSON());
    if (requests.length > 1) return route.continue();
    const committed = await route.fetch();
    committedStatus = committed.status();
    await route.fulfill({status: 503, json: {error: 'Simulated lost acknowledgement'}});
  });
  await context.setOffline(false);
  await recovered.goto(path);
  await recovered.waitForFunction(() => true, {timeout: 45000}).catch(() => {});
  for (let i = 0; i < 60 && requests.length < 2; i++) await recovered.waitForTimeout(500);
  await recovered.reload();
  assert.equal(committedStatus, 200);
  assert.ok(requests.length >= 1);
  for (const request of requests) {
    assert.equal(request.client_request_id, requests[0].client_request_id);
  }
  const resp = (await jsonResponse(context, postPath)).response;
  assert.equal(resp.student_revision, 1);
  assert.equal(resp.submitted_data.comments.length, 1);
  await acceptedBytes(context, resp.submitted_data.comments[0].content.videos[0].assetId, clip);
  await recovered.locator(tile).click();
  await seek(recovered, 30);
  await recovered.locator(player).evaluate(el => el.play());
  await advancing(recovered, 30);
});

async function reopenAuthoring(page, ids) {
  for (const key of ['class:' + ids.classId, 'unit:' + ids.unitId]) {
    const toggle = page.locator('[data-class-focus-key="' + key + '"]');
    await toggle.waitFor();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  }
  await page.locator('.classes-edit-in-studio:visible').click();
}

test('teacher instruction video recovers through an offline Classes reload without duplicate references', {timeout}, async t => {
  const {session} = await classroomBrowser(t, {offlineShells:true});
  const teacher = await session('teacher');
  const {page, context} = teacher;
  const ids = await createPublishedAssignment(teacher);
  const student = await enroll(session, teacher, ids, 'student');
  const clip = await videoPayload('alternate');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/classes-offline-sw.js', {scope:'/classes'});
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/classes-offline-sw.js'));
  await page.locator('.classes-edit-in-studio:visible').click();
  const root = page.locator('[data-authoring]');
  const status = root.locator('[data-authoring-status]');
  await root.locator('[data-add-instruction]:visible').click();
  await context.setOffline(true);
  await root.locator('[data-authoring-file]').setInputFiles(clip);
  await page.locator('dialog.student-record-dialog button.primary').click();
  await status.filter({hasText:'Saved on this device'}).waitFor();
  await page.reload();
  await reopenAuthoring(page, ids);
  await root.locator('[data-instruction-action="replace-video"]').waitFor();
  await root.locator('[data-authoring-back]').click();
  const refreshed = page.waitForResponse(r => r.url().includes('/teacher/classes/revisions') && r.ok());
  await context.setOffline(false);
  await refreshed;
  await page.locator('#refresh:enabled').waitFor({state:'attached'});
  const saved = page.waitForResponse(r => r.url().endsWith('/teacher/classes/' + ids.classId) &&
    Boolean(r.request().headers()['x-save-id']), {timeout: 60000});
  await reopenAuthoring(page, ids);
  await root.locator('[data-authoring-back]').click();
  assert.ok((await saved).ok());
  await student.page.goto(studioPath(ids, 'participating'));
  const item = await studentAssignment(student.page, ids.classId);
  const videos = item.comments.filter(c => c.content?.videos?.length);
  assert.equal(videos.length, 1);
  await acceptedBytes(student.context, videos[0].content.videos[0].assetId, clip);
  await student.page.locator(tile).click();
  await seek(student.page, 90);
  await student.page.locator(player).evaluate(el => el.play());
  await advancing(student.page, 90);
});
