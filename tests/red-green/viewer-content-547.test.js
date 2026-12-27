import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,uploadInstruction} from '../helpers/studio-video.mjs';
import {contentRow} from '../classroom-functional/support.mjs';

test('View in Studio mounts the saved video in a read-only Classes tab',{timeout:90000},async t=>{
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step 1. Save a video and find the assignment in another Classes tab.\nLook for View in Studio in the second tab.');
  const room=await classroom(t);
  await uploadInstruction(room);
  const page=await room.teacher.context.newPage();
  await page.goto('/classes');
  await page.locator('#class-search').fill('Signed introduction');
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step 2. Choose View in Studio.\nLook for the saved video below the read-only header.');
  await contentRow(page,room.ids.assignmentId).locator('.classes-edit-in-studio').click();
  await page.locator('.authoring-header[data-read-only]').waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches('[data-authoring-back]'));
  assert.equal(await page.locator('[data-authoring] .unit-video-tile').count(),1,'RED-GREEN: View in Studio must render the saved instruction video');
});
