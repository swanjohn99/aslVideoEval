import {classroomBrowser, jsonResponse} from './classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../classroom-functional/support.mjs';
import {videoPayload} from '../media-functional/mp4-helper.mjs';

export const tile = '#unit-discussion .unit-video-tile';
export const player = '#unit-discussion .unit-player video';
export const correction = '#studio-evaluation-feedback-clip-video';
const author = '[data-authoring]';
const replace = '[data-instruction-action="replace-video"]';
const field = '#studio-evaluation-';

export async function classroom(t) {
  const {session, app} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const ids = await createPublishedAssignment(teacher);
  const student = await session('student');
  const invite = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  const code = new URL(invite.url).searchParams.get('code');
  await jsonResponse(student.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST', data: {coupon: '123'}
  });
  const url = app.url + studioPath(ids, 'participating');
  const path = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
  const feedback = async actor => (await jsonResponse(actor.context, path)).student_threads[0].teacher_evaluations;
  return {teacher, student, ids, url, feedback};
}

export async function seek(page, selector, seconds) {
  const video = page.locator(selector);
  await video.waitFor();
  await page.waitForFunction(s => document.querySelector(s)?.readyState >= 1, selector);
  return video.evaluate(async (el, target) => {
    el.pause();
    el.currentTime = target;
    await new Promise(resolve => el.addEventListener('seeked', resolve, {once: true}));
    return [el.duration, el.currentTime];
  }, seconds);
}

async function closeEditor(page) {
  await page.locator('[data-authoring-back]').click();
  await page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
}

export async function uploadInstruction({teacher}) {
  const {page} = teacher;
  await page.locator('.classes-edit-in-studio:visible').click();
  const root = page.locator(author);
  await root.locator('[data-add-instruction]:visible').click();
  await root.locator('[data-authoring-file]').setInputFiles(await videoPayload('standard'));
  await page.locator('dialog.student-record-dialog button.primary').click();
  await root.locator(replace).waitFor({timeout: 60000});
  await closeEditor(page);
}

export async function replaceInstruction({teacher, ids}, accept) {
  const {page} = teacher;
  await page.locator('.classes-edit-in-studio:visible').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator(replace).click();
  const prompt = page.waitForEvent('dialog');
  const selected = (await chooser).setFiles(await videoPayload('alternate'));
  const dialog = await prompt;
  const saved = accept ? page.waitForResponse(r => r.url().endsWith('/teacher/classes/' + ids.classId) &&
    Boolean(r.request().headers()['x-save-id']), {timeout:60000}) : null;
  if (accept) await dialog.accept();
  else await dialog.dismiss();
  await selected;
  if (accept) await page.locator('[data-authoring-status]').filter({hasText: 'Video saved.'}).waitFor({timeout: 60000});
  await closeEditor(page);
  if (saved && !(await saved).ok()) throw Error('Replacement class save failed');
}

export async function items({teacher, ids}) {
  return teacher.page.evaluate(async id => {
    const {decodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/teacher/classes/' + id);
    if (!response.ok) throw Error('Class read failed');
    return (await decodeClass(new Uint8Array(await response.arrayBuffer()))).units[0].items;
  }, ids.classId);
}

export async function libraryItems(room) {
  const {page} = room.teacher;
  await page.locator('.classes-edit-in-studio:visible').click();
  await page.locator('[data-authoring] .authoring-header button').filter({hasText:'Add to Library'}).click();
  await page.getByText('Copy saved to Library.', {exact: true}).waitFor();
  await closeEditor(page);
  for (const mode of ['Link', 'Copy']) {
    await page.locator('.hierarchy-add-menu summary').filter({hasText:'+Assignment'}).click();
    await page.locator('.hierarchy-add-menu[open] .row-menu-options button').last().click();
    await page.locator('dialog [data-' + mode.toLowerCase() + ']').click();
    await page.getByRole('dialog').waitFor({state: 'hidden'});
    await page.getByText('All changes saved', {exact: true}).waitFor({state:'attached'});
  }
  return (await items(room)).filter(item => item.id !== room.ids.assignmentId);
}

export async function draftCorrection({teacher, student, ids, url}) {
  await student.page.goto(url);
  await student.page.locator('#unit-discussion [data-open-composer]').click();
  await student.page.locator('[data-comment-file]').setInputFiles(await videoPayload('standard'));
  await student.page.locator('dialog.student-record-dialog button.primary').click();
  await student.page.locator(tile).waitFor({timeout: 60000});
  const {page} = teacher;
  await page.goto(studioPath(ids, 'teaching'));
  await page.locator(tile).click();
  await seek(page, player, 5);
  await page.locator('#unit-discussion [data-feedback]').click();
  await page.locator(field + 'feedback-note').fill('Review the handshape');
  const chooser = page.waitForEvent('filechooser');
  await page.locator(field + 'editor-upload').click();
  await (await chooser).setFiles(await videoPayload('alternate'));
  await page.locator(field + 'feedback-save-library').click({timeout: 60000});
  const library = page.locator('#shared-response-library-dialog');
  await library.locator('#teaching-library-save').click();
  await library.locator('[data-entry-id]').waitFor();
  const libraryId = await library.locator('[data-entry-id]').getAttribute('data-entry-id');
  await library.locator('#teaching-library-close').click();
  await page.locator(field + 'done-feedback').click();
  await page.locator('#studio-evaluation-panel').waitFor({state:'hidden'});
  await page.locator('[data-evaluation-markers] button').waitFor();
  await page.reload();
  await page.locator(tile).click();
  await seek(page, player, 30);
  await page.locator('#unit-discussion [data-feedback]').click();
  await page.locator(field + 'editor-library').click();
  await library.locator('#teaching-library-rows .library-select-entry').click();
  await page.locator(field + 'done-feedback').click();
  await page.locator('#studio-evaluation-panel').waitFor({state:'hidden'});
  await page.locator('[data-evaluation-markers] button').nth(1).waitFor();
  return libraryId;
}

export async function publishCorrection({teacher}) {
  const {page} = teacher;
  await page.reload();
  await page.locator(tile).click();
  await page.locator('[data-evaluation-markers] button').filter({hasText:'00:30'}).click();
  await page.locator(field + 'done-feedback + button').click();
  await page.locator('#studio-evaluation-panel').getByText('Feedback published.', {exact:true}).waitFor();
}
