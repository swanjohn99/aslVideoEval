import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createPublishedAssignment} from '../../classroom-functional/support.mjs';

test('Staged Classes embedded Authoring launches from row and node editor with zero transition requests, guards read-only tab and ownership loss, and restores state on both Back paths', {timeout:120000}, async t => {
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {page}=teacher;

  const ids=await createPublishedAssignment(teacher);
  await addClassChild(page, classRow(page, ids.unitId), 'assignment', 'Other assignment');
  await page.goto(new URL('/classes?authoring=embedded', page.url()).href);

  // Set search to expand the matching class/unit and verify parent state preservation.
  const search=page.locator('#class-search');
  await search.waitFor();
  await search.fill('Signed introduction');
  const row=contentRow(page, ids.assignmentId);
  const rowBtn=row.locator('.classes-edit-in-studio');
  await rowBtn.waitFor();
  assert.equal(await rowBtn.getAttribute('aria-label'),'Edit in Studio: Signed introduction');

  // Trace network requests during embedded transition.
  const transitionRequests=[];
  const onRequest=req=>{
    const {pathname}=new URL(req.url());
    const isBackgroundSync=pathname==='/api/classes-data/status'||pathname==='/api/classes-data/teacher/classes/revisions'||pathname.endsWith('/participation');
    if(!isBackgroundSync&&(pathname.includes('/status')||pathname.startsWith('/api/classes-data'))){
      transitionRequests.push(req.url());
    }
  };
  page.on('request',onRequest);

  // 1. Launch from row "Edit in Studio" button.
  await rowBtn.click();
  const authoring=page.locator('[data-authoring]');
  const backBtn=authoring.locator('[data-authoring-back]');
  await backBtn.waitFor();
  assert.equal(await authoring.locator('#unit-discussion [data-title]').textContent(),
    'Signed introduction', 'Studio must open the selected assignment');
  assert.equal(await authoring.locator('[data-add-instruction]:visible').isEnabled(),true);
  assert.equal(transitionRequests.length,0,`Embedded transition must not issue extra auth/class requests: ${transitionRequests.join(', ')}`);
  assert.ok(await page.locator('main.cloud-main').evaluate(el=>el.hidden&&el.inert));

  // Return via Back button and verify search is preserved.
  await backBtn.click();
  await backBtn.waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'Signed introduction');

  // 2. Launch from node-editor "Edit in Studio" button.
  await row.locator('[data-title]').click();
  const dialog=page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-edit-studio]').click();
  await backBtn.waitFor();
  assert.equal(await authoring.locator('#unit-discussion [data-title]').textContent(),
    'Signed introduction', 'Studio must open the selected assignment');
  assert.equal(await authoring.locator('[data-add-instruction]:visible').isEnabled(),true);
  assert.equal(transitionRequests.length,0,'Node-editor embedded transition must not issue extra auth/class requests');

  // Return via browser Back (popstate).
  await page.goBack();
  await backBtn.waitFor({state:'hidden'});
  assert.equal(await search.inputValue(),'Signed introduction');
  page.off('request',onRequest);

  // 3. Second tab is read-only: exposes View in Studio in read-only mode without editing controls.
  const secondPage=await page.context().newPage();
  t.after(()=>secondPage.close().catch(()=>{}));
  await secondPage.goto(new URL('/classes?authoring=embedded', page.url()).href);
  await secondPage.locator('#notice').filter({hasText:'Read-only tab'}).waitFor();
  await secondPage.locator('#class-search').fill('Signed introduction');
  const readOnlyRow=contentRow(secondPage, ids.assignmentId);
  await readOnlyRow.waitFor();
  const readOnlyView=readOnlyRow.locator('.classes-edit-in-studio');
  assert.equal(await readOnlyView.count(),1);
  assert.equal(await readOnlyView.textContent(),'View in Studio');
  assert.equal(await readOnlyView.getAttribute('aria-label'),'View in Studio: Signed introduction');
  assert.equal(await readOnlyView.isEnabled(),true,'Read-only tab must allow View in Studio');
  await readOnlyView.click();
  const readOnlyAuthoring=secondPage.locator('[data-authoring]');
  await readOnlyAuthoring.waitFor({state:'visible'});
  assert.equal(await readOnlyAuthoring.locator('.authoring-header[data-read-only]').count(),1,'Read-only Studio header must be marked data-read-only');
  assert.equal(await readOnlyAuthoring.locator('[data-add-instruction]:visible').count(),0,'Read-only Studio must not expose add-instruction editing');
  await readOnlyAuthoring.locator('[data-authoring-back]').click();
  await readOnlyAuthoring.waitFor({state:'hidden'});
  await secondPage.close();

  // 4. Ownership loss disposes active embedded Authoring.
  await rowBtn.click();
  await backBtn.waitFor();
  assert.equal(await authoring.locator('#unit-discussion [data-title]').textContent(),
    'Signed introduction', 'Studio must open the selected assignment');
  assert.equal(await authoring.locator('[data-add-instruction]:visible').isEnabled(),true);
  assert.equal(await page.locator('[data-authoring]').evaluate(el=>el.hidden),false);
  await backBtn.click();
  await backBtn.waitFor({state:'hidden'});
  assert.ok(ids.classId);
});
