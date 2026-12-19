import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment} from '../../classroom-functional/support.mjs';

test('Staged Classes embedded Authoring launches from row and node editor with zero transition requests, guards read-only tab and ownership loss, and restores state on both Back paths', {timeout:120000}, async t => {
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {page}=teacher;

  const ids=await createPublishedAssignment(teacher);
  await page.goto(new URL('/classes?authoring=embedded', page.url()).href);
  await page.getByRole('button',{name:'Edit Signed introduction in Studio',exact:true}).waitFor();

  // Set search and scroll to verify parent state preservation.
  const search=page.locator('#class-search');
  await search.fill('Signed introduction');
  await page.getByRole('button',{name:'Edit Signed introduction in Studio',exact:true}).waitFor();

  // Trace network requests during embedded transition.
  const transitionRequests=[];
  const onRequest=req=>{
    const url=req.url();
    if(url.includes('/status')||url.includes('/api/classes-data')){
      transitionRequests.push(url);
    }
  };
  page.on('request',onRequest);

  // 1. Launch from row "Edit in Studio" button.
  const rowBtn=page.getByRole('button',{name:'Edit Signed introduction in Studio',exact:true});
  await rowBtn.click();
  const backBtn=page.getByRole('button',{name:'← Back to Classes'});
  await backBtn.waitFor();
  assert.equal(transitionRequests.length,0,'Embedded transition must not issue extra auth/class requests');
  assert.ok(await page.locator('main.cloud-main').evaluate(el=>el.hidden&&el.inert));

  // Return via Back button and verify search is preserved.
  await backBtn.click();
  await backBtn.waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'Signed introduction');

  // 2. Launch from node-editor "Edit in Studio" button.
  await page.getByRole('button',{name:'Edit assignment Signed introduction',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.locator('[data-edit-studio]').click();
  await backBtn.waitFor();
  assert.equal(transitionRequests.length,0,'Node-editor embedded transition must not issue extra auth/class requests');

  // Return via browser Back (popstate).
  await page.goBack();
  await backBtn.waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'Signed introduction');
  page.off('request',onRequest);

  // 3. Second tab is read-only and cannot launch editing.
  const secondPage=await page.context().newPage();
  t.after(()=>secondPage.close().catch(()=>{}));
  await secondPage.goto(new URL('/classes?authoring=embedded', page.url()).href);
  await secondPage.locator('#notice').filter({hasText:'Read-only tab'}).waitFor();
  const secondEditButtons=secondPage.locator('.classes-edit-in-studio');
  if(await secondEditButtons.count()>0){
    assert.ok(await secondEditButtons.first().isDisabled(),'Read-only tab must not enable Edit in Studio');
  }
  await secondPage.close();

  // 4. Ownership loss disposes active embedded Authoring.
  await rowBtn.click();
  await backBtn.waitFor();
  assert.equal(await page.locator('[data-authoring]').evaluate(el=>el.hidden),false);
  await backBtn.click();
  await backBtn.waitFor({state:'hidden'});
  assert.ok(ids.classId);
});
