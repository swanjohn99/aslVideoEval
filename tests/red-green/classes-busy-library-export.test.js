import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../helpers/classroom-browser.mjs';
import {classRow, createPublishedAssignment} from '../classroom-functional/support.mjs';

const message='RED-GREEN: Classes independent copy saves into an open Class Library without displacing its editor lock';
test('Classes independent copy saves into an open Class Library without displacing its editor lock',{timeout:120000},async t=>{
  function phase(step,expected){
    if(process.env.ASL_BROWSER_VERBOSE!=='1')return;
    console.log('Step '+step);
    console.log('Look for '+expected);
  }
  phase('1. Create Functional ASL in Classes and open Class Library in a second tab.',
    'The Class Library tab shows the Create class button.');
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  const {classId}=await createPublishedAssignment(teacher);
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
  phase('2. In Classes, open the Functional ASL menu and select Add to Library.',
    'Functional ASL is copied to the Class Library without a name prompt.');
  const course=classRow(classes,classId);
  await course.locator('.browser-actions > summary').click();
  await course.getByTestId('add-to-library').click();
  phase('3. Check the Class Library tab that was already open.',
    'Functional ASL appears without a refresh. Create class stays enabled.');
  await library.getByText('Functional ASL',{exact:true}).first().waitFor({timeout:20000});
  assert.equal(await classes.locator('#error').textContent(),'');
  const after=await manifest();
  assert.equal(after.entries.length,initial.entries.length+1,message);
  assert.equal(await library.locator('[data-create-template]').isEnabled(),true,message);
});
