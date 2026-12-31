import test from 'node:test';
import {classroomBrowser} from './helpers/classroom-browser.mjs';
import {classRow, contentRow, createPublishedAssignment, syntheticVideo} from './classroom-functional/support.mjs';

test('current Classes editor opens embedded Authoring and persists teacher instructional content', {timeout:180000},async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const ids=await createPublishedAssignment(teacher);
  const page=teacher.page;
  const expandSignedIntro=async()=>{
    await classRow(page,ids.classId).locator('[data-class-focus-key]').click();
    await classRow(page,ids.unitId).locator('[data-class-focus-key]').click();
  };
  const openEmbedded=async()=>{
    await contentRow(page,ids.assignmentId).locator('.classes-edit-in-studio').click();
    await page.locator('[data-authoring]').waitFor({state:'visible'});
  };
  await openEmbedded();
  const authoring=page.locator('[data-authoring]');
  await authoring.locator('[data-add-instruction]:visible').click();
  const text='Practice the introduction before responding.';
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill(text);
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText(text).waitFor({state:'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.reload();
  await expandSignedIntro();
  await openEmbedded();
  await authoring.locator('[data-comments]').getByText(text).waitFor({state:'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideo(page));
  await page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  await authoring.locator('[data-comments] .unit-comment').filter({hasText:/Replace video/}).first().waitFor({timeout:120000});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.reload();
  await expandSignedIntro();
  await openEmbedded();
  await authoring.locator('[data-comments] .unit-comment').filter({hasText:/Replace video/}).first().waitFor({timeout:120000});
});
