import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';

const message='RED-GREEN: duplicate Library tab browses accepted entries without edit controls';
test('duplicate Library tab browses accepted entries without edit controls',{timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const {context,page:owner}=await session('teacher');
  await owner.goto('/library?type=lesson');
  const create=owner.locator('[data-create-template]');
  await create.waitFor();
  await create.click();
  const dialog=owner.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Accepted reader proof');
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state:'detached'});
  await owner.waitForFunction(async()=>{
    const response=await fetch('/api/classes-data/teacher/library/revisions?type=lesson');
    return response.ok&&(await response.json()).entries.length===1;
  });
  const reader=await context.newPage();
  await reader.goto('/library?type=lesson');
  await reader.waitForFunction(()=>document.querySelector('[data-manager-note]')?.textContent.includes('Read-only tab')||
    document.querySelector('.clipresponse-single-tab-notice')?.textContent.includes('already open in another tab'));
  assert.equal(await reader.locator('[data-manager-note]').count(),1,message);
  await reader.getByText('Accepted reader proof',{exact:true}).first().waitFor();
  assert.equal(await reader.locator('[data-create-template]:enabled').count(),0,message);
  assert.equal(await reader.getByRole('button',{name:'Edit in Studio',exact:true}).count(),0,message);
  assert.equal(await reader.getByRole('button',{name:'View in Studio',exact:true}).isEnabled(),true,message);
  assert.equal(await reader.locator('article button:not([data-studio-open]):not(.accordion-toggle):not([disabled]):not([hidden])').count(),0,message);
  await reader.locator('[data-search]').fill('no match');
  assert.equal(await reader.getByText('Accepted reader proof',{exact:true}).count(),0,message);
  await reader.locator('[data-search]').fill('Accepted reader proof');
  await reader.getByText('Accepted reader proof',{exact:true}).first().waitFor();
  assert.equal(await create.isEnabled(),true,message);
});
