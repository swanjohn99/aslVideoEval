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

test('authorized descriptor, page and bytes preserve the selected immutable document',async()=>{
  const {examples,views}=await setup();
  const selected=await views.readClass(student,examples.course.id);
  const descriptor=await views.readClassDescriptor(student,examples.course.id,selected.descriptor);
  const page=await views.readClassPage(student,examples.course.id,selected.descriptor,selected.descriptor.pages[0]);
  assert.deepEqual(page.chunks,descriptor.chunks);
  const read=async actor=>{
    const parts=[];
    for await(const bytes of views.readClassBytes(actor,examples.course.id,selected.descriptor))parts.push(bytes);
    return Buffer.concat(parts);
  };
  const [a,b]=await Promise.all([read(student),read(other)]);
  assert.deepEqual(a,b);
  assert.equal(a.length,descriptor.raw_bytes);
});

for(const method of ['readDescriptor','readPage'])test(`malformed ${method} provider output is rejected`,async()=>{
  const {examples,storage,readStudentSnapshot}=await setup();
  const wrapped={...storage,async [method](...args){
    const result=await storage[method](...args);
    if(method==='readDescriptor')result.chunks[0].gzip_bytes=0;
    else result.next={page_id:'page:invalid',ordinal:-1,raw_sha256:'a'.repeat(64)};
    return result;
  }};
  const views=createViews({storage:wrapped,readStudentSnapshot});
  const {descriptor}=await views.readClass(student,examples.course.id);
  await assert.rejects(method==='readDescriptor'?
    views.readClassDescriptor(student,examples.course.id,descriptor):
    views.readClassPage(student,examples.course.id,descriptor,descriptor.pages[0]),{code:'INVALID_DOCUMENT'});
});

test('page read reauthorizes after revocation during asynchronous storage I/O',async()=>{
  const {examples,storage,readStudentSnapshot}=await setup();
  const wrapped={...storage,async readPage(...args){
    const result=await storage.readPage(...args);
    await storage.changeMembership(admin,{client_operation_id:'test:page-revoke',class_id:examples.course.id,
      student_id:student.id,active:false,expected_policy_revision:0});
    return result;
  }};
  const views=createViews({storage:wrapped,readStudentSnapshot});
  const {descriptor}=await views.readClass(student,examples.course.id);
  await assert.rejects(views.readClassPage(student,examples.course.id,descriptor,descriptor.pages[0]),forbidden);
});

for(const change of ['hide','revoke'])test(`stream refuses the next bytes after ${change} while enrolled view was selected`,async()=>{
  const {examples,storage,readStudentSnapshot}=await setup();
  let hidden=false,closed=false;
  const wrapped={...storage,
    async readAuthorizedViewState(...args){
      const state=await storage.readAuthorizedViewState(...args);
      return hidden?{...state,descriptor:{...state.descriptor,doc_id:'view:hidden',raw_sha256:'b'.repeat(64)}}:state;
    },
    // Split an authorized document to expose a deterministic boundary between
    // deliveries. The service must recheck even if a storage stream is buffered.
    async readDocument(...args){
      const parts=[];
      for await(const bytes of await storage.readDocument(...args))parts.push(bytes);
      const bytes=Buffer.concat(parts);
      return (async function*(){
        try{yield bytes.subarray(0,1);yield bytes.subarray(1);}
        finally{closed=true;}
      })();
    }
  };
  const views=createViews({storage:wrapped,readStudentSnapshot});
  const {descriptor}=await views.readClass(student,examples.course.id);
  const stream=views.readClassBytes(student,examples.course.id,descriptor);
  assert.equal((await stream.next()).value.length,1);
  if(change==='hide')hidden=true;
  else await storage.changeMembership(admin,{client_operation_id:'test:stream-revoke',class_id:examples.course.id,
    student_id:student.id,active:false,expected_policy_revision:0});
  await assert.rejects(stream.next(),forbidden);
  assert.equal(closed,true);
});

test('snapshot rejects mismatched revisions, foreign activity and unauthorized eligibility',async()=>{
  const {examples,storage,readStudentSnapshot}=await setup();
  const i=examples.assignment;
  await storage.acceptActivity(other,{client_event_id:'test:foreign',class_id:examples.course.id,
    assignment_id:i.id,version:i.version,definition_revision:i.definition_revision,kind:'started',expected_policy_revision:0});
  const foreign=(await readStudentSnapshot(other)).overlay.events[0];
  for(const [mutate,code] of [
    [s=>s.overlay.access_revision++,'STATE_CHANGED'],
    [s=>s.overlay.overlay_revision++,'STATE_CHANGED'],
    [s=>s.overlay.events.push(foreign),'FORBIDDEN'],
    [s=>s.overlay.eligibility[0].class_id='class:unauthorized','FORBIDDEN']
  ]){
    const views=createViews({storage,readStudentSnapshot:async actor=>{
      const snapshot=await readStudentSnapshot(actor);mutate(snapshot);return snapshot;
    }});
    await assert.rejects(views.readStudentManifest(student),{code});
  }
});

test('own submission and returned feedback history are delegated without class membership',async()=>{
  const {examples,storage,readStudentSnapshot}=await setup();
  const item=examples.assignment;
  const artifacts=['own-submission','returned-feedback'].map(kind=>({
    assignment_id:item.id,version:item.version,definition_revision:item.definition_revision,
    event_id:'event:'+kind,kind,document_id:'history:'+kind
  }));
  let seen;
  const wrapped={...storage,async readAuthorizedViewState(actor,identity){
    if(identity.assignment_id){
      seen={actor,identity};
      if(actor.id!==student.id)throw Object.assign(new Error('Content unavailable'),forbidden);
      return {history:structuredClone(artifacts),preference_revision:0,values:{}};
    }
    return storage.readAuthorizedViewState(actor,identity);
  }};
  const views=createViews({storage:wrapped,readStudentSnapshot});
  await storage.changeMembership(admin,{client_operation_id:'test:history-revoke',class_id:examples.course.id,
    student_id:student.id,active:false,expected_policy_revision:0});
  assert.deepEqual((await views.readHistory(student,item.id,item.version)).history,artifacts);
  assert.deepEqual(seen,{actor:student,identity:{assignment_id:item.id,version:item.version}});
  await assert.rejects(views.readHistory(other,item.id,item.version),forbidden);
  await assert.rejects(views.readClass(student,examples.course.id),forbidden);
  await assert.rejects(views.readHistory(student,item.id,item.version+1),forbidden);
});

test('catalog continuation rejects another generation and nonadvancing or changed tokens',async()=>{
  const {storage,readStudentSnapshot}=await setup();
  const {generation_id}=await storage.readHead(teacher);
  const token={offset:256,generation_id,raw_sha256:'a'.repeat(64),access_revision:2};
  for(const mutate of [
    t=>t.generation_id='generation:other',t=>t.access_revision++,t=>t.raw_sha256='b'.repeat(64),
    t=>t.offset=256,t=>t.offset=0
  ]){
    const next={...token,offset:512};mutate(next);
    const views=createViews({storage:{...storage,async readArchiveCatalog(){return {records:[],next};}},readStudentSnapshot});
    await assert.rejects(views.readArchiveCatalog(teacher,generation_id,token),{code:'STATE_CHANGED'});
  }
  const views=createViews({storage,readStudentSnapshot});
  await assert.rejects(views.readArchiveCatalog(teacher,generation_id,{...token,generation_id:'generation:other'}),{code:'STATE_CHANGED'});
});
