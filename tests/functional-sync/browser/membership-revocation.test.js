import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,uploadInstruction,items} from '../../helpers/studio-video.mjs';

test('membership revocation removes real cached instruction access after reconnect while retaining accepted personal work', {timeout:120000},async t=>{
  const room=await classroom(t);
  await uploadInstruction(room);
  const item=(await items(room))[0],asset=item.comments[0].content.videos[0].assetId;
  const {context,page}=room.student;
  const {user:studentUser}=await (await context.request.get('/api/auth/status')).json();
  const responsePath='/api/classes-data/student/responses/'+room.ids.assignmentId;
  const now=Date.now();
  const sent=await context.request.post(responsePath,{data:{class_id:room.ids.classId,assignment_version:item.definition_revision,
    expected_student_revision:0,client_request_id:'retained-work',patch:{appendComment:{
      id:'retained-work-comment',
      owner:{scope:'class',classId:room.ids.classId,itemId:room.ids.assignmentId},
      authorId:studentUser.id,
      authorRole:'student',
      purpose:'writtenSubmission',
      content:{richText:[{type:'p',children:[{type:'text',text:'My accepted personal response'}]}],videos:[]},
      status:'published',
      parentId:null,
      videoInstanceId:null,
      timestampMs:null,
      createdAt:now,
      updatedAt:now
    }}}});
  assert.equal(sent.status(),200);
  const accepted=await (await context.request.get(responsePath)).json();
  await page.goto(room.url);
  const userId=await page.evaluate(async asset=>{
    const {CloudflareStorage}=await import('/cloudflare-storage.js');
    const {checkStudentOfflineReadiness}=await import('/student-offline-readiness.js');
    const {user}=await (await fetch('/api/auth/status')).json();
    const storage=new CloudflareStorage();storage.setUser(user);
    await storage.loadStudentClassBlobs();
    await storage.cacheMediaOnDemand(asset);
    const video=document.createElement('video');video.id='revocation-video';video.muted=true;video.controls=true;document.body.append(video);
    window.revocation={storage,asset,checkStudentOfflineReadiness};
    return user.id;
  },asset);
  await context.setOffline(true);
  assert.equal(await page.evaluate(async()=>{
    const {storage,asset,checkStudentOfflineReadiness}=window.revocation;
    await storage.bindPlayer(document.querySelector('#revocation-video'),asset,{userInitiated:true});
    return (await checkStudentOfflineReadiness({storage,assetIds:[asset]})).ready;
  }),true);
  await page.locator('#revocation-video').evaluate(el=>el.play());
  await page.waitForFunction(()=>document.querySelector('#revocation-video').currentTime>0.25);
  const removed=await room.teacher.context.request.delete('/api/classes-data/teacher/classes/'+room.ids.classId+'/members',{
    headers:{Origin:new URL(room.url).origin},data:{user_ids:[userId]}});
  assert.equal(removed.status(),200);
  await context.setOffline(false);
  const result=await page.evaluate(async()=>{
    const {storage,asset,checkStudentOfflineReadiness}=window.revocation;
    let status;
    try{await storage.authorizeMedia(asset);}catch(error){status=error.status;}
    return {status,cached:await storage.hasCachedMedia(asset),ready:(await checkStudentOfflineReadiness({storage,assetIds:[asset]})).ready};
  });
  assert.deepEqual(result,{status:403,cached:false,ready:false});
  assert.equal((await context.request.get('/media/'+asset)).status(),403);
  const retained=await context.request.get(responsePath);
  assert.equal(retained.status(),200);
  assert.deepEqual(await retained.json(),accepted);
  await context.setOffline(true);
  assert.equal(await page.evaluate(async()=>{
    const {storage,asset,checkStudentOfflineReadiness}=window.revocation;
    return (await checkStudentOfflineReadiness({storage,assetIds:[asset]})).ready;
  }),false);
});
