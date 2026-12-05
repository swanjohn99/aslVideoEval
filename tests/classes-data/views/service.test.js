import test from 'node:test';
import assert from 'node:assert/strict';
import {createExamples,createMemoryStorage,createMemoryViews,fixtureActors} from '../../helpers/classes-data-contracts.js';
import {createViews} from '../../../cloudflare/classes-data/views/index.js';
const {teacher,student,other,admin}=fixtureActors;
const setup=async()=>{
  const examples=await createExamples(),storage=await createMemoryStorage({examples});
  const memory=createMemoryViews(storage);
  const readStudentSnapshot=async actor=>{
    const manifest=await memory.readStudentManifest(actor);
    return {manifest,overlay:await memory.readOverlay(actor,manifest.access_revision)};
  };
  return {examples,storage,readStudentSnapshot,views:createViews({storage,readStudentSnapshot})};
};
const forbidden={code:'FORBIDDEN'};
test('students share descriptor but not activity; revocation rechecks 304 and retains own artifacts',async()=>{
  const {examples,storage,views}=await setup();
  const c=examples.course.id,i=examples.assignment;
  const a=await views.readStudentManifest(student),b=await views.readStudentManifest(other);
  assert.deepEqual(a.classes,b.classes);
  const selected=await views.readClass(student,c);
  assert.equal((await views.readClass(student,c,{ifNoneMatch:selected.etag})).status,304);
  await storage.acceptActivity(student,{client_event_id:'test:event',class_id:c,assignment_id:i.id,version:i.version,definition_revision:i.definition_revision,kind:'submitted',expected_policy_revision:0});
  assert.equal((await views.readOverlay(student,a.access_revision)).events.length,1);
  assert.equal((await views.readOverlay(other,b.access_revision)).events.length,0);
  await storage.changeMembership(admin,{client_operation_id:'test:revoke',class_id:c,student_id:student.id,active:false,expected_policy_revision:0});
  await assert.rejects(views.readClass(student,c,{ifNoneMatch:selected.etag}),forbidden);
  await assert.rejects(views.readClassDescriptor(student,c,selected.descriptor),forbidden);
  await assert.rejects(views.readOverlay(student,a.access_revision),{code:'STATE_CHANGED'});
  assert.equal((await views.readHistory(student,i.id,i.version)).history[0].kind,'own-submission');
  await assert.rejects(views.readHistory(other,i.id,i.version),forbidden);
  assert.ok(!(await views.readStudentManifest(student)).classes.some(x=>x.class_id===c));
});
test('descendant hide invalidates previously selected projection even while enrolled',async()=>{
  const {examples,storage,readStudentSnapshot}=await setup(),c=examples.course.id;
  let hidden=false;
  const wrapped={...storage,async readAuthorizedViewState(actor,identity){
    const state=await storage.readAuthorizedViewState(actor,identity);
    if(hidden&&identity.class_id===c)return {...state,descriptor:{...state.descriptor,doc_id:'new:view',raw_sha256:'b'.repeat(64)}};
    return state;
  }};
  const views=createViews({storage:wrapped,readStudentSnapshot});
  const old=await views.readClass(student,c);
  hidden=true;
  assert.equal((await views.readClass(student,c,{ifNoneMatch:old.etag})).status,200);
  await assert.rejects(views.readClassDescriptor(student,c,old.descriptor),forbidden);
  await assert.rejects(views.readClassPage(student,c,old.descriptor,old.descriptor.pages[0]),forbidden);
});
test('authorization is checked again after an asynchronous descriptor read',async()=>{
  const {examples,storage,readStudentSnapshot}=await setup(),c=examples.course.id;
  let enter,release;
  const entered=new Promise(r=>enter=r),barrier=new Promise(r=>release=r);
  const wrapped={...storage,async readDescriptor(...args){const result=await storage.readDescriptor(...args);enter();await barrier;return result;}};
  const views=createViews({storage:wrapped,readStudentSnapshot});
  const old=await views.readClass(student,c);
  const pending=views.readClassDescriptor(student,c,old.descriptor);
  await entered;
  await storage.changeMembership(admin,{client_operation_id:'test:barrier',class_id:c,student_id:student.id,active:false,expected_policy_revision:0});
  release();
  await assert.rejects(pending,forbidden);
});
test('owner catalog read pins generation and rejects foreign scope',async()=>{
  const {storage,views}=await setup(),head=await storage.readHead(teacher);
  const page=await views.readArchiveCatalog(teacher,head.generation_id);
  assert.ok(page.records.length);
  await assert.rejects(views.readArchiveCatalog(other,head.generation_id),forbidden);
});
