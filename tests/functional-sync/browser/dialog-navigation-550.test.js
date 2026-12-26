import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom} from '../../helpers/studio-video.mjs';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {classRow} from '../../classroom-functional/support.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}

test('Student Access returns focus to the current class launcher after member refresh (#550)',async t=>{
  phase('1. Open Student Access after enrollment.','The new member appears and the class count refreshes.');
  const {teacher:{page},ids}=await classroom(t);
  const launch=classRow(page,ids.classId).locator('.classes-access-trigger');
  const dialog=page.locator('dialog[open]').filter({has:page.locator('[data-granted-list]')});
  for(const action of ['close','footer-close','Escape']){
    await launch.click();
    await dialog.locator('[data-granted-list] [data-action]').waitFor();
    phase('Dismiss via '+action+'.','Focus returns to the student count on the same class.');
    if(action==='Escape')await page.keyboard.press('Escape');
    else await dialog.locator('[data-'+action+']').click();
    await dialog.waitFor({state:'hidden'});
    await launch.and(page.locator(':focus')).waitFor({timeout:3000});
  }
});

test('Browser Back protects a pending submission deadline through failure and retry (#550)',{timeout:60000},async t=>{
  phase('1. Navigate from Lesson Library to Classes and change the account deadline.','Decline Back and Escape. The deadline stays at 09:27.');
  const {session}=await classroomBrowser(t);
  const {page}=await session('teacher');
  await page.goto('/library?type=lesson');
  await page.locator('[data-create-template]:enabled').waitFor();
  await page.goto('/classes');
  await page.locator('#add-class:enabled').waitFor();
  const open=async()=>{
    await page.locator('.account-menu:visible summary').click();
    await page.locator('.account-submission-defaults:visible').click();
  };
  await open();
  const dialog=page.locator('dialog.shared-submission-settings[open]');
  const deadline=dialog.locator('[name=deadline]');
  const save=dialog.locator('[type=submit]');
  await deadline.fill('09:27');
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  let writes=0;
  await page.route('**/api/auth/submission-defaults',async route=>{
    if(route.request().method()!=='PUT'||++writes>1)return route.continue();
    held.resolve();
    await release.promise;
    await route.fulfill({status:503,json:{error:'Retry settings'}});
  });
  const prompts=[];
  page.on('dialog',async prompt=>{prompts.push(prompt.type());await prompt.dismiss();});
  const stay=async()=>{
    const previous=prompts.length;
    await page.goBack({waitUntil:'commit',timeout:3000}).catch(error=>{
      if(error.name!=='TimeoutError'||prompts.length===previous)throw error;
    });
    assert.deepEqual(prompts.slice(previous),['beforeunload']);
    assert.equal(await dialog.isVisible(),true);
  };
  await stay();
  await page.keyboard.press('Escape');
  assert.deepEqual(prompts,['beforeunload','confirm']);
  assert.equal(await deadline.inputValue(),'09:27');
  try{
    phase('2. Save and use browser Back during the delayed request. Choose Stay.','A browser warning protects the open settings.');
    await save.click();
    await held.promise;
    await stay();
  }finally{release.resolve();}
  phase('3. Decline Escape discard after the error, retry, then use Back.','The draft survives. After success the Library opens without another warning.');
  await dialog.locator('[type=submit]:enabled').waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(prompts,['beforeunload','confirm','beforeunload','confirm']);
  assert.equal(await deadline.inputValue(),'09:27');
  await save.click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(writes,2);
  await page.goBack({timeout:5000});
  await page.waitForURL('**/library?type=lesson');
  assert.equal(prompts.length,4);
  await open();
  assert.equal(await deadline.inputValue(),'09:27');
});
