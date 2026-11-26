import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

// Run locally against a development deployment with a seeded mixed-content unit.
// Keep authentication files outside git; teacher/student may use separate accounts.
const base=process.env.STUDIO_TEST_URL;
for(const [view,role] of [['teaching','TEACHER'],['participating','STUDENT']]){
  const storageState=process.env['STUDIO_'+role+'_STATE'];
  const classId=process.env['STUDIO_'+role+'_CLASS'];
  const unitId=process.env['STUDIO_'+role+'_UNIT'];
  const lessonId=process.env['STUDIO_'+role+'_LESSON'];
  const assignmentId=process.env['STUDIO_'+role+'_ASSIGNMENT'];
  const skip=!(base&&storageState&&classId&&unitId&&lessonId&&assignmentId);
  test(view+' Studio tabs: deep link, keyboard, context and sidebar visibility',{skip},async t=>{
    const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
    const context=await browser.newContext({storageState,viewport:{width:1360,height:900}});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const params=new URLSearchParams({view,class:classId,unit:unitId,unit_lesson:lessonId,tab:'assignments'});
    await page.goto(new URL('/studio?'+params,base).href);
    const lessons=page.getByRole('tab',{name:/Lessons/}),assignments=page.getByRole('tab',{name:/Assignments/});
    await page.waitForFunction(()=>document.querySelector('#studio-lessons-tab')?.getAttribute('aria-selected')==='true');
    const value=label=>page.locator('select[aria-label="'+label+'"]').inputValue();
    assert.equal(await value('Class'),classId);
    assert.equal(await value('Unit'),unitId);
    assert.equal(await value('Lesson'),lessonId);
    assert.equal(await page.locator('select[aria-label="Assignment"]').count(),0);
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
    await lessons.click();
    await page.waitForFunction(()=>document.querySelector('#studio-lessons-tab')?.getAttribute('aria-selected')==='true');
    assert.equal(await value('Lesson'),lessonId);
    await page.locator('#sidebar-toggle').click();
    assert.equal(await page.locator('#video-list-panel').isVisible(),false);
    await page.locator('#sidebar-toggle').click();
    assert.equal(await lessons.getAttribute('aria-selected'),'true');
    await page.setViewportSize({width:600,height:850});
    assert.equal(await lessons.isVisible(),true);
    assert.equal(await assignments.isVisible(),true);
    await page.goto(new URL('/studio?'+new URLSearchParams({view,class:classId,unit:unitId,assignment:assignmentId,tab:'lessons'}),base).href);
    await page.waitForFunction(()=>document.querySelector('#studio-assignments-tab')?.getAttribute('aria-selected')==='true');
    assert.equal(await value('Assignment'),assignmentId);
    assert.deepEqual(errors,[]);
  });
}
