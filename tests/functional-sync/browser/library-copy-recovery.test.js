import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {launchPersistentContext} from '../../../scripts/browser-launch.cjs';
import {startLocalDevServer} from '../../../scripts/dev-local.mjs';
import {buildClassesOffline} from '../../../scripts/classes-offline-build.mjs';
import {jsonResponse} from '../../helpers/classroom-browser.mjs';
import {decodeLibraryEntry} from '../../../web/classes-data/workspace-compression-worker.js';

const endpoint='/api/classes-data/teacher/library/';
const title='Offline lesson 497';
function phase(step, action, expected){
  if(process.env.ASL_BROWSER_VERBOSE==='1'){
    console.log('STEP '+step+'/4 — '+action);
    console.log('  LOOK FOR: '+expected);
  }
}

async function classes(context){
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto('/classes');
  await page.locator('[data-activity-toggle]').waitFor();
  return page;
}

async function signIn(context,account){
  await context.request.get('/__dev/login?as='+account+'&view=teaching&next=/classes');
  return (await jsonResponse(context,'/api/auth/status')).user.id;
}

async function manifest(context){
  return (await jsonResponse(context,endpoint+'revisions?type=lesson')).entries;
}

async function showActivity(page){
  await page.locator('[data-activity-toggle]').click();
  return page.locator('[data-activity-list]');
}

