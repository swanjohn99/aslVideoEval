import {hashChunk} from '../../../shared/media-fingerprint.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,items,tile,player} from '../../helpers/studio-video.mjs';
import {acquireTeacherInstruction,verifyAcceptedMediaPlayback} from '../../helpers/media-acquisition.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

test('Studio waits for every eligible instruction before showing offline readiness', {timeout:120000},async t=>{
  const room=await classroom(t);
  const {page,context}=room.student;
  const teacher=room.teacher.page;
  const {mode}=await acquireTeacherInstruction(teacher,{fixture:'short'});
  // The second upload needs a distinct completion signal because the first
  // instruction already has a Replace button.
  await teacher.locator('.classes-edit-in-studio:visible').click();
  const root=teacher.locator('[data-authoring]');
  await root.locator('[data-add-instruction]:visible').click();
  const standard=await videoPayload('standard');
  await root.locator('[data-authoring-file]').setInputFiles(standard);
  const saved=teacher.waitForResponse(r=>r.url().endsWith('/teacher/classes/'+room.ids.classId)&&Boolean(r.request().headers()['x-save-id'])&&r.ok(),{timeout:60000});
  await teacher.locator('dialog.student-record-dialog button.primary').click();
  await root.locator('[data-instruction-action="replace-video"]').nth(1).waitFor();
  await saved;
  await root.locator('[data-authoring-back]').click();
  await teacher.getByText('All changes saved',{exact:true}).waitFor({state:'attached'});
  const instructions=(await items(room))[0].comments;
  assert.equal(instructions.length,2);
  const [first,second]=instructions.map(item=>item.content?.videos?.[0]?.assetId);
  assert.ok(first && second && first!==second);
  await page.goto('/runtime-config.js');
  const accountId=await page.evaluate(async()=>{
    const {user}=await (await fetch('/api/auth/status')).json();
    const {saveNoAutoDownload}=await import('/local-video-retention.js');
    saveNoAutoDownload(user.id,true);
    return user.id;
  });
  const expectedPaths=['/media/'+first,'/media/'+second].sort();
  const downloads=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(expectedPaths.includes(path))downloads.push(path);
  });
  await page.goto(room.url);
  await page.locator(tile).nth(1).waitFor();
  const badge=page.locator('#studio-offline-ready');
  await page.locator('#account-menu-host summary').click();
  const settings=page.locator('#account-menu-host .account-submission-defaults + button');
  assert.equal(await settings.textContent(),'Settings');
  await settings.click();
  const manualOnly=page.locator('#local-video-no-auto');
  assert.equal(await manualOnly.isChecked(),true);
  assert.equal(await badge.evaluate(element=>element.hidden),true);
  assert.deepEqual(downloads,[]);

  await page.evaluate(async accountId=>{
    const {createBrowserMediaStore}=await import('/browser-media-store.js');
    const store=createBrowserMediaStore({accountId});
    window.cachedClip=async id=>{
      const record=(await store.listMedia()).find(row=>row.metadata?.assetId===id);
      return record && store.readBlob(record.id);
    };
  },accountId);
  // Stall one real transfer without replacing the Worker response.
  const {promise:release,resolve:resumeDownload}=Promise.withResolvers();
  await page.route('**/media/'+second,async route=>{
    await release;
    await route.continue();
  });
  try{
    const firstResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/media/'+first);
    const secondRequest=page.waitForRequest(r=>new URL(r.url()).pathname==='/media/'+second);
    const [response]=await Promise.all([firstResponse,secondRequest,manualOnly.uncheck()]);
    assert.equal(response.status(),200);
    await page.waitForFunction(async id=>!!await window.cachedClip(id),first);
    assert.equal(await page.evaluate(async id=>!!await window.cachedClip(id),second),false);
    assert.equal(await badge.evaluate(element=>element.hidden),true);
  }finally{
    resumeDownload();
  }
  await page.locator('#local-storage-dialog [data-close].primary').click();
  await badge.waitFor({state:'visible'});
  assert.match(await badge.getAttribute('title'),/^2 /);
  assert.deepEqual(downloads.sort(),expectedPaths);

  const digests=await page.evaluate(async ids=>{
    const {hashChunk}=await import('/shared/media-fingerprint.js');
    return Promise.all(ids.map(async id=>hashChunk(await (await window.cachedClip(id)).arrayBuffer())));
  },[first,second]);
  const accepted=await room.teacher.context.request.get('/media/'+first);
  assert.equal(accepted.status(),200);
  const firstBytes=await accepted.body();
  if(mode==='upload')assert.ok(firstBytes.equals((await videoPayload('short')).buffer));
  assert.deepEqual(digests,[await hashChunk(firstBytes),await hashChunk(standard.buffer)]);

  // Reload to discard player URLs and exercise durable cache reuse.
  await page.reload();
  await badge.waitFor({state:'visible'});
  assert.deepEqual(downloads.sort(),expectedPaths);
  await context.setOffline(true);
  await page.locator(tile).nth(1).click();
  const media=await verifyAcceptedMediaPlayback(page,player,{assetId:second,seekSeconds:30,mode:'upload'});
  assert.ok(Math.abs(media.duration-120)<0.5);
});
