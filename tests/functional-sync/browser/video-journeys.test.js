import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {prepare} from '../../../scripts/video-review/journeys.mjs';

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
  await upload(student.page, clip);
  await student.page.locator(tile).waitFor({timeout: 60000});
  const [thread] = (await discussion(student.context, ids)).student_threads;
  const id = thread.comments[0].asset_id;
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
  const studentFeedback = async () => (await discussion(student.context, ids)).student_threads[0].teacher_evaluations;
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
  await root.locator('#studio-evaluation-done-feedback + button').click();
  await root.locator('#studio-evaluation-panel').getByText('Feedback published.', {exact:true}).waitFor();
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

test('students encounter stored checkpoints in order and answered checkpoints stay completed on reload', {timeout}, async t => {
  // Share just the synthetic setup with Q1. No capture, timed holds or manual steps.
  const {browser, storageState, url} = await prepare(t, 'quiz');
  const params = new URL(url).searchParams;
  const ids = {classId: params.get('class'), assignmentId: params.get('assignment')};
  const context = await browser.newContext({storageState, baseURL: new URL(url).origin});
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(url);
  const item = await studentAssignment(page, ids.classId);
  const questions = item.comments.filter(c => c.comment_kind === 'question');
  assert.deepEqual(questions.map(q => q.timestamp), [5, 10]);
  assert.doesNotMatch(JSON.stringify(item), /"correct_(choice|answer)"/);
  const [instruction] = item.comments.filter(c => c.asset_id);
  await acceptedBytes(context, instruction.asset_id, await videoPayload('standard'));
  await page.locator(tile).click();
  const box = page.locator('#studio-evaluation-panel [data-eval-quiz-student-view]');
  const answers = [];
  for (const q of questions) {
    assert.equal(q.parent_comment_id, instruction.id);
    await seek(page, q.timestamp - 1);
    await page.locator(player).evaluate(el => el.play());
    await box.waitFor();
    assert.equal(await box.locator('[data-eval-quiz-student-prompt]').textContent(), q.question.prompt);
    assert.equal(await page.locator(player).evaluate(el => el.paused), true);
    await atTime(page, q.timestamp);
    await box.locator('input[type="radio"]').first().check();
    await box.locator('[data-testid="eval-quiz-student-submit"]').click();
    await advancing(page, q.timestamp);
    answers.push([q.id, q.timestamp, 'Standard']);
  }
  await page.reload();
  await page.locator(tile).click();
  for (const q of questions) {
    await seek(page, q.timestamp - 1);
    await page.locator(player).evaluate(el => el.play());
    await advancing(page, q.timestamp);
    assert.equal(await box.isVisible(), false);
  }
  const [thread] = (await discussion(context, ids)).student_threads;
  assert.deepEqual(thread.comments.map(c => [c.parent_comment_id, c.timestamp, c.body]), answers);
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
  const pending = () => Object.keys(localStorage).find(key => key.startsWith('clipresponse:pending-comment:'));
  const key = await (await page.waitForFunction(pending)).jsonValue();
  const queued = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  assert.ok(queued.jobId && queued.commentId);
  assert.equal(await page.locator(tile).count(), 0);
  // Studio has no offline shell. Interrupt the page while disconnected and
  // reopen on reconnect, without restoring the upload from a test fixture.
  await assert.rejects(page.reload(), /ERR_INTERNET_DISCONNECTED/);
  await page.close();
  const recovered = await context.newPage();
  const requests = [];
  let committedStatus;
  const post = commentPath(ids) + '/student-comments';
  await recovered.route('**' + post, async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length > 1) return route.continue();
    const committed = await route.fetch();
    committedStatus = committed.status();
    await route.fulfill({status: 503, json: {error: 'Simulated lost acknowledgement'}});
  });
  await context.setOffline(false);
  await recovered.goto(path);
  await recovered.locator('#unit-discussion .unit-status').filter({hasText: 'Comment saved locally'}).waitFor({timeout: 45000});
  assert.equal(await recovered.evaluate(pending), key);
  await recovered.reload();
  await recovered.waitForFunction(k => !localStorage.getItem(k), key, {timeout: 30000});
  assert.equal(committedStatus, 200);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.client_request_id, queued.requestId);
    assert.deepEqual(request.comments.map(c => c.id), [queued.commentId]);
  }
  const [thread] = (await discussion(context, ids)).student_threads;
  assert.equal(thread.student_revision, 1);
  assert.deepEqual(thread.comments.map(c => c.id), [queued.commentId]);
  await acceptedBytes(context, thread.comments[0].asset_id, clip);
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
  await status.filter({hasText:'Video saved locally'}).waitFor();
  await page.reload();
  await reopenAuthoring(page, ids);
  await status.filter({hasText:'Video saved locally'}).waitFor();
  assert.equal(await root.locator('.unit-video-tile').count(), 0);
  await root.locator('[data-authoring-back]').click();
  const refreshed = page.waitForResponse(r => r.url().includes('/teacher/classes/revisions') && r.ok());
  await context.setOffline(false);
  await refreshed;
  await page.locator('#refresh:enabled').waitFor({state:'attached'});
  const saved = page.waitForResponse(r => r.url().endsWith('/teacher/classes/' + ids.classId) &&
    Boolean(r.request().headers()['x-save-id']), {timeout: 60000});
  await reopenAuthoring(page, ids);
  await status.filter({hasText:'Video saved.'}).waitFor({timeout: 45000});
  await root.locator('[data-authoring-back]').click();
  assert.ok((await saved).ok());
  await student.page.goto(studioPath(ids, 'participating'));
  const item = await studentAssignment(student.page, ids.classId);
  const videos = item.comments.filter(c => c.asset_id);
  assert.equal(videos.length, 1);
  await acceptedBytes(student.context, videos[0].asset_id, clip);
  await student.page.locator(tile).click();
  await seek(student.page, 90);
  await student.page.locator(player).evaluate(el => el.play());
  await advancing(student.page, 90);
});
