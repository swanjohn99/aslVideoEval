import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment} from '../classroom-functional/support.mjs';

const message='RED-GREEN: Classes independent copy saves into an open Class Library without displacing its editor lock';
test('Classes independent copy saves into an open Class Library without displacing its editor lock',{timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  await createPublishedAssignment(teacher);
  const {context,page:classes}=teacher;
  const library=await context.newPage();
  await library.goto('/library?type=class');
  await library.locator('[data-create-template]').waitFor();
  const manifest=async()=>{
    const response=await context.request.get('/api/classes-data/teacher/library/revisions?type=class');
    assert.equal(response.ok(),true);
    return response.json();
  };
  const initial=await manifest();
  await classes.locator('.class-accordion-row summary[aria-label="All actions for Functional ASL"]').click();
  classes.once('dialog',async dialog=>{
    await dialog.accept('Independent export');
  });
  await classes.getByRole('button',{name:'Save to Class Library',exact:true}).click();
  await library.getByText('Independent export',{exact:true}).first().waitFor({timeout:20000});
  assert.equal(await classes.locator('#error').textContent(),'');
  const after=await manifest();
  assert.equal(after.entries.length,initial.entries.length+1,message);
  assert.equal(await library.locator('[data-create-template]').isEnabled(),true,message);
});
