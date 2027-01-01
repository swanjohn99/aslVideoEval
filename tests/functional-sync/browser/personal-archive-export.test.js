import test from 'node:test';
import assert from 'node:assert/strict';
import {hashChunk} from '../../../shared/media-fingerprint.js';
import {readFile} from 'node:fs/promises';
import {classroomBrowser,jsonResponse} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment,studioPath} from '../../classroom-functional/support.mjs';
import {draftCorrection,publishCorrection} from '../../helpers/studio-video.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {importArchiveKey,inspectClassArchive,readArchiveMedia} from '../../../web/class-archive-format.js';

// Local dev has no archive secret. Route only archive metadata through the
// production Classes handler with the same local D1 and authenticated student.
// Media permissions and bytes go directly to the local Worker and R2.
async function archiveRoutes(app,student){
  const {page,context}=student;
  const env={DB:app.db,APP_ORIGIN:'https://archive.example.invalid',CLASSES_DATA_ENABLED:'1',
    CLASS_ARCHIVE_SECRET:'synthetic-local-archive-test-secret-570'};
  async function request(path,options={}){
    const {user}=await jsonResponse(context,'/api/auth/status');
    const req=new Request(env.APP_ORIGIN+path,options);
    return handleClasses(req,env,user,new URL(req.url).pathname);
  }
  await page.route(/\/api\/classes-data\/student\/(archives\/|classes\/[^/]+\/archive-manifest)/,async route=>{
    const r=route.request(),url=new URL(r.url());
    const response=await request(url.pathname+url.search,{method:r.method(),body:r.postDataBuffer(),
      headers:r.headers()});
    await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  return request;
}

test('Classes exports the student video and only published feedback into a verified download',{timeout:120000,skip:'ARCHIVE_DEFERRED: student class archive export is deferred on prototype'},async t=>{
  const {app,session}=await classroomBrowser(t);
  const teacher=await session('teacher'),student=await session('student');
  const ids=await createPublishedAssignment(teacher);
  const {page,context}=student;
  const invite=await jsonResponse(teacher.context,'/api/classes-data/teacher/classes/'+ids.classId+'/invitation');
  const code=new URL(invite.url).searchParams.get('code');
  await jsonResponse(context,'/api/class-invitations/'+encodeURIComponent(code),{method:'POST',data:{coupon:'123'}});
  await draftCorrection({teacher,student,ids,url:app.url+studioPath(ids,'participating')});
  await publishCorrection({teacher});
  const studentId=(await jsonResponse(context,'/api/auth/status')).user.id;
  const teacherResp=(await jsonResponse(teacher.context,'/api/classes-data/teacher/responses/'+ids.assignmentId+'/'+studentId)).response;
  const feedback=teacherResp.teacher_feedback_data.annotations;
  assert.deepEqual(feedback.map(entry=>[Math.round((entry.timestampMs||0)/1000),entry.status]),[[5,'draft'],[30,'published']]);
  const request=await archiveRoutes(app,student);
  await page.goto('/classes?view=participating');
  const action=page.locator('[data-accordion-id="'+ids.classId+'"] .hierarchy-row-actions button.secondary');
  await action.click();
  const dialog=page.locator('.class-archive-export-dialog');
  // Exercise the browser download fallback, without opening a native picker.
  await page.evaluate(()=>{window.showSaveFilePicker=undefined;});
  const paths=[];
  page.on('response',r=>{
    const path=new URL(r.url()).pathname;
    if(path.startsWith('/media/')||path.startsWith('/api/media/cached/'))paths.push([path,r.status()]);
  });
  const start=dialog.locator('.dialog-footer button.primary');
  const [download]=await Promise.all([page.waitForEvent('download'),start.click()]);
  assert.equal(download.suggestedFilename(),'Functional ASL.clipresponse');
  const savedPath=await download.path();
  const {ownerId,saved}=await verifyDownload({savedPath,request,ids,paths});
  await checkRevokedOverwrite({page,teacher,app,ids,ownerId,savedPath,saved,start,dialog});
});

async function verifyDownload({savedPath,request,ids,paths}){
  const saved=await readFile(savedPath);
  const file=new Blob([saved]);
  const root='/api/classes-data/student/archives/';
  const {account_id:ownerId,key:rawKey}=await (await request(root+'key')).json();
  const key=await importArchiveKey(rawKey);
  const {manifest,media}=await inspectClassArchive({file,key,ownerId,verify:async(envelope,completion,mediaDigest)=>{
    const response=await request(root+'verify',{method:'POST',body:envelope.payload,headers:{
      'Content-Type':'application/json','X-Archive-Signature':envelope.signature,'X-Archive-Completion':completion,'X-Archive-Media-Digest':mediaDigest}});
    assert.equal(response.status,200);
    assert.equal((await response.json()).valid,true);
  }});
  assert.equal(manifest.course.id,ids.classId);
  assert.equal(manifest.includes_instructional_content,false);
  assert.equal(manifest.threads.length,1);
  const [thread]=manifest.threads;
  assert.equal(thread.item_id,ids.assignmentId);
  assert.equal(thread.comments.length,1);
  assert.equal(thread.teacher_evaluations.length,1);
  const [evaluation]=thread.teacher_evaluations;
  assert.equal(evaluation.target_comment_id,thread.comments[0].id);
  assert.deepEqual(evaluation.feedback.map(entry=>entry.start),[30]);
  const expected=[[thread.comments[0].asset_id,'standard'],[evaluation.feedback[0].clips[0].asset_id,'alternate']];
  assert.equal(media.length,2);
  for(const [id,fixture] of expected){
    assert.ok(paths.some(([path,status])=>path==='/api/media/cached/'+id+'/permission'&&status===200));
    assert.ok(paths.some(([path,status])=>path==='/media/'+id&&status===200));
    const bytes=await readArchiveMedia(file,key,media.find(entry=>entry.id===id));
    assert.ok(Buffer.from(await bytes.arrayBuffer()).equals((await videoPayload(fixture)).buffer));
  }

  return {ownerId,saved};
}

async function checkRevokedOverwrite({page,teacher,app,ids,ownerId,savedPath,saved,start,dialog}){
  // Give the picker branch a real OPFS destination containing the previous
  // download. Revoke enrollment after transfer but before completion.
  await page.evaluate(()=>{
    const input=document.createElement('input');
    input.type='file';
    input.id='prior-archive';
    document.body.append(input);
  });
  await page.locator('#prior-archive').setInputFiles(savedPath);
  await page.evaluate(async()=>{
    const root=await navigator.storage.getDirectory();
    const handle=await root.getFileHandle('prior.clipresponse',{create:true});
    const writer=await handle.createWritable();
    await writer.write(document.querySelector('#prior-archive').files[0]);
    await writer.close();
    window.showSaveFilePicker=async options=>{
      window.requestedName=options.suggestedName;
      return handle;
    };
  });
  await page.route('**/student/archives/finalize',async route=>{
    const removal=await teacher.context.request.delete('/api/classes-data/teacher/classes/'+ids.classId+'/members',{
      headers:{Origin:app.url},data:{user_ids:[ownerId]}});
    assert.equal(removal.status(),200);
    await route.fallback();
  },{times:1});
  const [completion]=await Promise.all([page.waitForResponse('**/student/archives/finalize'),start.click()]);
  assert.equal(completion.status(),404);
  assert.equal(await page.evaluate(()=>window.requestedName),'Functional ASL.clipresponse');
  const failure=await completion.json();
  assert.equal(failure.error.code,'NOT_FOUND');
  await dialog.locator('.class-archive-status').filter({hasText:failure.error.message}).waitFor();
  const priorDigest=await page.evaluate(async()=>{
    const {hashChunk}=await import('/shared/media-fingerprint.js');
    const root=await navigator.storage.getDirectory();
    const handle=await root.getFileHandle('prior.clipresponse');
    const retry=await handle.createWritable({mode:'exclusive'});
    await retry.abort();
    const file=await handle.getFile();
    return hashChunk(await file.arrayBuffer());
  });
  assert.equal(priorDigest,await hashChunk(saved));
}