test('offline Library copy survives Chromium restart and competing retries without opening the destination',{timeout:120000},async t=>{
  const stateDir=await mkdtemp(join(await realpath(tmpdir()),'library-copy-'));
  const offlineWorkerRoot=join(stateDir,'assets');
  const profile=join(stateDir,'profile');
  let app,context;
  t.after(async()=>{
    await context?.close();
    await app?.close();
    await rm(stateDir,{recursive:true,force:true});
  });
  await cp('web',offlineWorkerRoot,{recursive:true});
  await cp('shared',join(offlineWorkerRoot,'shared'),{recursive:true});
  await writeFile(join(offlineWorkerRoot,'runtime-config.js'),"export const mode = 'cloudflare'; export const mediaModulesReady = true;");
  await buildClassesOffline(offlineWorkerRoot);
  app=await startLocalDevServer({port:0,stateDir,autoLogin:false,timezone:'UTC',offlineWorkerRoot});
  const launch=()=>launchPersistentContext(chromium,profile,{baseURL:app.url});

  phase(1,'Add a lesson while offline and open Activity in Classes.','The lesson is waiting to sync. The Library stays closed.');
  context=await launch();
  const accountId=await signIn(context,'teacher');
  const source=await classes(context);
  await source.evaluate(async()=>{
    await navigator.serviceWorker.register('/classes-offline-sw.js',{scope:'/classes'});
    await navigator.serviceWorker.ready;
  });
  await source.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/classes-offline-sw.js'));
  await context.setOffline(true);
  const frozen=await source.evaluate(async({accountId,title})=>{
    const {createLibraryCatalog}=await import('/classes-data/library-catalog.js');
    const catalog=createLibraryCatalog({accountId,canExport:()=>true});
    try{
      const result=await catalog.addCopy({id:'lesson-497',type:'lesson',title,comments:[]},'lesson');
      const {id,save_id,bytes}=result.record.outbox;
      return {id,save_id,bytes:Array.from(bytes),status:result.status};
    }finally{catalog.close();}
  },{accountId,title});
  assert.equal(frozen.status,'pending');
  const waiting=await showActivity(source);
  await waiting.locator('[data-status="waiting"]').filter({hasText:title}).waitFor();
  await source.close();
  await context.close();

  phase(2,'Restart the browser and sign in as another teacher.','The other teacher has no task from the first account. An offline reload asks them to reconnect.');
  context=await launch();
  const otherId=await signIn(context,'second-teacher');
  assert.notEqual(otherId,accountId);
  const other=await classes(context);
  assert.equal(await other.locator('meta[name="classes-account"]').getAttribute('content'),otherId);
  const isolated=await showActivity(other);
  await isolated.locator('p').waitFor();
  await other.locator('#add-class:enabled').waitFor();
  assert.doesNotMatch(await isolated.textContent(),/Offline lesson 497/);
  assert.deepEqual(await manifest(context),[]);
  // The offline shell still belongs to the first teacher, so reopening it
  // without a fresh identity check must fail closed for the second teacher.
  await context.setOffline(true);
  await other.reload();
  await other.locator('#notice').filter({hasText:'Open Classes online with your account'}).waitFor();
  assert.equal(await other.locator('[data-activity-toggle]').isVisible(),false);
  assert.doesNotMatch(await other.locator('body').innerText(),/Offline lesson 497/);
  await other.close();
  await context.setOffline(false);

  phase(3,'Return to the first account and open Classes in two tabs.','The saved copy stays pending when the session changes during upload.');
  assert.equal(await signIn(context,'teacher'),accountId);
  const path=endpoint+frozen.id;
  const attempts=[];
  const receipts=[];
  await context.route('**'+path,async route=>{
    const request=route.request();
    if(request.method()!=='PUT')return route.continue();
    attempts.push({tab:request.frame().page(),account:request.headers()['x-expected-account'],saveId:request.headers()['x-save-id'],bytes:request.postDataBuffer()});
    if(attempts.length===1){
      // Change the authenticated session after the client checked its account.
      await signIn(context,'second-teacher');
      const headers=request.headers();
      delete headers.cookie;
      const response=await context.request.put(path,{headers,data:request.postDataBuffer()});
      receipts.push(response.status());
      await route.fulfill({response});
      return;
    }
    const response=await route.fetch();
    receipts.push(response.status());
    if(attempts.length===2)await route.abort('failed');
    else await route.fulfill({response});
  });
  const first=await classes(context);
  // The 401 on the switched session triggers watchClassesAccount to reload into the second account,
  // isolating the first account's pending copy without uploading it under the wrong session.
  await first.waitForFunction(expected=>document.querySelector('meta[name="classes-account"]')?.getAttribute('content')===expected,otherId);
  assert.deepEqual(receipts,[401]);
  assert.deepEqual(await manifest(context),[]);
  assert.doesNotMatch(await first.locator('body').innerText(),/Offline lesson 497/);
  assert.equal(await signIn(context,'teacher'),accountId);
  assert.deepEqual(await manifest(context),[]);
  let secondAttemptDone;
  const secondAttempt=new Promise(resolve=>{secondAttemptDone=resolve;});
  await first.reload();
  await first.locator('[data-activity-toggle]').waitFor();
  // Wait for the reloaded first tab to hit the simulated lost-response attempt (attempt #2)
  // before going offline and opening the second tab for attempt #3.
  const pollSecond=setInterval(()=>{if(receipts.length>=2){clearInterval(pollSecond);secondAttemptDone();}},50);
  t.after(()=>clearInterval(pollSecond));
  await secondAttempt;
  assert.deepEqual(receipts,[401,200]);
  await context.setOffline(true);
  const list=await showActivity(first);
  await list.locator('[data-status="waiting"]').filter({hasText:title}).waitFor();
  const second=await classes(context);
  const pending=await showActivity(second);
  await pending.locator('[data-status="waiting"]').filter({hasText:title}).waitFor();
  phase(4,'Reconnect both Classes tabs and let them retry a lost response.','The same copy completes once. Both tabs stay in Classes.');
  await context.setOffline(false);
  await first.locator('[data-activity-completed] [data-status="success"]').filter({hasText:title}).waitFor({state:'attached'});
  assert.deepEqual(receipts,[401,200,200]);
  assert.ok(attempts.slice(1).every(attempt=>attempt.tab===first||attempt.tab===second));
  assert.doesNotMatch(await list.textContent(),/Offline lesson 497/);
  assert.deepEqual((await manifest(context)).map(row=>[row.entry_id,row.revision]),[[frozen.id,1]]);
  const saved=await context.request.get(path);
  assert.equal((await decodeLibraryEntry(await saved.body())).title,title);
  for(const attempt of attempts){
    assert.equal(attempt.account,accountId);
    assert.equal(attempt.saveId,frozen.save_id);
    assert.deepEqual(attempt.bytes,Buffer.from(frozen.bytes));
  }
  for(const page of [first,second])assert.equal(new URL(page.url()).pathname,'/classes');
});
