import test from 'node:test';
import assert from 'node:assert/strict';
import {hashChunk} from '../../../shared/media-fingerprint.js';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

test('offline MP4 queue isolates accounts and restores the original bytes after storage sign-out and reload', {timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const {page,context}=await session('student');
  const auth=async()=> (await (await context.request.get('/api/auth/status')).json()).user;
  const first=await auth();
  const payload=await videoPayload('standard');
  const openQueue=user=>page.evaluate(async user=>{
    const {CloudflareStorage}=await import('/cloudflare-storage.js');
    const storage=new CloudflareStorage();
    storage.setUser(user);
    await storage.waitForMediaQueue();
    window.pendingStorage=storage;
  },user);
  await page.goto('/runtime-config.js');
  await page.setContent('<input id="clip" type="file">');
  await page.locator('#clip').setInputFiles(payload);
  await openQueue(first);
  await context.setOffline(true);
  const pending=await page.evaluate(async()=>{
    const file=document.querySelector('#clip').files[0];
    const receipt=await window.pendingStorage.saveVideo(file,{kind:'reference',filename:file.name});
    const job=await window.pendingStorage.mediaSession.store.getJob(receipt.job_id);
    window.pendingStorage.setUser(null);
    return {jobId:receipt.job_id,mediaId:job.mediaId,owner:job.owner};
  });
  assert.equal(pending.owner,first.id);
  await context.setOffline(false);
  await context.request.get('/__dev/login?as=classmate&next=/classes');
  const second=await auth();
  assert.notEqual(first.id,second.id);
  await page.reload();
  await openQueue(second);
  const isolated=await page.evaluate(async({jobId,mediaId})=>{
    const store=window.pendingStorage.mediaSession.store;
    return {job:await store.getJob(jobId),blob:!!await store.readBlob(mediaId),jobs:(await store.listJobs()).length};
  },pending);
  assert.deepEqual(isolated,{job:undefined,blob:false,jobs:0});
  await page.evaluate(()=>window.pendingStorage.setUser(null));
  await context.request.get('/__dev/login?as=student&next=/classes');
  assert.equal((await auth()).id,first.id);
  // Keep the original account offline so the upload cannot complete before inspection.
  await context.setOffline(true);
  await openQueue(first);
  const restored=await page.evaluate(async({jobId,mediaId})=>{
    const store=window.pendingStorage.mediaSession.store;
    const job=await store.getJob(jobId);
    const blob=await store.readBlob(mediaId);
    const {hashChunk}=await import('/shared/media-fingerprint.js');
    return {jobId:job.id,owner:job.owner,size:blob.size,digest:await hashChunk(await blob.arrayBuffer()),jobs:(await store.listJobs()).length};
  },pending);
  assert.deepEqual(restored,{jobId:pending.jobId,owner:first.id,size:payload.buffer.length,digest:await hashChunk(payload.buffer),jobs:1});
});
