import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('student Studio file control uses the enabled durable workflow transport', {timeout:120000}, async () => {
  const app = await personalCloudflareFixture({mediaV2:true});
  let browser;
  try {
    const teacher = await app.account('ui-teacher'), student = await app.account('ui-student');
    const course = await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Media UI'}},201);
    const unit = await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment = await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Response',description:'Record a response'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    browser = await chromium.launch({headless:true,...(process.env.ASL_TEST_BROWSER ?
      {executablePath:process.env.ASL_TEST_BROWSER} : {channel:'chrome'})});
    const context = await browser.newContext();
    await context.addCookies([{name:'still_session',value:student.cookie.split('=')[1],url:app.origin}]);
    const page = await context.newPage();
    await page.goto(`${app.origin}/studio?view=participating&assignment=${assignment.id}`);
    const input = page.locator('#student-video-file');
    await page.waitForFunction(() => !document.getElementById('student-video-file').disabled);
    await page.locator('#student-upload').waitFor({state:'visible'});
    const committed = page.waitForResponse(response =>
      /\/api\/media\/workflows\/[^/]+\/commit$/.test(response.url()) && response.ok());
    await input.setInputFiles({name:'ui-recording.webm',mimeType:'video/webm',
      buffer:await readFile(new URL('./fixtures/submission.webm',import.meta.url))});
    try {await committed;}
    catch (error) {throw new Error(error.message + '\n' + await page.locator('body').innerText());}
    const row = await app.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE assignment_id=? AND participant_id=?')
      .bind(assignment.id,student.id).first();
    assert.equal(row.n,1);
  } finally {await browser?.close();await app.close();}
});

test('enabled media v2 uploads WebM and recovers retained failed jobs after reload', {timeout:120000}, async () => {
  const app=await personalCloudflareFixture({mediaV2:true}); let browser;
  try {
    const teacher=await app.account('v2-teacher'), student=await app.account('v2-student');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'V2'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Video'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Response',description:'Record'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    browser=await chromium.launch({headless:true,...(process.env.ASL_TEST_BROWSER?{executablePath:process.env.ASL_TEST_BROWSER}:{channel:'chrome'})});
    const context=await browser.newContext(); await context.addCookies([{name:'still_session',value:student.cookie.split('=')[1],url:app.origin}]);
    const page=await context.newPage(); await page.goto(app.origin+'/classes');
    const run=async recovery => page.evaluate(async ({owner,assignmentId,recovery,bytes}) => {
      const {CloudflareStorage}=await import('/cloudflare-storage.js');
      const storage=new CloudflareStorage(); storage.setUser({id:owner}); await storage.mediaSession.ready;
      const session=storage.mediaSession;
      if (!recovery) {
        const chunks=[new Uint8Array(bytes)];
        const receipt=await session.enqueue(new Blob(chunks,{type:'video/webm'}),{kind:'submission',assignment_id:assignmentId,filename:'asl-submission.webm'});
        await session.awaitSynced(receipt.job_id,{timeoutMs:15000});
        // Seed a pre-fix failure using the same retained valid recording.
        await session.store.saveLocal({id:'retained-media',owner,blob:new Blob(chunks,{type:'video/webm'}),kind:'submission',
          job:{id:'retained-recovery',clientRequestId:'retained-recovery',destination:{kind:'submission',assignment_id:assignmentId},filename:'retained.webm',commitWorkflow:true,
          status:'failed',lastError:'[object Object]',nextAttemptAt:Number.MAX_SAFE_INTEGER,nextPart:1}});
      } else {
        await session.awaitSynced('retained-recovery',{timeoutMs:15000});
      }
      return session.snapshot().pending;
    },{owner:student.id,assignmentId:assignment.id,recovery,bytes:Array.from(await readFile(new URL('./fixtures/submission.webm',import.meta.url)))});
    await run(false);await page.reload(); await page.getByRole('button',{name:'Details',exact:true}).click(); await page.getByRole('button',{name:'Retry',exact:true}).click(); assert.equal(await run(true),0); await page.locator('.media-sync-bar').waitFor({state:'hidden'});
    const rows=await app.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE assignment_id=? AND participant_id=?').bind(assignment.id,student.id).first();assert.equal(rows.n,1);
  } finally {await browser?.close();await app.close();}
});
