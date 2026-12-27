import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment} from '../classroom-functional/support.mjs';

test('Classes launchers reject an item removed before launch and open embedded Authoring without cross-tab transfer', {timeout:120000}, async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {page}=teacher;
  await page.addInitScript(()=>{window.sourceLaunches=[];});
  await page.route('**/classes-data/classes-adapter.js',route=>route.fulfill({
    contentType:'text/javascript',body:`
      import {createClassesAdapter as createReal} from './classes-adapter.js?source-test-real';
      export * from './classes-adapter.js?source-test-real';
      export function createClassesAdapter(options){
        let latest;
        const adapter=createReal({...options,onChange(state){latest=state;options.onChange(state);}});
        window.removeSourceItems=classId=>{
          const next=structuredClone(latest);
          const course=next.dashboard.classes_teaching.find(c=>c.id===classId);
          for(const unit of course.units){
            unit.items=[];unit.content_items=[];unit.assignments=[];unit.lessons=[];
          }
          options.onChange(next);
        };
        return adapter;
      }`
  }));
  await page.route('**/studio-tab.js',route=>route.fulfill({
    contentType:'text/javascript',body:`
      export * from './studio-tab.js?source-test-real';
      export async function openStudioTab(url,options){
        window.sourceLaunches.push({url,accountId:options.accountId});
      }`
  }));
  const ids=await createPublishedAssignment(teacher);
  const authoring=page.locator('[data-authoring]');
  const row=page.getByRole('button',{name:'Edit in Studio: Signed introduction',exact:true});
  await row.click();
  await authoring.waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>window.sourceLaunches.length),0,'Classes row launcher must open embedded Authoring without openStudioTab');
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.getByRole('button',{name:'Edit assignment Signed introduction',exact:true}).click();
  const editor=page.getByRole('dialog');
  await editor.locator('[data-edit-studio]').click();
  await authoring.waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>window.sourceLaunches.length),0,'Classes node-editor launcher must open embedded Authoring without openStudioTab');
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.getByRole('button',{name:'Edit assignment Signed introduction',exact:true}).click();
  await page.evaluate(id=>window.removeSourceItems(id),ids.classId);
  await editor.locator('[data-edit-studio]').click();
  await page.locator('#error').waitFor({state:'visible'});
  assert.equal(await authoring.isVisible(),false,'RED-GREEN: deleted item must not launch Studio after save');
  assert.equal(await page.evaluate(()=>window.sourceLaunches.length),0);
  await row.waitFor({state:'detached'});
});
