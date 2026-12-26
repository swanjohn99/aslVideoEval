import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {addClassChild, classRow, contentRow, createClassContent} from '../../classroom-functional/support.mjs';

const api='/api/classes-data/teacher/library/';
const entry=(page,id)=>page.locator(`[data-library-entry-id="${id}"]`);
function phase(step,expected){
  if(process.env.ASL_BROWSER_VERBOSE!=='1')return;
  console.log('Step '+step);
  console.log('Look for '+expected);
}

async function openLibrary(context,type,reader=false){
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto('/library?type='+type);
  await page.locator('[data-refresh]:enabled').waitFor({state:'attached'});
  assert.equal(await page.locator('[data-create-template]').isDisabled(),reader);
  return page;
}

async function chooseCopy(row){
  if(!await row.getByTestId('add-to-library').isVisible())await row.locator('.browser-actions > summary').click();
  await row.getByTestId('add-to-library').click();
  if(await row.getByTestId('add-to-library').isVisible())await row.locator('.browser-actions > summary').click();
}

async function savedCopy(page,click){
  const response=page.waitForResponse(res=>res.request().method()==='PUT'&&new URL(res.url()).pathname.startsWith(api));
  const [result]=await Promise.all([response,click()]);
  assert.equal(result.ok(),true,await result.text());
  const receipt=await result.json();
  assert.equal(receipt.revision,1);
  return receipt.entry_id;
}

async function readLibrary(page,type){
  return page.evaluate(async({api,type})=>{
    const {decodeLibraryEntry}=await import('/classes-data/workspace-compression-worker.js');
    const manifest=await fetch(api+'revisions?type='+type);
    if(!manifest.ok)throw Error('Library manifest unavailable');
    const {entries}=await manifest.json();
    return Promise.all(entries.map(async row=>{
      const response=await fetch(api+row.entry_id);
      if(!response.ok)throw Error('Library entry unavailable');
      const doc=await decodeLibraryEntry(new Uint8Array(await response.arrayBuffer()));
      return {id:doc.id,title:doc.title,revision:row.revision,items:doc.items,units:doc.units};
    }));
  },{api,type});
}

