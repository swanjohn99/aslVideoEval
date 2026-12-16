import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from './helpers/classroom-browser.mjs';

async function waitEnabled(page,selector){
  await page.waitForFunction(s=>{const control=document.querySelector(s);return control&&!control.disabled;},selector);
}

test('Classes and all four instructional Libraries allow one editor and saved-only duplicate tabs', {timeout:240000}, async t=>{
  const {session}=await classroomBrowser(t);
  const {context,page:classes}=await session('teacher');
  await classes.goto('/classes?view=teaching');
  await waitEnabled(classes,'#add-class');
  await classes.getByRole('button',{name:'Create class',exact:true}).click();
  await classes.getByRole('dialog').locator('[data-name]').fill('Workspace ownership ASL');
  await classes.getByRole('dialog').getByRole('button',{name:'Create class',exact:true}).click();
  await classes.getByText('All changes saved',{exact:true}).waitFor();
  const classReader=await context.newPage();
  await classReader.goto('/classes?view=teaching');
  await classReader.locator('#notice').filter({hasText:'Read-only tab'}).waitFor();
  await classReader.getByRole('button',{name:'All',exact:true}).click();
  await classReader.getByRole('button',{name:'Edit class Workspace ownership ASL',exact:true}).waitFor();
  assert.equal(await classReader.locator('#add-class').isDisabled(),true);
  assert.equal(await classReader.locator('#add-class-from-library').isDisabled(),true);
  assert.equal(await classReader.locator('#save').isVisible(),false);
  assert.equal(await classes.locator('#add-class').isEnabled(),true);

  // Keep all four owners alive at once, alongside Classes, to prove scope isolation.
  const owners=new Map();
  for(const type of ['class','unit','lesson','assignment']){
    const owner=await context.newPage();
    const path='/library?type='+type;
    const title='Ownership '+type+' template';
    await owner.goto(path);
    await waitEnabled(owner,'[data-create-template]');
    owner.once('dialog',dialog=>dialog.accept(title));
    await owner.locator('[data-create-template]').click();
    await owner.locator('[data-title]').filter({hasText:title}).waitFor();
    // Verify the entry is saved remotely, not merely an optimistic local draft.
    await owner.waitForFunction(async type=>{
      const response=await fetch('/api/classes-data/teacher/library/revisions?type='+type);
      return response.ok&&(await response.json()).entries.length>0;
    },type);
    owners.set(type,{owner,path,title});
  }

  for(const [type,{owner,path,title}] of owners){
    const reader=await context.newPage();
    const writes=[];
    reader.on('request',request=>{
      if(new URL(request.url()).pathname.startsWith('/api/classes-data/teacher/library/')&&
        ['PUT','POST','DELETE','PATCH'].includes(request.method()))writes.push(request.method());
    });
    await reader.goto(path);
    await reader.locator('[data-manager-note]').filter({hasText:'Read-only tab'}).waitFor();
    await reader.locator('[data-status]').filter({hasText:'saved entries'}).waitFor();
    const card=reader.locator('article').filter({has:reader.locator('[data-title]').filter({hasText:title})});
    await card.locator('summary').click();
    assert.equal(await card.locator('details').evaluate(node=>node.open),true);
    assert.equal(await reader.locator('[data-create-template]').count(),0);
    assert.equal(await card.locator('button:visible:enabled,select:visible:enabled').count(),0);
    assert.equal(await reader.locator('[data-refresh]').isEnabled(),true);
    await reader.locator('[data-search]').fill('no matching template');
    await reader.getByText('No matching templates.',{exact:true}).waitFor();
    await reader.locator('[data-search]').fill('');
    await reader.locator('[data-title]').filter({hasText:title}).waitFor();
    await reader.locator('[data-refresh]').click();
    await reader.locator('[data-status]').filter({hasText:'saved entries'}).waitFor();
    assert.deepEqual(writes,[]);
    assert.equal(await owner.locator('[data-create-template]').isEnabled(),true);
    assert.equal(await classes.locator('#add-class').isEnabled(),true);

    await owner.close();
    await reader.waitForFunction(type=>navigator.locks.query().then(result=>
      !result.held.some(lock=>lock.name.startsWith('clipresponse:library-workspace:'+type+':'))),type);
    await reader.reload();
    await waitEnabled(reader,'[data-create-template]');
    assert.equal(await reader.locator('[data-manager-note]').filter({hasText:'Read-only tab'}).count(),0);
    await reader.locator('[data-title]').filter({hasText:title}).waitFor();
    await reader.close();
  }
  await classes.close();
  await classReader.waitForFunction(()=>navigator.locks.query().then(result=>
    !result.held.some(lock=>lock.name.startsWith('clipresponse:classes2:'))));
  await classReader.reload();
  await waitEnabled(classReader,'#add-class');
  assert.equal(await classReader.locator('#notice').filter({hasText:'Read-only tab'}).count(),0);
});
