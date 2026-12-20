import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

test('Library embedded Authoring persists patched blob lesson instructions across reload', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');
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
  const pagesBefore = context.pages().length;
  await editInStudio.click();

  const authoring = page.locator('section[data-authoring]');
  await authoring.waitFor({state: 'visible'});
  assert.equal(context.pages().length, pagesBefore, 'Edit in Studio must open embedded Authoring without a popup');

  const text = 'Sign clearly for the lesson prompt.';
  await authoring.locator('[data-authoring-text]').click();
  const editorBox = authoring.locator('[data-authoring-editor]');
  await editorBox.waitFor({state: 'visible'});
  await editorBox.locator('[contenteditable="true"]').fill(text);
  await authoring.locator('[data-authoring-save]').click();
  await authoring.locator('[data-authoring-list]').getByText(text).waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  await page.reload();
  await page.getByText('Studio Patch Lesson', {exact: true}).first().waitFor();
  await page.getByText('Studio Patch Lesson', {exact: true}).first().click();
  await page.getByRole('button', {name: 'Edit in Studio', exact: true}).click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-list]').getByText(text).waitFor({state: 'visible'});
});
