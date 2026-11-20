import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('Create quiz from Edit assignment opens quiz editor when video is attached', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const teacher = await app.account('quiz-launch-teacher');
    const course = await app.ok('/api/classes', {cookie:teacher.cookie, body:{name:'Video quiz class'}}, 201);
    const unit = await app.ok('/api/units', {cookie:teacher.cookie, body:{class_id:course.id,title:'Video quiz unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie,
      body:{unit_id:unit.id,name:'Video quiz task',description:'Please watch this video.'}}, 201);
    const source = new Uint8Array(await readFile(new URL('../data/library/media/1962a3e05c9b40bab9ed5afc50c5c3ea.mp4', import.meta.url)));
    await app.upload(teacher, {kind:'assignment',assignment_id:assignment.id,filename:'prompt.mp4'},source);
    browser = await chromium.launch({headless:true, ...(process.env.ASL_TEST_BROWSER ? {executablePath:process.env.ASL_TEST_BROWSER} : {channel:'chrome'})});
    const context=await browser.newContext({viewport:{width:1250,height:920}});
    await context.addCookies([{name:'still_session',value:teacher.cookie.split('=')[1],url:app.origin}]);
    const page=await context.newPage();const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
    page.on('response',response=>{if(response.status()===404)errors.push('HTTP 404 at '+response.url())});
    await page.goto(app.origin+'/classes');
    await page.locator('.assignment-row').filter({hasText:'Video quiz task'}).getByRole('button',{name:'Edit'}).click();
    const button=page.locator('#create-quiz');
    await button.waitFor({state:'visible'});
    assert.equal(await button.isEnabled(),true,'saved video should enable Create quiz');
    // Dashboard refreshes should never be prerequisites for navigating to the quiz.
    const refreshFailure = async route => {
      if (new URL(page.url()).pathname === '/classes') {
        await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Dashboard refresh temporarily unavailable.'})});
      } else await route.continue();
    };
    await page.route('**/api/lms/dashboard', refreshFailure);
    await button.click();
    try {await page.waitForURL(url=>url.pathname==='/quiz' && url.searchParams.get('assignment')===assignment.id,{timeout:12000});}
    catch(error) {
      const state=await page.evaluate(()=>({
        currentUrl:location.href,open:document.querySelector('#text-dialog').open,
        valid:document.querySelector('#text-form').checkValidity(),
        invalid:[...document.querySelector('#text-form').elements].filter(x=>x.willValidate&&!x.validity.valid).map(x=>({name:x.name,id:x.id,message:x.validationMessage})),
        message:document.querySelector('#message').textContent,
        note:document.querySelector('#assignment-quiz-note').textContent,
      }));
      throw new Error('Quiz editor failed to open: '+JSON.stringify({state,errors,cause:String(error)}));
    }
    await page.getByText('Video quiz task', {exact:true}).waitFor();
    assert.equal(await page.locator('#quiz-title').textContent(),'Video quiz task');
    await page.unroute('**/api/lms/dashboard', refreshFailure);

    // Reproduce the Create assignment + new local upload workflow.
    await page.goto(app.origin+'/classes');
    await page.getByRole('button',{name:'Add assignment'}).click();
    await page.locator('#text-form [name="name"]').fill('New quiz task');
    await page.locator('#text-form [name="description"]').fill('Please answer the video checkpoints.');
    const quizButton=page.locator('#create-quiz');
    assert.equal(await quizButton.isEnabled(),false,'quiz requires a video');
    await page.locator('#assignment-video-file').setInputFiles({name:'new-question.mp4',mimeType:'video/mp4',buffer:Buffer.from(source)});
    await quizButton.waitFor({state:'visible'});
    await page.waitForFunction(() => !document.getElementById('create-quiz').disabled,{timeout:20000});
    await quizButton.click();
    try {await page.waitForURL(url=>url.pathname==='/quiz' && !!url.searchParams.get('assignment'),{timeout:20000});}
    catch(error) {
      const state=await page.evaluate(()=>({
        currentUrl:location.href,open:document.querySelector('#text-dialog').open,
        valid:document.querySelector('#text-form').checkValidity(),
        invalid:[...document.querySelector('#text-form').elements].filter(x=>x.willValidate&&!x.validity.valid).map(x=>({name:x.name,id:x.id,message:x.validationMessage})),
        message:document.querySelector('#message').textContent,
        note:document.querySelector('#assignment-quiz-note').textContent,
        videoStatus:document.querySelector('#assignment-video-status').textContent,
      }));
      throw new Error('Quiz editor failed for new video: '+JSON.stringify({state,errors,cause:String(error)}));
    }
    await page.getByText('New quiz task', {exact:true}).waitFor();
    assert.equal(await page.locator('#quiz-title').textContent(),'New quiz task');
    assert.deepEqual(errors,[]);
  } finally {await browser?.close();await app.close();}
});
