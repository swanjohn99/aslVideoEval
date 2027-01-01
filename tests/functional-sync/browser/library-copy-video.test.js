import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser,jsonResponse} from '../../helpers/classroom-browser.mjs';
import {contentRow,createClassContent} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {items,uploadInstruction} from '../../helpers/studio-video.mjs';
import {decodeLibraryEntry} from '../../../web/classes-data/workspace-compression-worker.js';

function phase(step,expected){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+expected);
}

test('Studio blocks a Library copy during video replacement and copies the confirmed asset afterwards',{timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {page,context}=teacher;
  phase('1. Add a video instruction to a new lesson, then reopen it in Studio.',
    'One video instruction with a Replace video action.');
  const ids=await createClassContent(page,{className:'ASL',unitName:'Greetings',kind:'lesson',itemName:'Welcome'});
  await uploadInstruction({teacher});
  const asset=async()=>(await items({teacher,ids}))[0].comments[0].content.videos[0].assetId;
  const original=await asset();
  assert.ok(original);
  await contentRow(page,ids.itemId).locator('.classes-edit-in-studio').click();
  const root=page.locator('[data-authoring]');
  const copy=root.getByTestId('add-to-library');
  const status=root.locator('[data-authoring-status]');
  const endpoint='/api/classes-data/teacher/library/';
  const manifest=async()=>(await jsonResponse(context,endpoint+'revisions?type=lesson')).entries;
  const release=Promise.withResolvers();
  await context.route('**/api/media/preflight',async route=>{
    await release.promise;
    await route.continue();
  });
  phase('2. Replace the video and select Add to Library while the upload is paused.',
    'A message asks you to wait. No copy of the original video is created.');
  const chooser=page.waitForEvent('filechooser');
  await root.locator('[data-instruction-action="replace-video"]').click();
  page.once('dialog',prompt=>prompt.accept());
  await (await chooser).setFiles(await videoPayload('alternate'));
  try{
    await status.filter({hasText:'Synchronizing'}).waitFor();
    await copy.click();
    assert.match(await status.textContent(),/Finish the current instruction edit|Wait for the video/);
    assert.deepEqual(await manifest(),[]);
    assert.equal(await asset(),original);
  }finally{release.resolve();}
  phase('3. After Video saved appears, select Add to Library again.',
    'The lesson saves once. It uses the new video and Studio stays open.');
  for (let i = 0; i < 120; i++) {
    const cur = await asset();
    if (cur && cur !== original && !String(cur).startsWith('local:')) break;
    await page.waitForTimeout(250);
  }
  await copy.click();
  await status.filter({hasText: /Copy saved to .*Library\./}).waitFor();
  const entries=await manifest();
  assert.equal(entries.length,1);
  const response=await context.request.get(endpoint+entries[0].entry_id);
  assert.equal(response.status(),200);
  const lesson=await decodeLibraryEntry(await response.body());
  const updated=await asset();
  assert.ok(updated&&updated!==original);
  assert.deepEqual(lesson.comments.map(row=>row.content?.videos?.[0]?.assetId),[updated]);
  assert.equal(await root.isVisible(),true);
});
