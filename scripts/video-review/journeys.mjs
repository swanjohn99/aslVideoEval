import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser, jsonResponse} from '../../tests/helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../../tests/classroom-functional/support.mjs';
import {videoPayload} from '../../tests/media-functional/mp4-helper.mjs';

const studio = '#unit-discussion';
const author = '[data-authoring]';
const tile = '.unit-video-tile';
const video = '.unit-player video';
const checkpoints = [5, 10];

async function seek(root, seconds) {
  const player = root.locator(video);
  await player.waitFor();
  await player.evaluate(async (el, target) => {
    el.pause();
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Seek timed out')), 12000);
      el.addEventListener('seeked', () => {clearTimeout(timeout); resolve();}, {once: true});
      el.currentTime = target;
    });
  }, seconds);
  return player;
}

async function submitVideo(page, offline) {
  const root = page.locator(studio);
  await root.locator('[data-open-composer]').click();
  await root.locator('[data-comment-file]').setInputFiles(await videoPayload('standard'));
  if (offline) await page.context().setOffline(true);
  await page.locator('dialog.student-record-dialog button.primary').click();
  if (offline) {
    await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith('clipresponse:pending-comment:')));
    await hold(1500);
    await page.context().setOffline(false);
  }
  await root.locator(tile).waitFor({timeout: 60000});
}

async function createQuiz(page) {
  const root = page.locator(author);
  await page.locator('.classes-edit-in-studio:visible').click();
  const add = root.locator('[data-add-instruction]:visible');
  await add.click();
  await root.locator('[data-authoring-file]').setInputFiles(await videoPayload('standard'));
  await page.locator('dialog.student-record-dialog button.primary').click();
  for (const seconds of checkpoints) {
    await root.locator("[data-comments] .unit-comment").filter({has: page.locator(tile)}).first().click({timeout: 30000});
    await seek(root, seconds);
    await add.click();
    await root.locator('[data-question-toggle]').check();
    const editor = root.locator('[data-authoring-editor]');
    const prompt = 'Which clip is playing at ' + seconds + ' seconds?';
    await editor.locator('[contenteditable=true]').fill(prompt);
    await root.locator('[data-question-choices]').fill('Standard\nAlternate');
    await root.locator('[data-question-correct]').selectOption('0');
    await editor.locator('[data-submit]').click();
    await root.locator('[data-comments]').getByText(prompt).first().waitFor();
  }
  await root.locator('[data-authoring-back]').click();
  await page.getByText('All changes saved', {exact: true}).waitFor();
}

export async function prepare(t, name) {
  const {app, session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const student = await session('student');
  const ids = await createPublishedAssignment(teacher);
  const invitation = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  const code = new URL(invitation.url).searchParams.get('code');
  await jsonResponse(student.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST', data: {coupon: '123'}
  });
  if (name === 'quiz') await createQuiz(teacher.page);
  if (name === 'feedback') {
    await student.page.goto(studioPath(ids, 'participating'));
    await submitVideo(student.page, false);
  }
  const actor = name === 'feedback' ? teacher : student;
  const browser = actor.context.browser();
  const storageState = await actor.context.storageState();
  return {browser, storageState, url: app.url + studioPath(ids, actor === teacher ? 'teaching' : 'participating')};
}

async function feedback(page, step) {
  const root = page.locator(studio);
  step('Open the submitted video and save a note at five seconds');
  await root.locator(tile).click();
  await seek(root, 5);
  await root.locator('[data-feedback]').click();
  await root.locator('#studio-evaluation-feedback-note').fill('Review the handshape at five seconds.');
  await hold(1800);
  await root.locator('#studio-evaluation-done-feedback').click();
  const marker = root.locator('[data-evaluation-markers] button');
  await marker.waitFor();
  await seek(root, 15);
  step('Check that the marker returns to 5 s and opens the matching note', true);
  await hold(1200);
  await marker.click();
  await root.locator('#studio-evaluation-feedback-note').waitFor();
  await hold(3000);
}

async function quiz(page, step) {
  const root = page.locator(studio);
  await root.locator(tile).first().click();
  const player = await seek(root, 2);
  await player.evaluate(el => el.play());
  for (const seconds of checkpoints) {
    step('Watch for the pause at ' + seconds + ' s and playback after the answer', true);
    const box = root.locator('[data-quiz-checkpoint]');
    await box.waitFor();
    await box.scrollIntoViewIfNeeded();
    await hold(1800);
    await box.locator('input[value="0"]').check();
    await box.locator('[data-checkpoint-submit]').click();
    await box.waitFor({state: 'hidden'});
    await hold(1600);
    step('Continue watching the lesson');
    await hold(1200);
  }
}

async function offline(page, step) {
  step('Submit the standard video offline and reconnect after local storage');
  await submitVideo(page, true);
  step('Reload Studio after synchronization');
  await page.reload();
  await hold(1100);
  const root = page.locator(studio);
  await root.locator(tile).click();
  const player = await seek(root, 30);
  step('Check the recovered standard clip advances from 30 s without freezing', true);
  await hold(1000);
  await player.evaluate(el => el.play());
  await hold(4500);
}

export const journeys = {feedback, quiz, offline};
