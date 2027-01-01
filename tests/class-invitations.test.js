import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {safeNext} from '../cloudflare/app-auth.js';
import {encodeClass} from '../web/classes-data/workspace-compression-worker.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const teacherClass=id=>'/api/classes-data/teacher/classes/'+id;
const fixture=()=>personalCloudflareFixture({bindings:{APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1'},requestOrigin:origin});
async function saveClass(app,owner,id,title,{published=false,revision=0}={}){
  const course={id,title,publication_state:published?'published':'draft',starts_at:Date.now()+86400000,
    ends_at:Date.now()+7*86400000,revision,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]};
  const {teacher_bytes,student_bytes,active}=await encodeClass(course);
  const studentLength=student_bytes?.byteLength??0;
  const body=new Uint8Array(teacher_bytes.byteLength+studentLength);
  body.set(teacher_bytes);
  if(student_bytes)body.set(student_bytes,teacher_bytes.byteLength);
  const response=await app.api(teacherClass(id),{cookie:owner.cookie,method:'POST',body,headers:{
    Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':String(revision),
    'X-Save-Id':crypto.randomUUID(),'X-Class-Active':String(active),
    'X-Teacher-Byte-Length':String(teacher_bytes.byteLength),'X-Student-Byte-Length':String(studentLength)
  }});
  assert.equal(response.status,200,await response.text());
}

test('invitation return path is same-origin and exact',()=>{
  const path='/invite?code='+'a'.repeat(32);
  assert.equal(safeNext(path),path);
  for(const invalid of ['//evil.test/invite','/invite-evil','https://evil.test/invite','/invite/other'])assert.equal(safeNext(invalid),null);
});

test('Classes enrollment through authenticated Worker routes',async t=>{
  const app=await fixture();
  t.after(()=>app.close());
  const db=app.db,teacher=await app.account('owner'),student=await app.account('student'),removed=await app.account('removed');
  const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
  const first=(sql,...args)=>db.prepare(sql).bind(...args).first();
  await run('UPDATE users SET onboarding_pending=0 WHERE id IN (?,?,?)',teacher.id,student.id,removed.id);
  await saveClass(app,teacher,'course','Invitation class');
  const ownerRoute=teacherClass('course')+'/invitation';
  assert.equal((await app.api(ownerRoute)).status,401);
  assert.equal((await app.api(ownerRoute,{cookie:student.cookie})).status,404);
  assert.equal((await app.api(ownerRoute,{cookie:teacher.cookie})).status,404);
  const {code}=await first('SELECT code FROM class_blob_invitations WHERE class_id=?','course');
  const link={path:'/invite?code='+code,url:origin+'/invite?code='+code};
  assert.match(link.path,/^\/invite\?code=[0-9a-f]{32}$/);
  const path=link.path,api='/api/class-invitations/'+new URL(link.url).searchParams.get('code');
  const count=async()=>Number((await first('SELECT count(*) AS n FROM class_blob_memberships WHERE class_id=?','course')).n);
  const redirect=await app.api(path,{redirect:'manual'});
  assert.equal(redirect.status,302);
  assert.equal(new URL(redirect.headers.get('location')).searchParams.get('next'),path);
  assert.equal((await app.api(api)).status,401);
  assert.equal((await app.ok(api,{cookie:student.cookie})).state,'draft');
  assert.equal((await app.ok(api,{cookie:student.cookie,body:{coupon:'123'}})).state,'draft');
  assert.equal(await count(),0);
  await saveClass(app,teacher,'course','Invitation class',{published:true,revision:1});
  assert.deepEqual(await app.ok(ownerRoute,{cookie:teacher.cookie}),link);
  assert.deepEqual(await app.ok(api,{cookie:student.cookie}),{state:'enroll',class_name:'Invitation class'});
  await run('UPDATE users SET onboarding_pending=1 WHERE id=?',student.id);
  const onboarding=await app.api(path,{cookie:student.cookie,redirect:'manual'});
  assert.equal(onboarding.status,302);
  const onboardingUrl=new URL(onboarding.headers.get('location'));
  assert.equal(onboardingUrl.pathname,'/welcome');
  assert.equal(onboardingUrl.searchParams.get('next'),path);
  assert.equal((await app.api(api,{cookie:student.cookie,body:{coupon:'123'}})).status,409);
  await app.ok('/api/lms/studio-view',{cookie:student.cookie,method:'PUT',body:{view:'participating'}});
  const welcomeReturn=await app.api(onboardingUrl.pathname+onboardingUrl.search,{cookie:student.cookie,redirect:'manual'});
  assert.equal(new URL(welcomeReturn.headers.get('location')).pathname+new URL(welcomeReturn.headers.get('location')).search,path);
  const enrollment=await app.api(path,{cookie:student.cookie});
  assert.equal(enrollment.status,200);
  assert.match(await enrollment.text(),/Coupon code/);
  assert.equal((await app.api(api,{cookie:student.cookie,body:{coupon:'wrong'}})).status,400);
  assert.equal(await count(),0);
  await run('INSERT INTO class_blob_invitation_removals(class_id,user_id) VALUES(?,?)','course',removed.id);
  assert.equal((await app.ok(api,{cookie:removed.cookie,body:{coupon:'123'}})).state,'removed');
  const attempts=await Promise.all(Array.from({length:6},()=>app.ok(api,{cookie:student.cookie,body:{coupon:'123'}})));
  for(const result of attempts)assert.deepEqual(result,{state:'member',class_name:'Invitation class',class_id:'course'});
  assert.equal(await count(),1);
  assert.equal((await app.ok(api,{cookie:student.cookie,body:{coupon:'wrong'}})).state,'member');
  assert.equal((await app.ok(api,{cookie:teacher.cookie})).state,'owner');
  assert.equal((await app.api('/api/class-invitations/'+'0'.repeat(32),{cookie:student.cookie})).status,404);
  assert.equal((await app.api(api,{cookie:removed.cookie,body:{coupon:'123'},headers:{Origin:'https://evil.test'}})).status,403);
  const membersRoute=teacherClass('course')+'/members';
  const beforeDraft=await app.ok(membersRoute,{cookie:teacher.cookie});
  assert.equal((await app.ok('/api/classes-data/student/classes/revisions',{cookie:student.cookie})).classes.length,1);
  await saveClass(app,teacher,'course','Invitation class',{revision:2});
  assert.equal((await app.api(ownerRoute,{cookie:teacher.cookie})).status,404);
  assert.deepEqual(await app.ok(membersRoute,{cookie:teacher.cookie}),beforeDraft);
  assert.equal((await app.ok(api,{cookie:student.cookie})).state,'draft');
  assert.equal((await app.ok(api,{cookie:removed.cookie,body:{coupon:'123'}})).state,'draft');
  assert.equal((await app.ok('/api/classes-data/student/classes/revisions',{cookie:student.cookie})).classes.length,0);
  assert.equal((await app.api('/api/classes-data/student/classes/course',{cookie:student.cookie})).status,404);
  await saveClass(app,teacher,'course','Invitation class',{published:true,revision:3});
  assert.deepEqual(await app.ok(ownerRoute,{cookie:teacher.cookie}),link);
  assert.deepEqual(await app.ok(membersRoute,{cookie:teacher.cookie}),beforeDraft);
  assert.equal((await app.ok(api,{cookie:student.cookie})).state,'member');
  assert.equal((await app.ok(api,{cookie:removed.cookie})).state,'removed');
  assert.equal((await app.ok('/api/classes-data/student/classes/revisions',{cookie:student.cookie})).classes.length,1);
  const {members}=await app.ok(membersRoute,{cookie:teacher.cookie});
  const options={method:'DELETE',headers:{Origin:origin},body:{membership_ids:[members[0].id]}};
  assert.equal((await app.api(membersRoute,{...options,cookie:student.cookie})).status,404);
  const remove=()=>app.ok(membersRoute,{...options,cookie:teacher.cookie});
  await Promise.all([remove(),remove(),app.ok(api,{cookie:student.cookie,body:{coupon:'123'}})]);
  assert.equal(await count(),0);
  assert.equal((await app.ok(api,{cookie:student.cookie,body:{coupon:'123'}})).state,'removed');
  assert.deepEqual(await app.ok(ownerRoute,{cookie:teacher.cookie}),link);
  await run('UPDATE lifecycle_policy SET writes_available=0 WHERE singleton=1');
  assert.equal((await app.api(api,{cookie:student.cookie,body:{coupon:'123'}})).status,503);
  await run('UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1');
  const deleted=await app.api(teacherClass('course'),{cookie:teacher.cookie,method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'4','X-Save-Id':'delete-course'}});
  assert.equal(deleted.status,200,await deleted.text());
  assert.equal((await app.api(api,{cookie:student.cookie})).status,404);
});

test('each newly saved Classes class has its own stable invitation',async t=>{
  const app=await fixture();
  t.after(()=>app.close());
  const owner=await app.account('link-owner');
  await app.db.prepare('UPDATE users SET onboarding_pending=0 WHERE id=?').bind(owner.id).run();
  const urls=[];
  for(const id of ['course-a','course-b','course-c']){
    await saveClass(app,owner,id,id,{published:true});
    const route=teacherClass(id)+'/invitation';
    const first=await app.ok(route,{cookie:owner.cookie}),again=await app.ok(route,{cookie:owner.cookie});
    assert.deepEqual(first,again);
    assert.match(first.url,/\/invite\?code=[0-9a-f]{32}$/);
    urls.push(first.url);
  }
  assert.equal(new Set(urls).size,3);
});
