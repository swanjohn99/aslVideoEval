import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';

test('Library picker dismisses during refresh and ignores late results', {timeout:60000}, async t=>{
  const {session}=await classroomBrowser(t);
  const {page}=await session('teacher');
  await page.goto('/classes');
  const launch=page.locator('#add-class-from-library');
  await launch.waitFor();
  const dialog=page.locator('dialog.unit-library-dialog[open]');
  const release=Promise.withResolvers();
  const held=Promise.withResolvers();
  await page.route('**/api/classes-data/teacher/library/revisions**',async route=>{
    held.resolve();
    await release.promise;
    await route.continue();
  });
  try{
    if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step 1. Open Add class from Library and choose Close during loading.\nLook for an immediate return to the launcher.');
    await launch.click();
    await held.promise;
    const close=dialog.locator('[data-close]');
    assert.equal(await close.isEnabled(),true,'RED-GREEN: Close must remain available during picker refresh');
    await close.click();
    await dialog.waitFor({state:'hidden'});
    assert.ok(await launch.evaluate(el=>el===document.activeElement));
    if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step 2. Reopen and press Escape, then open again and search before the response arrives.\nLook for one picker with the new search still intact after loading.');
    await launch.click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await launch.click();
    await dialog.locator('[data-search]').fill('new search');
    release.resolve();
    await dialog.locator('[data-refresh]:enabled').waitFor({state:'attached'});
    assert.equal(await dialog.count(),1);
    assert.equal(await dialog.locator('[data-search]').inputValue(),'new search');
  }finally{release.resolve();}
});