test('Classes and embedded Studio copy independently across all four instructional Libraries', {timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const {context,page}=await session('teacher');
  phase('1. Create a class with an assignment and a lesson. Cancel Save to Class Library, then give the copy a new name.',
    'the original class still open and a single saved template after accepting the name.');
  const {classId,unitId,itemId}=await createClassContent(page,{
    className:'Signing',unitName:'Introductions',kind:'assignment',itemName:'Greeting'
  });
  const unit=classRow(page,unitId);
  await addClassChild(page,unit,'lesson','Practice');
  const lessonId=await page.locator(`[id="unit-panel-${unitId}"] [data-content-id]:not([data-content-id="${itemId}"])`).getAttribute('data-content-id');
  const originalUrl=page.url();
  const sourceWrites=[];
  context.on('request',req=>{
    if(['POST','PUT','DELETE'].includes(req.method())&&new URL(req.url()).pathname.endsWith('/classes/'+classId))sourceWrites.push(req.url());
  });
  const course=classRow(page,classId);
  page.once('dialog',dialog=>dialog.dismiss());
  await chooseCopy(course);
  assert.deepEqual(await readLibrary(page,'class'),[]);
  page.once('dialog',dialog=>dialog.accept('Reusable class'));
  const templateId=await savedCopy(page,()=>chooseCopy(course));
  const templates=await readLibrary(page,'class');
  assert.deepEqual(templates.map(row=>row.title),['Reusable class']);
  assert.notEqual(templateId,classId);
  assert.notEqual(templates[0].units[0].id,unitId);
  assert.equal(context.pages().length,1);

  phase('2. Keep Unit Library open for editing and open a second read-only tab. Add the unit from Classes.',
    'Introductions in both tabs. Only the first tab can create entries.');
  const units=await openLibrary(context,'unit');
  const reader=await openLibrary(context,'unit',true);
  const unitCopyId=await savedCopy(page,()=>chooseCopy(unit));
  for(const tab of [units,reader])await entry(tab,unitCopyId).waitFor();
  const [unitCopy]=await readLibrary(page,'unit');
  assert.equal(unitCopy.title,'Introductions');
  assert.notEqual(unitCopy.id,unitId);
  const assignment=unitCopy.items.find(item=>item.type==='assignment');
  assert.notEqual(assignment.id,itemId);
  await classRow(units,unitCopyId).locator('[data-class-focus-key]').click();
  await contentRow(units,assignment.id).locator('[data-studio-open]').click();
  const studio=units.locator('[data-authoring]');
  await studio.getByTestId('add-to-library').waitFor();
  const studioUrl=units.url();

  phase('3. Save another assignment while adding Greeting from Classes and from the unit’s Studio editor.',
    'two separate Greeting entries next to the other assignment. Studio and Classes stay open.');
  const dest=await openLibrary(context,'assignment');
  await dest.locator('[data-create-template]').click();
  const dialog=dest.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Other assignment');
  // Hold only the unrelated save until both real source actions have started.
  const release=Promise.withResolvers();
  const saving=Promise.withResolvers();
  await dest.route('**/teacher/library/*',async route=>{
    if(route.request().method()==='PUT'){
      saving.resolve();
      await release.promise;
    }
    await route.continue();
  });
  const pages=context.pages().length;
  async function copyDuringSave(){
    await saving.promise;
    try{
      // Both source tabs must queue behind the same editor save before it can finish.
      await dest.waitForFunction(async()=>{
        const {held,pending}=await navigator.locks.query();
        const lock=held.find(item=>item.name.includes('library-assignment')&&item.name.endsWith(':library-workspace'));
        return lock&&new Set(pending.filter(item=>item.name===lock.name).map(item=>item.clientId)).size>=2;
      },null,{polling:50});
    }finally{release.resolve();}
  }
  async function launchWhenSaving(source,click){
    await saving.promise;
    return savedCopy(source,click);
  }
  const [otherId,classesId,studioId]=await Promise.all([
    savedCopy(dest,()=>dialog.locator('[data-save]').click()),
    launchWhenSaving(page,()=>chooseCopy(contentRow(page,itemId))),
    launchWhenSaving(units,()=>studio.getByTestId('add-to-library').click()),
    copyDuringSave()
  ]);
  const ids=[classesId,studioId];
  assert.equal(new Set([...ids,otherId,itemId,assignment.id]).size,5);
  for(const id of [...ids,otherId])await entry(dest,id).waitFor();
  assert.equal(page.url(),originalUrl);
  assert.equal(units.url(),studioUrl);
  assert.equal(context.pages().length,pages);
  assert.equal(await studio.isVisible(),true);
  await studio.locator('[data-authoring-back]').click();
  await contentRow(units,assignment.id).waitFor();
  assert.equal((await readLibrary(page,'unit'))[0].revision,1);

  phase('4. Open Practice in Studio from Classes and try to copy while typing an instruction.',
    'a reminder to finish the edit. The unsaved text should remain visible and Lesson Library should stay empty.');
  await contentRow(page,lessonId).locator('.classes-edit-in-studio').click();
  const authoring=page.locator('[data-authoring]');
  await authoring.locator('[data-add-instruction]:visible').click();
  const composer=authoring.locator('[data-authoring-editor]');
  const body=composer.locator('[contenteditable="true"]');
  await body.fill('Still drafting');
  await authoring.getByTestId('add-to-library').click();
  assert.match(await authoring.locator('[data-authoring-status]').textContent(),/Finish the current instruction edit/);
  assert.equal(await body.innerText(),'Still drafting');
  assert.deepEqual(await readLibrary(page,'lesson'),[]);

  phase('5. Clear the draft, close the editor, add Practice to Lesson Library and return.',
    'the same lesson and expanded unit when you return to Classes.');
  await body.fill('');
  await composer.locator('[data-authoring-cancel]').click();
  await composer.waitFor({state:'hidden'});
  const lessonCopyId=await savedCopy(page,()=>authoring.getByTestId('add-to-library').click());
  assert.notEqual(lessonId,lessonCopyId);
  assert.equal(page.url(),originalUrl);
  assert.equal(await authoring.isVisible(),true);
  await authoring.locator('[data-authoring-back]').click();
  await contentRow(page,lessonId).waitFor();
  assert.deepEqual(sourceWrites,[]);
  assert.equal(context.pages().length,pages);

  phase('6. Reload the Libraries and compare the saved entries.',
    'one class, one unit, one lesson, both Greeting assignments and the independent save.');
  const classes=await openLibrary(context,'class');
  const lessons=await openLibrary(context,'lesson');
  for(const [tab,type,expected] of [
    [classes,'class',[[templateId,'Reusable class']]],
    [units,'unit',[[unitCopyId,'Introductions']]],
    [lessons,'lesson',[[lessonCopyId,'Practice']]],
    [dest,'assignment',[[otherId,'Other assignment'],...ids.map(id=>[id,'Greeting'])]]
  ]){
    await tab.reload();
    for(const [id] of expected)await entry(tab,id).waitFor();
    const entries=await readLibrary(tab,type);
    assert.deepEqual(entries.map(row=>[row.id,row.title]).sort(),expected.sort());
    assert.ok(entries.every(row=>row.revision===1));
  }
});
