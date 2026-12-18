import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from './helpers/classroom-browser.mjs';
import {createPublishedAssignment} from './classroom-functional/support.mjs';

async function mixedUnit(t, view) {
  const {app, session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page} = teacher;
  const ids = await createPublishedAssignment(teacher);
  await page.getByText('+Lesson ⌄', {exact:true}).click();
  await page.getByRole('button', {name:'Create new lesson', exact:true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[data-name]').fill('Greetings');
  await dialog.getByRole('button', {name:'Create lesson', exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByText('All changes saved', {exact:true}).waitFor();
  await page.getByLabel('Publication options for Greetings, currently draft').click();
  await page.getByRole('button', {name:'Publish', exact:true}).click();
  await page.getByLabel('Publication options for Greetings, currently published').waitFor();
  await page.getByText('All changes saved', {exact:true}).waitFor();
  const lessonId = await page.evaluate(async ({classId, assignmentId}) => {
    const {decodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const response = await fetch('/api/classes-data/teacher/classes/' + classId);
    const course = await decodeClass(new Uint8Array(await response.arrayBuffer()));
    return course.units[0].items.find(item => item.id !== assignmentId).id;
  }, ids);
  let target = page;
  if (view === 'participating') {
    target = (await session('student')).page;
    const invite = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
    await target.goto(invite.path);
    await target.locator('#coupon').fill('123');
    await target.locator('#join').click();
    await target.getByText('You joined Functional ASL.', {exact:true}).waitFor();
  }
  await target.setViewportSize({width:1360,height:900});
  return {...ids, lessonId, page:target, base:app.url};
}

for(const view of ['teaching','participating']){
  test(view+' Studio tabs: deep link, keyboard, context and sidebar visibility',{timeout:180000},async t=>{
    const {page,base,classId,unitId,lessonId,assignmentId}=await mixedUnit(t,view);
    const errors=[];page.on('pageerror',error=>errors.push(error.stack));
    const obsoleteStudentRequests=[];
    if(view==='participating')page.on('request',request=>{
      const path=new URL(request.url()).pathname;
      if(/^\/api\/student\/assignments\/[^/]+\/(final|review|attempts|submit)$/.test(path)||path==='/api/student/re-record-check')
        obsoleteStudentRequests.push(path);
    });
    const params=new URLSearchParams({view,class:classId,unit:unitId,unit_lesson:lessonId,tab:'assignments'});
    await page.goto(new URL('/studio?'+params,base).href);
    const lessons=page.getByRole('tab',{name:/^Lesson\b/}),assignments=page.getByRole('tab',{name:/^Assignment\b/});
    await page.waitForFunction(()=>document.querySelector('#studio-lessons-tab')?.getAttribute('aria-selected')==='true');
    const value=label=>page.locator('select[aria-label="'+label+'"]').inputValue();
    assert.equal(await value('Class'),classId);
    assert.equal(await value('Unit'),unitId);
    assert.equal(await value('Lesson'),lessonId);
    assert.equal(await page.locator('select[aria-label="Assignment"]').count(),0);
    assert.equal(await page.locator('#video-list').evaluate(node=>node.parentElement.id), 'video-list-panel');
    assert.equal(await assignments.getAttribute('aria-controls'),'video-list');
    assert.equal(await page.locator('#video-list').getAttribute('role'),'tabpanel');
    const compact=await page.locator('.workspace.teacher-content-compact').count()>0;
    if(view==='participating')assert.equal(compact,true,'student class-blob Studio uses compact navigation');
    if(compact){
      const header=page.locator('#teacher-expanded-content button');
      await header.waitFor({state:'visible'});
      assert.equal(await header.getAttribute('aria-expanded'),'true');
      await page.locator('#unit-comments-panel').waitFor({state:'visible'});
      // Collapse is a layout operation: retain the actual mounted video and discussion.
      const video=await page.locator('#unit-discussion .unit-player video').elementHandle();
      const discussion=await page.locator('#unit-comments-panel').elementHandle();
      const divider=page.locator('#studio-panel-divider');
      const left=page.locator('button[data-studio-panel-side="left"]:visible');
      const right=page.locator('button[data-studio-panel-side="right"]:visible');
      await right.click();
      await divider.dblclick();
      const initial=await page.locator('#unit-comments-panel').boundingBox();
      const grip=await divider.boundingBox();
      await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
      await page.mouse.down();await page.mouse.move(grip.x-65,grip.y+grip.height/2,{steps:5});await page.mouse.up();
      const resized=await page.locator('#unit-comments-panel').boundingBox();
      assert.ok(resized.width>initial.width+30);
      await left.click();
      const moved=await page.locator('#unit-comments-panel').boundingBox();
      const main=await page.locator('#unit-discussion .unit-watch').boundingBox();
      assert.ok(moved.x+moved.width<=main.x+2);
      assert.ok(Math.abs(moved.width-resized.width)<2);
      assert.equal(await left.getAttribute('aria-pressed'),'true');
      assert.equal(await video.evaluate(node=>node===document.querySelector('#unit-discussion .unit-player video')),true);
      assert.equal(await discussion.evaluate(node=>node===document.getElementById('unit-comments-panel')),true);
      await right.click();await divider.dblclick();
      await header.click();
      assert.equal(await page.locator('#unit-comments-panel').isVisible(),false);
      const item=page.locator('#lesson-list .teacher-content-button[data-entry-id="lesson:'+lessonId+'"]');
      await item.waitFor({state:'visible'});
      assert.equal(await item.getAttribute('aria-expanded'),'false');
      assert.equal(await item.locator('.teacher-content-class').count(),1);
      assert.equal(await item.locator('.teacher-content-title').count(),1);
      assert.equal(await item.locator('.video-list-context').count(),0);
      const bounds=await page.locator('#video-list-panel').boundingBox();
      const stage=await page.locator('#unit-discussion .unit-watch').boundingBox();
      assert.ok(bounds.x>=stage.x+stage.width-2,'navigation is to the right of the player');
      await item.click();
      assert.equal(await header.getAttribute('aria-expanded'),'true');
      assert.equal(await lessons.isVisible(),true);
      assert.equal(await page.locator('#lesson-list').isVisible(),false);
      assert.equal(await page.locator('#unit-comments-panel').isVisible(),true);
      assert.equal(await video.evaluate(node=>node===document.querySelector('#unit-discussion .unit-player video')),true);
      assert.equal(await discussion.evaluate(node=>node===document.getElementById('unit-comments-panel')),true);
      await header.click();
    }
    await lessons.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await assignments.evaluate(node=>node===document.activeElement),true);
    assert.equal(await lessons.getAttribute('aria-selected'),'true','focus alone must not navigate');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#studio-assignments-tab')?.getAttribute('aria-selected')==='true');
    assert.equal(await value('Class'),classId);
    assert.equal(await value('Unit'),unitId);
    assert.equal(await page.locator('select[aria-label="Lesson"]').count(),0);
    assert.ok(await value('Assignment'));
    if(!compact) assert.equal(await page.locator('#video-list').isVisible(),true);
    assert.equal(await page.locator('#studio-lessons-panel').isVisible(),false);
    await lessons.click();
    await page.waitForFunction(()=>document.querySelector('#studio-lessons-tab')?.getAttribute('aria-selected')==='true');
    assert.equal(await value('Lesson'),lessonId);
    if(!compact&&view==='participating'){
      await page.locator('#sidebar-toggle').click();
      assert.equal(await page.locator('#video-list-panel').isVisible(),false);
      await page.locator('#sidebar-toggle').click();
    }else assert.equal(await page.locator('#sidebar-toggle').isVisible(),false);
    assert.equal(await lessons.getAttribute('aria-selected'),'true');
    await page.setViewportSize({width:600,height:850});
    assert.equal(await lessons.isVisible(),true);
    assert.equal(await assignments.isVisible(),true);
    await page.goto(new URL('/studio?'+new URLSearchParams({view,class:classId,unit:unitId,assignment:assignmentId,tab:'lessons'}),base).href);
    await page.waitForFunction(()=>document.querySelector('#studio-assignments-tab')?.getAttribute('aria-selected')==='true');
    assert.equal(await value('Assignment'),assignmentId);
    if(compact){
      const header=page.locator('#teacher-expanded-content button');
      await header.waitFor({state:'visible'});
      assert.equal(await header.getAttribute('data-entry-id'),'assignment:'+assignmentId);
      await header.click();
      const item=page.locator('#video-list .teacher-content-button[data-entry-id="assignment:'+assignmentId+'"]');
      await item.waitFor({state:'visible'});
      assert.equal(await item.locator('.teacher-content-title').count(),1);
      await item.click();
      assert.equal(await header.getAttribute('aria-expanded'),'true');
      assert.equal(await page.locator('#video-list').isVisible(),false);
      // Ordinary assignments use discussion; timed and quiz assignments retain the main stage.
      assert.ok(await page.locator('#unit-comments-panel').isVisible() || await page.locator('#review-stage').isVisible());
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(obsoleteStudentRequests,[],'BLOB Student Studio must not use retired submission routes');
    assert.notEqual(await page.locator('#save-state').textContent(),'Connection failed');
  });
}
