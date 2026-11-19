import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('student drafts and final Submit, teacher draft reload, Done and Publish use real UI', {timeout:150000},async()=>{
  const app=await personalCloudflareFixture({mediaV2:true});let browser;const pages=[];
  try {
    const teacher=await app.account('ui-lifecycle-teacher'),student=await app.account('ui-lifecycle-student');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Lifecycle UI'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Response',description:'Record'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    await app.db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=?,writes_available=1 WHERE singleton=1').bind(Date.now()).run();
    browser=await chromium.launch({headless:true,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'],
      ...(process.env.ASL_TEST_BROWSER?{executablePath:process.env.ASL_TEST_BROWSER}:{channel:'chrome'})});
    async function open(actor) {
      const context=await browser.newContext({permissions:['camera','microphone']});
      await context.addCookies([{name:'still_session',value:actor.cookie.split('=')[1],url:app.origin}]);
      const page=await context.newPage();
      pages.push(page);
      page.on('pageerror',error=>console.error('PAGE ERROR',error.message));
      page.on('console',message=>{if(message.type()==='error')console.error('BROWSER',message.text());});
      page.on('response',async response=>{try{if(response.status()>=400 && response.url().includes('/api/'))console.error('API',response.url(),await response.text());}catch{}});
      return page;
    }
    const studentPage=await open(student);
    await studentPage.goto(`${app.origin}/studio?view=participating&assignment=${assignment.id}`);
    await studentPage.locator('#student-assignment-landing').getByRole('button',{name:'Upload video',exact:true}).waitFor();
    await studentPage.locator('#student-video-file').setInputFiles({name:'draft.webm',mimeType:'video/webm',
      buffer:await readFile(new URL('./fixtures/submission.webm',import.meta.url))});
    try {await studentPage.getByRole('button',{name:'Submit final video',exact:true}).waitFor();}
    catch(error){throw new Error(error.message+'\n'+await studentPage.locator('body').innerText());}
    assert.equal((await app.ok('/api/state?view=teaching',{cookie:teacher.cookie})).state.submissions.length,0);
    await studentPage.reload();
    await studentPage.getByRole('button',{name:'Play saved take',exact:true}).waitFor();
    await studentPage.getByRole('button',{name:'Play saved take',exact:true}).click();
    const take=studentPage.locator('dialog.student-record-dialog');
    await take.locator('video').evaluate(video=>video.play());
    await take.getByRole('button',{name:'Close',exact:true}).click();
    await studentPage.context().setOffline(true);
    await studentPage.getByRole('button',{name:'Submit final video',exact:true}).click();
    await studentPage.waitForFunction(()=>document.querySelector('#lifecycle-actions')?.textContent.includes('Submit queued on this device'));
    await studentPage.context().setOffline(false);
    await studentPage.waitForFunction(()=>{
      const text=document.querySelector('#lifecycle-actions')?.textContent||'';
      return text.includes('Response: Submitted') && !text.includes('synchronizing');
    },null,{timeout:60000});
    await studentPage.waitForFunction(()=>document.getElementById('student-video').readyState>=2);
    await studentPage.locator('#student-video').evaluate(video=>video.play());
    const teacherPage=await open(teacher);
    await teacherPage.goto(`${app.origin}/studio?view=teaching&class=${course.id}&assignment=${assignment.id}`);
    await teacherPage.locator('#add-feedback').waitFor({state:'visible'});
    await teacherPage.waitForFunction(()=>document.getElementById('student-video').readyState>=2);
    await teacherPage.locator('#add-feedback').click();
    await teacherPage.locator('#feedback-note').fill('Feedback survives reload');
    await teacherPage.route('**/api/uploads/*/parts/*',route=>route.abort());
    await teacherPage.locator('#editor-record').click();
    const recorder=teacherPage.locator('.unified-record-dialog');
    await recorder.getByRole('button',{name:'Record',exact:true}).click();
    await recorder.getByRole('button',{name:'Stop',exact:true}).waitFor();
    await teacherPage.waitForTimeout(1200); // Produce a real, playable camera sample.
    await recorder.getByRole('button',{name:'Stop',exact:true}).click();
    await recorder.getByRole('button',{name:'Use this clip',exact:true}).click();
    await recorder.waitFor({state:'detached'});
    await teacherPage.reload();
    await teacherPage.locator('#add-feedback').waitFor({state:'visible'});
    const stored=await app.db.prepare('SELECT review_json FROM submissions WHERE assignment_id=?').bind(assignment.id).first();
    assert.equal(JSON.parse(stored.review_json).feedback?.length||0,0);
    // The feedback-panel Done is the only explicit save action.
    assert.equal(await teacherPage.locator('#save-preview').count(),0);
    assert.equal(await teacherPage.locator('#publish-review').isDisabled(),true);
    const beforeDone=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    assert.equal(beforeDone.state.submissions[0].in_progress_locked,false);
    await teacherPage.locator('#timeline-markers button').first().click();
    await teacherPage.locator('#done-feedback').click();
    // The first acknowledged Done locks the assignment and permits Publish.
    // A discarded document can retain its queue lease for up to 30 seconds.
    await teacherPage.waitForFunction(()=>!document.getElementById('publish-review').disabled,null,{timeout:60000});
    const afterDone=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    assert.equal(afterDone.state.submissions[0].status,'In progress');
    assert.equal(afterDone.state.submissions[0].in_progress_locked,true);
    assert.equal((await app.ok('/api/student/replace-check',{cookie:student.cookie,body:{assignment_id:assignment.id}})).in_progress,true);
    await teacherPage.locator('#publish-review').click();
    await teacherPage.getByRole('button',{name:'Cancel publication',exact:true}).waitFor();
    await teacherPage.getByRole('button',{name:'Cancel publication',exact:true}).click();
    await teacherPage.waitForFunction(()=>!document.getElementById('publish-review').disabled);
    await teacherPage.locator('#publish-review').click();
    await teacherPage.getByRole('button',{name:'Cancel publication',exact:true}).waitFor();
    await teacherPage.unroute('**/api/uploads/*/parts/*');
    await teacherPage.reload();
    await teacherPage.waitForFunction(()=>document.querySelector('#student-status')?.textContent==='Published',null,{timeout:60000});
    const remote=await app.ok('/api/state?view=participating',{cookie:student.cookie});
    assert.equal(remote.state.submissions[0].published,true);
    assert.equal(remote.state.submissions[0].feedback[0].note,'Feedback survives reload');
    assert.ok(remote.state.submissions[0].feedback[0].clips[0].asset_id);
  }catch(error){for(const page of pages)console.error('PAGE STATE',await page.locator('body').innerText());throw error;}
  finally{await browser?.close();await app.close();}
});
