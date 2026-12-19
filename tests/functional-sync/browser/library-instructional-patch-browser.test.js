import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

test('Library Studio editor persists patched blob lesson instructions across reload', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const {page} = await session('teacher');
  await page.goto('/library?type=lesson');
  await page.locator('[data-manager-note]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-manager-note]').textContent.includes('Create or expand'));
  await page.waitForFunction(() => !document.querySelector('[data-refresh]').disabled);

  const createBtn = page.getByRole('button', {name: '+ Create lesson', exact: true});
  const dialog = page.waitForEvent('dialog');
  const createClick = createBtn.click();
  await (await dialog).accept('Studio Patch Lesson');
  await createClick;
  await page.getByText('Studio Patch Lesson', {exact: true}).first().waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-refresh]').disabled);

  const editInStudio = page.getByRole('button', {name: 'Edit in Studio', exact: true});
  await editInStudio.waitFor({state: 'visible'});
  const popup = page.waitForEvent('popup');
  await editInStudio.click();
  const studio = await popup;
  await studio.waitForURL(/\/studio\?/);
  const params = new URL(studio.url()).searchParams;
  assert.equal(params.get('library_workspace'), 'lesson');
  assert.ok(params.get('library_entry'));

  const instructions = studio.locator('#unit-discussion');
  async function expandInstructions() {
    const summary = instructions.locator('.unit-instruction-summary');
    await summary.waitFor({state: 'visible'});
    const isOpen = await summary.evaluate(el => Boolean(el.closest('details')?.open));
    if (!isOpen) await summary.click();
    await instructions.locator('.unit-add-instruction:not([data-fixed-add-instruction])').waitFor({state: 'visible'});
  }

  await expandInstructions();
  await instructions.locator('.unit-add-instruction:not([data-fixed-add-instruction])').click();
  const text = 'Sign clearly for the lesson prompt.';
  const savedInstruction = instructions.locator('.unit-comment.is-instruction').getByText(text, {exact: true});
  await instructions.locator('[contenteditable="true"]').fill(text);
  await instructions.locator('[data-submit]').click();
  await savedInstruction.waitFor({state: 'visible'});

  await studio.reload();
  await expandInstructions();
  await savedInstruction.waitFor({state: 'visible'});
});
