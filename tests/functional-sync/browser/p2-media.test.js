import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,uploadInstruction,items,player,tile,seek} from '../../helpers/studio-video.mjs';

test('a real student MP4 needs cached bytes and a current account grant for offline readiness', {timeout:120000}, async t=>{
  const room=await classroom(t);
  await uploadInstruction(room);
  const asset=(await items(room))[0].comments[0].content.videos[0].assetId;
  const {page,context}=room.student;
  await page.goto(room.url);
  await page.locator(tile).click();
  await seek(page,player,30);
  const ready=await page.evaluate(async asset=>{
    const {CloudflareStorage}=await import('/cloudflare-storage.js');
    const {checkStudentOfflineReadiness}=await import('/student-offline-readiness.js');
    const auth=await (await fetch('/api/auth/status')).json();
    const storage=new CloudflareStorage();
    storage.setUser(auth.user);
    await storage.loadStudentClassBlobs();
    await storage.cacheMediaOnDemand(asset);
    window.p2={storage,checkStudentOfflineReadiness,asset};
    return checkStudentOfflineReadiness({storage,assetIds:[asset,asset]});
  },asset);
  assert.equal(ready.ready,true);
  assert.equal(ready.count,1);
  await context.setOffline(true);
  assert.equal(await page.evaluate(async()=> (await window.p2.checkStudentOfflineReadiness({storage:window.p2.storage,assetIds:[window.p2.asset]})).ready),true);
  assert.equal(await page.evaluate(async()=>{
    const original=Date.now;
    try {
      Date.now=()=>original()+86400001;
      return (await window.p2.checkStudentOfflineReadiness({storage:window.p2.storage,assetIds:[window.p2.asset]})).ready;
    } finally {Date.now=original;}
  }),false);
  assert.equal(await page.evaluate(async()=>{
    window.p2.storage.revokedMedia.add(window.p2.asset);
    return (await window.p2.checkStudentOfflineReadiness({storage:window.p2.storage,assetIds:[window.p2.asset]})).ready;
  }),false);
});
