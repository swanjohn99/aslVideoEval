import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../classroom-functional/support.mjs';

test('Classes launchers reject an item removed during save', {timeout:120000}, async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {page}=teacher;
  // Use the actual Classes page and adapter for setup. Control only the
  // adapter's save completion and record calls to the existing Studio launcher.
  await page.addInitScript(()=>{window.sourceLaunches=[];});
  await page.route('**/classes-data/classes-adapter.js',route=>route.fulfill({
    contentType:'text/javascript',body:`
      import {createClassesAdapter as createReal} from './classes-adapter.js?source-test-real';
      export * from './classes-adapter.js?source-test-real';
      export function createClassesAdapter(options){
        let latest, changed=false;
        const adapter=createReal({...options,onChange(state){latest=state;options.onChange(state);}});
        window.markSourceDirty=classId=>{
          changed=true;
          const next=structuredClone(latest);
          next.classStates[classId].dirty=true;
          next.classStates[classId].status='dirty';
          next.dirty=true;next.dirtyCount=1;next.saveableCount=1;
          options.onChange(next);
        };
        return {...adapter,async save(classId){
          if(!changed)return adapter.save(classId);
          await new Promise(resolve=>{window.finishSourceSave=resolve;});
          const next=structuredClone(latest);
          const course=next.dashboard.classes_teaching.find(c=>c.id===classId);
          for(const unit of course.units){
            unit.items=[];unit.content_items=[];unit.assignments=[];unit.lessons=[];
          }
          options.onChange(next);
          changed=false;
        }};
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
  const accountId=await page.evaluate(()=>document.querySelector('meta[name="classes-account"]').content);
  const expected=studioPath(ids,'teaching')+'&edit=1&from=classes';
  const row=page.getByRole('button',{name:'Edit Signed introduction in Studio',exact:true});
  await row.click();
  await page.waitForFunction(()=>window.sourceLaunches.length===1);
  const first=await page.evaluate(()=>window.sourceLaunches[0]);
  assert.equal(first.accountId,accountId);
  assert.deepEqual(Object.fromEntries(new URL(first.url,'http://localhost').searchParams),
    Object.fromEntries(new URL(expected,'http://localhost').searchParams));
  await page.getByRole('button',{name:'Edit assignment Signed introduction',exact:true}).click();
  const editor=page.getByRole('dialog');
  await editor.locator('[data-edit-studio]').click();
  await page.waitForFunction(()=>window.sourceLaunches.length===2);

  await page.getByRole('button',{name:'Edit assignment Signed introduction',exact:true}).click();
  await page.evaluate(id=>window.markSourceDirty(id),ids.classId);
  await editor.locator('[data-edit-studio]').click();
  await page.waitForFunction(()=>typeof window.finishSourceSave==='function');
  await page.evaluate(()=>window.finishSourceSave());
  await page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
  assert.equal(await page.evaluate(()=>window.sourceLaunches.length),2,
    'RED-GREEN: deleted item must not launch Studio after save');
  await row.waitFor({state:'detached'});
});
