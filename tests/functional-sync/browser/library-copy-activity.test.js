import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

function explain(step,look){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+look);
}

test('Activity distinguishes same-title Library copies, retries one frozen request and clears only a discarded rejection',{timeout:90000},async t=>{
  const {session}=await classroomBrowser(t);
  const {page,context}=await session('teacher');
  await page.goto('/classes');
  const toggle=page.locator('[data-activity-toggle]');
  await toggle.waitFor();
  const requests=[];
  // Exercise both failure classes at the network boundary. Retry goes to the real Worker.
  await page.route('**/api/classes-data/teacher/library/*',async route=>{
    const req=route.request();
    if(req.method()!=='PUT')return route.continue();
    requests.push({url:req.url(),id:req.headers()['x-save-id'],bytes:req.postDataBuffer()});
    if(requests.length===1)return route.fulfill({status:503,json:{error:{message:'Temporary outage'}}});
    if(requests.length===2)return route.fulfill({status:403,json:{error:{message:'Unavailable linked material'}}});
    return route.continue();
  });
  explain('1. Open Activity after two copies with the same lesson title fail to sync.',
    'Two different short identifiers. Only the waiting copy offers Retry.');
  const [waiting,rejected]=await page.evaluate(async()=>{
    const {createLibraryCatalog}=await import('/classes-data/library-catalog.js');
    const {user}=await (await fetch('/api/auth/status')).json();
    const catalog=createLibraryCatalog({accountId:user.id,canExport:()=>true});
    try{
      const results=[];
      for(let i=0;i<2;i++){
        const result=await catalog.addCopy({id:crypto.randomUUID(),title:'Same lesson',type:'lesson'},'lesson');
        results.push({id:result.record.id,status:result.status});
      }
      return results;
    }finally{catalog.close();}
  });
  assert.equal(waiting.status,'pending');
  assert.equal(rejected.status,'rejected');
  assert.notEqual(waiting.id,rejected.id);
  const row=id=>page.locator('[data-activity-id="library-copy:lesson:'+id+'"]');
  const retry='[data-activity-retry="library-copy"]';
  await toggle.click();
  for(const {id,status} of [waiting,rejected]){
    const item=row(id);
    await item.waitFor();
    assert.equal(await item.getAttribute('data-status'),status==='pending'?'waiting':'error');
    const title=await item.locator('strong').innerText();
    assert.ok(title.includes('Same lesson')&&title.includes(id.slice(-8)));
  }
  assert.equal(await row(rejected.id).locator(retry).count(),0);
  assert.match(await row(rejected.id).innerText(),/discard this local copy/);
  const manifest=async()=>{
    const response=await context.request.get('/api/classes-data/teacher/library/revisions?type=lesson');
    assert.equal(response.status(),200);
    return (await response.json()).entries.map(entry=>entry.entry_id);
  };
  assert.deepEqual(await manifest(),[]);
  explain('2. Select Retry on the waiting copy and expand Recently completed.',
    'The retried copy moves to completed. The rejected copy still needs attention.');
  await row(waiting.id).locator(retry).click();
  await page.locator('[data-activity-history] summary').click();
  await page.locator('[data-activity-completed]').locator(row(waiting.id)).waitFor();
  assert.equal(await row(waiting.id).getAttribute('data-status'),'success');
  assert.equal(await row(rejected.id).getAttribute('data-status'),'error');
  assert.equal(requests.length,3);
  assert.ok(requests[0].id&&requests[0].bytes.length);
  assert.deepEqual(requests[2],requests[0]);
  assert.deepEqual(await manifest(),[waiting.id]);

  explain('3. Open Lesson Library and confirm Discard local copy on the rejected lesson.',
    'The rejected row and its Activity error disappear. The saved lesson remains.');
  await page.goto('/library?type=lesson');
  const discard=page.locator('[data-discard-library-copy="'+rejected.id+'"]');
  await discard.waitFor();
  page.once('dialog',dialog=>dialog.accept());
  await discard.click();
  await page.locator('[data-library-entry-id="'+rejected.id+'"]').waitFor({state:'detached'});
  await page.locator('[data-library-entry-id="'+waiting.id+'"]').waitFor();
  await toggle.click();
  await page.locator('[data-activity-history] summary').click();
  await row(waiting.id).waitFor();
  assert.equal(await row(rejected.id).count(),0);
  assert.deepEqual(await manifest(),[waiting.id]);
});
