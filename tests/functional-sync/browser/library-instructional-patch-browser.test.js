import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

test('Library Studio editor persists patched blob lesson instructions across reload', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');
  await page.goto('/library?type=lesson');
  await page.locator('[data-manager-note]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-manager-note]').textContent.includes('Create or expand'));
  await page.waitForFunction(() => !document.querySelector('[data-refresh]').disabled);

  const createBtn = page.locator('[data-create-template]');
  await createBtn.click();
  const createDialog = page.locator('dialog.classes-node-editor[open]');
  await createDialog.locator('[data-name]').fill('Studio Patch Lesson');
  await createDialog.locator('[data-save]').click();
  await createDialog.waitFor({state: 'detached'});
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
  await authoring.locator('[data-add-instruction]:visible').click();
  const editorBox = authoring.locator('[data-authoring-editor]');
  await editorBox.waitFor({state: 'visible'});
  await editorBox.locator('[contenteditable="true"]').fill(text);
  await editorBox.locator('[data-submit]').click();
  await authoring.locator('[data-comments]').getByText(text).waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  await page.reload();
  await page.getByText('Studio Patch Lesson', {exact: true}).first().waitFor();
  await page.getByRole('button', {name: 'Edit in Studio', exact: true}).click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-comments]').getByText(text).waitFor({state: 'visible'});
});
