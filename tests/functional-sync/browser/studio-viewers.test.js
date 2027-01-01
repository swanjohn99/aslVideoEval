import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {classRow,contentRow,createClassContent} from '../../classroom-functional/support.mjs';
import {seek,uploadInstruction} from '../../helpers/studio-video.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}
async function saveQuiz(page){
  await page.locator('.classes-edit-in-studio:visible').click();
  const root=page.locator('[data-authoring]');
  await root.waitFor({state:'visible'});
  await root.locator('.unit-video-tile').click();
  const toggle=root.getByTestId('quiz-mode-toggle');
  if(!await toggle.isChecked()){
    page.once('dialog',d=>d.accept());
    await toggle.click();
    await root.locator('[data-authoring-status]').filter({hasText:/Quiz mode enabled/}).waitFor();
  }
  await root.locator('[data-feedback]').click();
  const panel=root.locator('#studio-evaluation-panel');
  await panel.waitFor({state:'visible'});
  await panel.locator('#studio-evaluation-feedback-note').fill('First sign?');
  await panel.getByTestId('eval-quiz-choices').fill('Hello\nGoodbye');
  await panel.getByTestId('eval-quiz-correct').selectOption({index:0});
  await panel.getByTestId('publish-evaluation').click();
  await panel.locator('#studio-evaluation-close-feedback').click();
  await page.locator('[data-authoring-back]').click();
  await page.getByText('All changes saved',{exact:true}).waitFor({state:'attached'});
}
async function openReader(teacher,type,ids){
  const {page,context}=teacher;
  const reader=await context.newPage();
  reader.setDefaultTimeout(12000);
  if(type==='Classes'){
    await reader.goto('/classes');
    await reader.locator('#class-search').fill('Greeting');
    return {reader,launch:contentRow(reader,ids.itemId).locator('.classes-edit-in-studio')};
  }
  const row=type==='class'?classRow(page,ids.classId):type==='unit'?classRow(page,ids.unitId):contentRow(page,ids.itemId);
  if(!await row.getByTestId('add-to-library').isVisible())await row.locator('.browser-actions > summary').click();
  if(type==='class')page.once('dialog',d=>d.accept('Greeting class'));
  const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/teacher/library/'));
  await row.getByTestId('add-to-library').click();
  assert.ok((await saved).ok());
  const owner=await context.newPage();
  await owner.goto('/library?type='+type);
  await owner.locator('[data-create-template]:enabled').waitFor();
  await reader.goto(owner.url());
  await reader.locator('.teaching-library-toolbar[data-read-only]').waitFor();
  const entry=reader.locator('[data-library-entry-id]');
  await entry.waitFor();
  const toggle=entry.locator(':scope > .accordion-row > .accordion-toggle');
  if(await toggle.count())await toggle.click();
  for(const unit of await entry.locator('.teaching-unit > .accordion-row > .accordion-toggle').all())await unit.click();
  return {reader,launch:entry.locator('[data-studio-open]')};
}

for(const type of ['Classes','class','unit','assignment','lesson']){
  test('Read-only Studio plays saved media without authoring writes in '+type+' (#547)',{timeout:90000},async t=>{
    phase('1. Save a video in Classes and open a second '+type+' tab.','View in Studio alongside the editable workspace.');
    const {session}=await classroomBrowser(t);
    const teacher=await session('teacher');
    const kind=type==='lesson'?'lesson':'assignment';
    const ids=await createClassContent(teacher.page,{className:'Signing',unitName:'Practice',kind,itemName:'Greeting'});
    await uploadInstruction({teacher});
    if(kind==='assignment')await saveQuiz(teacher.page);
    const {reader,launch}=await openReader(teacher,type,ids);
    const url=reader.url(),tabs=teacher.context.pages().length,writes=[];
    reader.on('request',r=>{
      if(!['GET','HEAD','OPTIONS'].includes(r.method())&&/\/api\/(classes-data|uploads|media)\//.test(r.url()))writes.push(r.url());
    });
    phase('2. Select View in Studio and seek to 30 seconds.','A read-only header, advancing video and no enabled edit actions. Assignments show the saved answer key.');
    assert.equal(await launch.textContent(),'View in Studio');
    await launch.click();
    const root=reader.locator('[data-authoring]');
    await root.locator('.authoring-header[data-read-only]').waitFor();
    assert.equal(reader.url(),url);
    assert.equal(teacher.context.pages().length,tabs);
    await root.locator('.unit-video-tile').click();
    const video='[data-authoring] .unit-player video';
    assert.deepEqual(await seek(reader,video,30),[120,30]);
    await reader.locator(video).evaluate(el=>el.play());
    await reader.waitForFunction(s=>document.querySelector(s).currentTime>30.25,video);
    if(kind==='assignment'){
      await root.locator('[data-evaluation-markers] button').first().click();
      await root.locator('#studio-evaluation-panel').waitFor({state:'visible'});
      assert.equal(await root.locator('#studio-evaluation-published-feedback-note').inputValue(),'First sign?');
      await root.locator('#studio-evaluation-close-feedback').click();
    }
    for(const name of ['add-instruction','instruction-action','authoring-quiz-add','authoring-quiz-row-edit','authoring-quiz-row-delete','authoring-quiz-written']){
      const controls=root.locator('[data-'+name+']');
      assert.equal(await controls.evaluateAll(nodes=>nodes.filter(el=>el.getClientRects().length&&!el.disabled).length),0,name);
    }
    phase('3. Go Back.','The same entry remains accessible and the editor still owns its workspace.');
    await root.locator('[data-authoring-back]').click();
    await launch.waitFor();
    assert.equal(reader.url(),url);
    if(type==='Classes')assert.equal(await reader.locator('#class-search').inputValue(),'Greeting');
    assert.deepEqual(writes,[]);
    assert.ok(await teacher.page.locator('.classes-edit-in-studio:visible').isEnabled());
  });
}
