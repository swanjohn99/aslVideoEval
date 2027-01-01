import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {gzipSync} from 'node:zlib';
import {validateSingleClass, definitionRevision} from '../shared/classes-data/model.js';
import {projectStudentClass, collectStudentAssetIds} from '../shared/classes-data/class-projection.js';
import {canonicalClassAssetIds, classAssetSetDigest} from '../shared/classes-data/asset-set.js';

async function saveClass(app, teacher, course, base) {
  const normalized = await validateSingleClass({...course, revision:base+1}, {validateSchedule:false});
  const projected = projectStudentClass(normalized);
  const teacherData = gzipSync(JSON.stringify(normalized));
  const studentData = gzipSync(JSON.stringify(projected));
  const ids = canonicalClassAssetIds(collectStudentAssetIds(projected));
  const assets = Buffer.from(JSON.stringify(ids));
  const response = await app.api('/api/classes-data/teacher/classes/'+course.id, {
    cookie:teacher.cookie, method:'POST',
    headers:{Origin:'https://personal.test','Content-Type':'application/octet-stream',
      'X-Base-Revision':String(base),'X-Save-Id':crypto.randomUUID(),'X-Class-Active':'1',
      'X-Teacher-Byte-Length':String(teacherData.length),'X-Student-Byte-Length':String(studentData.length),
      'X-Student-Assets-Byte-Length':String(assets.length),'X-Student-Assets-Signature':await classAssetSetDigest(ids)},
    body:new Uint8Array(Buffer.concat([teacherData,studentData,assets]))
  });
  assert.equal(response.status,200,await response.text());
}

test('private attachment uploads preserve bytes, download-only headers and class permission',async t=>{
  const app=await personalCloudflareFixture({bindings:{CLASSES_DATA_ENABLED:'1',APP_ORIGIN:'https://personal.test'}});t.after(()=>app.close());
  const teacher=await app.account('teacher'),student=await app.account('student'),outsider=await app.account('outsider');
  const run=(sql,...args)=>app.db.prepare(sql).bind(...args).run();
  const file={type:'attachment',id:'attachment:'+crypto.randomUUID(),name:'example.pdf',size:4,created_at:Date.now()};
  const upload='/api/attachments/upload/'+encodeURIComponent(file.id);
  const media='/media/'+encodeURIComponent(file.id);
  const permission='/api/attachments/permission/'+encodeURIComponent(file.id)+'?version='+encodeURIComponent(file.id);
  const headers={'Content-Type':'application/octet-stream','X-Attachment-Owner':teacher.id,
    'X-Attachment-Name':encodeURIComponent(file.name),'X-Attachment-Size':String(file.size)};
  const bytes=new Uint8Array([60,98,62,33]);
  const put=actor=>app.api(upload,{cookie:actor.cookie,method:'PUT',headers,body:bytes});
  assert.equal((await put(outsider)).status,403);
  assert.equal((await put(teacher)).status,200);
  assert.equal((await put(teacher)).status,200);
  assert.equal((await app.api(media,{cookie:student.cookie})).status,403);
  const now=Date.now();
  const assignment={id:'assignment',type:'assignment',title:'Assignment',publication_state:'draft',starts_at:null,ends_at:null,
    comments:[{id:'comment-1',owner:{scope:'class',classId:'class',itemId:'assignment'},authorId:teacher.id,authorRole:'teacher',
      purpose:'instruction',status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt:now,updatedAt:now,
      content:{richText:[{type:'p',children:[{type:'text',text:'Download this'},file]}],videos:[]}}],
    group_id:'assignment',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    assessment:{type:'submission',response_mode:'written',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}};
  assignment.definition_revision=await definitionRevision(assignment);
  const course={id:'class',title:'Class',timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,
    publication_state:'published',starts_at:now-1000,ends_at:now+7*86400000,
    units:[{id:'unit',title:'Unit',publication_state:'published',starts_at:now-1000,ends_at:now+7*86400000,items:[assignment]}]};
  await saveClass(app,teacher,course,0);
  await run('INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member','class',student.email,student.id,now);
  assert.equal((await app.api(media,{cookie:student.cookie})).status,403);
  // Published future instructions are readable; participation is separately time-gated.
  assignment.publication_state='published'; assignment.starts_at=now+60000;
  assignment.definition_revision=await definitionRevision(assignment);
  await saveClass(app,teacher,course,1);
  const response=await app.api(media,{cookie:student.cookie});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'application/octet-stream');
  assert.match(response.headers.get('Content-Disposition'),/^attachment;/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
  const grant=await (await app.api(permission,{cookie:student.cookie})).json();
  assert.equal(grant.grant?.assetId,file.id);
  assert.equal(grant.grant?.accountId,student.id);
  assert.equal((await app.api(media,{cookie:outsider.cookie})).status,403);
  await run('DELETE FROM class_blob_memberships WHERE id=?','member');
  assert.equal((await app.api(media,{cookie:student.cookie})).status,403);
  assert.equal((await app.api(permission,{cookie:student.cookie})).status,403);
  assert.equal((await app.api(media,{cookie:teacher.cookie})).status,200);
});
