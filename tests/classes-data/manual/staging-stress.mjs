// Manual, destructive browser test for the dedicated staging Classes2 test teacher.
// Authenticates via the staging-only test-session endpoint, then performs all
// setup, edits, deletions, and assertions through the rendered UI.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const secret=String(process.env.STAGING_TEST_AUTH_SECRET||'').trim();
if(!secret)throw Error('Missing STAGING_TEST_AUTH_SECRET environment variable.');
const chrome='C:/Program Files/Google/Chrome/Application/chrome.exe';
const groups=[
  {name:'Draft',count:6},
  {name:'Current published',count:6,start:'2026-09-01',end:'2026-12-20'},
  {name:'Spring 2027 published',count:6,start:'2027-01-11',end:'2027-05-14'},
  {name:'Spring 2026 inactive',count:6,start:'2026-01-12',end:'2026-05-15'},
  {name:'Spring 2025 inactive',count:6,start:'2025-01-13',end:'2025-05-16'}
];
const prefix='Manual Classes2 stress';
const browser=await chromium.launch({headless:true,...(process.platform==='win32'&&existsSync(chrome)?{executablePath:chrome}:{})});
const context=await browser.newContext({acceptDownloads:false});
const page=await context.newPage();
const api=[],pageErrors=[];
page.on('response',response=>{
  if(new URL(response.url()).pathname.startsWith('/api/classes-data'))
    api.push({method:response.request().method(),path:new URL(response.url()).pathname,status:response.status()});
});
page.on('pageerror',error=>pageErrors.push(error.message));
page.on('dialog',dialog=>dialog.accept());
const log=(step,detail={})=>console.log(JSON.stringify({step,...detail}));
const rows=()=>page.locator('article.teaching-class');
const row=title=>rows().filter({hasText:title});
const classTitle=card=>card.locator('button.accordion-name-button').innerText();
const waitWrite=async(method,action)=>{
  const response=page.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/api/classes-data/teacher/classes/')&&r.request().method()===method,{timeout:30000});
  await action();
  const result=await response;
  assert.equal(result.status(),200,`${method} ${new URL(result.url()).pathname}: ${await result.text()}`);
};
async function selectAll(){await page.getByRole('button',{name:'All',exact:true}).click();}
async function waitClean(){
  await page.waitForFunction(()=>
    /^Workspace: (clean|saved)/.test(document.querySelector('#notice')?.textContent||'')&&
    document.querySelectorAll('.classes2-class-badge').length===0,null,{timeout:30000});
  assert.equal(await page.locator('.classes2-class-badge').count(),0,'No class should have a pending or rejected save');
}
async function clearExisting(){
  await selectAll();
  const blocked=[];
  for(let index=0;index<await rows().count();index++){
    const card=rows().nth(index),title=await classTitle(card);
    const remove=card.locator('details.row-menu button').filter({hasText:'Delete class'});
    if(!await remove.isEnabled())blocked.push(title);
  }
  if(blocked.length)throw Error(`Cannot clear read-only classes through the UI: ${blocked.join(', ')}`);
  let deleted=0;
  while(await rows().count()){
    const card=rows().first(),title=await classTitle(card);
    const menu=card.locator('details.row-menu').filter({hasText:'Delete class'});
    await menu.locator('summary').click();
    const remove=menu.getByRole('button',{name:'Delete class'});
    assert.equal(await remove.isEnabled(),true,`Cannot delete existing class through the UI: ${title}`);
    await waitWrite('DELETE',()=>remove.click());
    await row(title).waitFor({state:'detached'});
    await waitClean();
    deleted++;
    await selectAll();
  }
  assert.equal(await rows().count(),0);
  log('deleted-existing',{count:deleted});
}
async function createClass(title){
  await page.getByRole('button',{name:'Create class',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.locator('input').first().fill(title);
  await waitWrite('POST',()=>dialog.getByRole('button',{name:'Create class',exact:true}).click());
  await selectAll();
  await row(title).waitFor();
  await waitClean();
}
async function scheduleClass(title,start,end){
  await row(title).getByRole('button',{name:'Edit class '+title}).click();
  const dialog=page.getByRole('dialog'),dates=dialog.locator('input[type=date]');
  await dates.first().fill(start);
  await dates.last().fill(end);
  await waitWrite('POST',()=>dialog.getByRole('button',{name:'Done'}).click());
  await waitClean();
}
async function publishClass(title){
  const card=row(title),menu=card.locator('details.publication-status-menu');
  await menu.locator('summary').click();
  await waitWrite('POST',()=>menu.getByRole('button',{name:'Publish',exact:true}).click());
  await selectAll();
  await row(title).locator('summary[data-publication-state=published]').waitFor();
  await waitClean();
}
async function verify(){
  await page.reload();
  await page.getByText('Ready for offline workspace editing (page and assets cached).').waitFor({timeout:30000});
  await selectAll();
  assert.equal(await rows().count(),30,'All view should contain exactly the new 30 classes');
  for(const group of groups){
    const matching=rows().filter({hasText:`${prefix} ${group.name} `});
    assert.equal(await matching.count(),group.count,group.name);
    for(let i=1;i<=group.count;i++){
      const title=`${prefix} ${group.name} ${String(i).padStart(2,'0')}`;
      const card=row(title);
      assert.equal(await card.count(),1,title);
      assert.equal(await card.locator('summary[data-publication-state=published]').count(),group.name==='Draft'?0:1,title);
      assert.equal(await card.evaluate(node=>node.classList.contains('is-archived')),
        group.name.endsWith('inactive'),title);
    }
  }
  await page.getByRole('button',{name:'Inactive',exact:true}).click();
  assert.equal(await rows().count(),12,'Inactive view should have the 12 historical classes');
  for(const group of groups.slice(3))
    assert.equal(await rows().filter({hasText:`${prefix} ${group.name} `}).count(),6,group.name);
  assert.deepEqual(pageErrors,[],'No browser page errors');
  log('verified',{all:30,inactive:12,apiRequests:api.length,reads:api.filter(r=>r.method==='GET').length,writes:api.filter(r=>r.method==='POST'||r.method==='DELETE').length});
}
try{
  const auth=await context.request.post(origin+'/api/auth/test-session',{
    headers:{Authorization:'Bearer '+secret},
    data:{user:'teacher'}
  });
  assert.equal(auth.status(),200,`Staging test sign-in failed (${auth.status()}): ${await auth.text()}`);
  await page.goto(origin+'/classes2');
  assert.equal(new URL(page.url()).origin,origin);
  assert.equal(new URL(page.url()).pathname,'/classes2');
  await page.locator('#account-menu-host').waitFor({state:'visible',timeout:30000});
  await page.getByText('Ready for offline workspace editing (page and assets cached).').waitFor({timeout:30000});
  await waitClean();
  await clearExisting();
  for(const group of groups){
    for(let i=1;i<=group.count;i++){
      const title=`${prefix} ${group.name} ${String(i).padStart(2,'0')}`;
      await createClass(title);
      if(group.start)await scheduleClass(title,group.start,group.end);
      if(group.name!=='Draft')await publishClass(title);
    }
    log('created-group',{name:group.name,count:group.count});
  }
  await verify();
}catch(error){
  log('failed',{message:error.message,visibleClasses:await rows().count(),pageErrors,apiRequests:api.length});
  process.exitCode=1;
}finally{
  await context.request.post(origin+'/api/auth/logout').catch(()=>{});
  await browser.close();
}
