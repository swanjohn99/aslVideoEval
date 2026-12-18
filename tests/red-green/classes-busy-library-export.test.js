import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment} from '../classroom-functional/support.mjs';

const message='RED-GREEN: Classes export cannot write into a busy Library';
test('Classes export cannot write into a busy Library',{timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  await createPublishedAssignment(teacher);
  const {context,page:classes}=teacher;
  const library=await context.newPage();
  await library.goto('/library?type=class');
  await library.getByRole('button',{name:'+ Create class',exact:true}).waitFor();
  const manifest=async()=>{
    const response=await context.request.get('/api/classes-data/teacher/library/revisions?type=class');
    assert.equal(response.ok(),true);
    return response.json();
  };
  const initial=await manifest();
  await classes.locator('.class-accordion-row summary[aria-label="All actions for Functional ASL"]').click();
  let saved;
  const alerted=new Promise(resolve=>{saved=resolve;});
  classes.on('dialog',async dialog=>{
    if(dialog.type()==='prompt')await dialog.accept('Conflicting export');
    else{
      const text=dialog.message();
      await dialog.accept();saved(text);
    }
  });
  await classes.getByRole('button',{name:'Save to Class Library',exact:true}).click();
  const error=classes.locator('#error');
  const result=await Promise.race([alerted,error.waitFor({state:'visible'}).then(()=>error.innerText())]);
  assert.match(result,/Close the other editor for this Library/,message);
  assert.deepEqual(await manifest(),initial,message);
  assert.equal(await library.getByRole('button',{name:'+ Create class',exact:true}).isEnabled(),true,message);
});
