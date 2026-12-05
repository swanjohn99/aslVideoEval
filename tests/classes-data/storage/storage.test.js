import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {createClassesDataStorage} from '../../../cloudflare/classes-data/storage/index.js';
import {createExamples,fixtureActors,candidateClasses} from '../../helpers/classes-data-contracts.js';
import {runProviderContractSuite} from '../contracts/provider-suite.test.js';
import {encodeDocument,readUtf8,joinDescriptor} from '../../../shared/classes-data/codec.js';
import {requestHash,sha256} from '../../../shared/classes-data/contracts.js';

const migration=await readFile(new URL('../../../migrations-classes-data/0001_isolated_storage.sql',import.meta.url),'utf8');
const {teacher,student,other,admin}=fixtureActors;
const fixtures=[];
test.after(async()=>{for(const f of fixtures)await f.close();});
function sqlite(){
  const raw=new DatabaseSync(':memory:');raw.exec('PRAGMA foreign_keys=ON');raw.exec(migration);
  const normalize=x=>x instanceof ArrayBuffer?new Uint8Array(x):x;
  function statement(query,args=[]){
    const bound=()=>raw.prepare(query);
    return {bind(...a){return statement(query,a.map(normalize));},async first(){return bound().get(...args)??null;},async all(){return {results:bound().all(...args)};},
      execute(){return {meta:{changes:Number(bound().run(...args).changes)}};},async run(){return this.execute();}};
  }
  const db={prepare:statement,async batch(statements){
    raw.exec('BEGIN IMMEDIATE');try{const results=[];for(const s of statements)results.push(s.execute());raw.exec('COMMIT');return results;}catch(e){raw.exec('ROLLBACK');throw e;}
  }};
  return {db,close:()=>raw.close()};
}
async function miniflare(){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {async fetch(){return new Response("ok")}}',compatibilityDate:'2026-11-05',cf:false,host:'127.0.0.1',d1Databases:['CLASSES_DATA_DB']}));
  try{
    const db=await mf.getD1Database('CLASSES_DATA_DB');
    await db.exec(migration.replace(/--[^\n]*/g,'').replace(/\n/g,' '));
    return {db,close:()=>mf.dispose()};
  }catch(e){await mf.dispose();throw e;}
}
const query=(db,q,...a)=>db.prepare(q).bind(...a);
const run=(db,q,...a)=>query(db,q,...a).run();
const one=(db,q,...a)=>query(db,q,...a).first();
async function stage(f,ws,archive,save_id,options={}){
  const {storage:s}=f;
  let h,root,clock;
  if(options.initial){
    h={revision:0,activity_epoch:0,policy_epoch:0};
    clock={now:f.examples.now,revision:0};
    root={doc_id:'bootstrap',kind:'manifest',raw_bytes:0,raw_sha256:await sha256(new Uint8Array()),generation_id:'bootstrap',pages:[]};
  }else{
    const state=await s.readPlanningState(teacher,ws.classes.map(c=>c.id));
    h=state.head;root=state.root;clock=state.clock;
  }
  const request={protocol_version:1,save_id,base_revision:h.revision,reviewed_revision:null,root_descriptor:root,actions:[],request_hash:'0'.repeat(64)};
  request.request_hash=await requestHash(request);
  const {classes,...workspace}=ws;
  const fences={revision:h.revision,activity_epoch:h.activity_epoch,policy_epoch:h.policy_epoch,clock_revision:clock.revision,...options.fences};
  const candidate_id=await s.stageCandidate(teacher,save_id,{request,workspace,fences,classes:candidateClasses(ws,archive)});
  const c=await s.readCandidate(teacher,candidate_id);
  await s.sealCandidate(teacher,candidate_id,{fences,root_hash:c.root.raw_sha256,document_count:c.document_count});
  return {save_id,candidate_id,request_hash:request.request_hash,expected_revision:h.revision,reconciliations:[]};
}
async function fixture(provider,{large=false}={}){
  const f=await provider();fixtures.push(f);f.examples=await createExamples();
  await run(f.db,"UPDATE experiment_state SET clock_mode='fixture',fixture_time=? WHERE singleton=1",f.examples.now);
  let failAt=null;
  // Fault injection occurs inside the same real provider batch.
  const binding={prepare:q=>f.db.prepare(q),batch:statements=>{
    if(failAt!==null){
      const i=failAt;failAt=null;
      statements=[...statements.slice(0,i),f.db.prepare("INSERT INTO transition_guards VALUES('injected-failure',0,0)"),...statements.slice(i)];
    }
    return f.db.batch(statements);
  }};
  f.injectFailureAt=i=>{failAt=i;};
  f.storage=createClassesDataStorage({CLASSES_DATA_DB:binding});
  f.ws=structuredClone(f.examples.workspace);f.archive=[structuredClone(f.examples.archived)];
  if(large){
    f.ws.classes[0].units[0].items[0].description={type:'doc',content:[{type:'text',text:'👋'.repeat(300000)}]};
    f.ws.classes[0].units[0].items[1].submission_student_ids.push(...Array.from({length:130},(_,i)=>'student:bulk:'+i));
    f.archive[0].units=[{...structuredClone(f.ws.classes[0].units[0]),id:'archive:unit',starts_at:null,ends_at:null,items:[{...structuredClone(f.ws.classes[0].units[0].items[0]),id:'archive:lesson',starts_at:null,ends_at:null}]}];
  }
  const initial=await stage(f,f.ws,f.archive,'seed',{initial:true});
  const first=await f.storage.commitPlan(teacher,initial);assert.equal(first.committed_revision,1);
  for(const course of [...f.ws.classes,...f.archive])for(const actor of [student,other]){
    const state=await one(f.db,'SELECT policy_revision FROM active_classes WHERE teacher_id=? AND class_id=?',teacher.id,course.id);
    await f.storage.changeMembership(admin,{client_operation_id:'seed:'+course.id+':'+actor.id,class_id:course.id,student_id:actor.id,active:true,expected_policy_revision:state.policy_revision});
  }
  // Test-only view adapter; PR 4 owns actual manifest/overlay orchestration.
  f.views={
    async buildClassView(records){const list=[];for await(const r of records)list.push(r);return list;},
    async readStudentManifest(a){
      const classes=[];
      for(const c of [...f.ws.classes,...f.archive]){
        try{const v=await f.storage.readAuthorizedViewState(a,{class_id:c.id});classes.push({class_id:c.id,descriptor:v.descriptor});}catch(e){if(e.code!=='FORBIDDEN')throw e;}
      }
      const head=await f.storage.readHead(teacher);
      return {access_revision:head.policy_epoch,overlay_revision:head.activity_epoch,server_time:f.examples.now,classes};
    },
    async readOverlay(a,access_revision){return {access_revision,overlay_revision:0,eligibility:[],events:[]};},
    readHistory:(a,assignment_id,version)=>f.storage.readAuthorizedViewState(a,{assignment_id,version})
  };
  f.actors=fixtureActors;return f;
}
async function command(f,id='event:one'){
  const policy=await f.storage.readAuthorizedViewState(student,{class_id:f.examples.course.id});
  return {client_event_id:id,class_id:f.examples.course.id,assignment_id:f.examples.assignment.id,version:1,definition_revision:f.examples.assignment.definition_revision,kind:'submitted',expected_policy_revision:policy.policy_revision};
}
function edit(f,revision){const w=structuredClone(f.ws);w.revision=revision;w.classes[0].title+=' '+revision;w.classes[0].revision=revision;return w;}

test('SQLite structure: composite activity FK, explicit immutability, isolated binding',async()=>{
  const f=await fixture(sqlite);
  assert.throws(()=>createClassesDataStorage({DB:f.db}),/CLASSES_DATA_DB/);
  const c=await command(f);await f.storage.acceptActivity(student,c);
  await assert.rejects(run(f.db,"UPDATE assignment_versions SET group_id='other' WHERE teacher_id=?",teacher.id),/immutable definition/);
  await assert.rejects(run(f.db,'DELETE FROM activity WHERE teacher_id=?',teacher.id),/immutable activity/);
  const wrong={...c,client_event_id:'wrong',class_id:f.examples.archived.id};
  const p=await f.storage.readAuthorizedViewState(student,{class_id:wrong.class_id});wrong.expected_policy_revision=p.policy_revision;
  await assert.rejects(f.storage.acceptActivity(student,wrong),{code:'STATE_CHANGED'});
  assert.equal((await one(f.db,'SELECT COUNT(*) AS n FROM activity')).n,1);
});
runProviderContractSuite('SQLite D1-shaped storage',()=>fixture(sqlite));
runProviderContractSuite('Miniflare isolated D1 storage',()=>fixture(miniflare));

for(const [name,provider] of [['SQLite',sqlite],['Miniflare',miniflare]]){
  test(name+': multichunk classes and archives, staged roster > batch budget, pinned old head',async()=>{
    const f=await fixture(provider,{large:true}),s=f.storage;
    const original=await s.readRoot(teacher),before=await s.readHead(teacher);
    const oldClass=await one(f.db,'SELECT document_id FROM active_classes WHERE teacher_id=? AND class_id=?',teacher.id,f.examples.course.id);
    const archiveClass=await one(f.db,'SELECT document_id FROM active_classes WHERE teacher_id=? AND class_id=?',teacher.id,f.examples.archived.id);
    for(const [doc,expected] of [[oldClass.document_id,f.ws.classes[0]],[archiveClass.document_id,f.archive[0]]]){
      const descriptor=await s.readDescriptor(teacher,doc);
      assert.ok(descriptor.chunks.length>1);
      assert.deepEqual(JSON.parse(await readUtf8(await s.readDocument(teacher,descriptor))),expected);
    }
    const plan=await stage(f,edit(f,2),f.archive,'large:next');
    assert.deepEqual(await s.readHead(teacher),before);
    const staged=await one(f.db,'SELECT COUNT(*) AS n FROM version_rosters r JOIN class_states c USING(teacher_id,class_generation_id) WHERE c.candidate_id=?',plan.candidate_id);
    assert.ok(staged.n>50);
    const receipt=await s.commitPlan(teacher,plan);
    assert.equal(receipt.committed_revision,2);
    assert.deepEqual(await s.readRoot(teacher,original.generation_id),original);
    const oldDescriptor=await joinDescriptor(original,p=>s.readPage(teacher,original.doc_id,p));
    assert.ok(JSON.parse(await readUtf8(await s.readDocument(teacher,oldDescriptor))));
    assert.equal((await s.readArchiveCatalog(teacher,original.generation_id)).records[0].id,f.examples.archived.id);
    const next=await stage(f,edit(f,3),f.archive,'large:third');
    assert.equal((await s.commitPlan(teacher,next)).committed_revision,3);
    assert.deepEqual(await s.commitPlan(teacher,plan),receipt);
  });
  test(name+': every statement failure rolls back head, receipt and candidate',async()=>{
    const f=await fixture(provider),s=f.storage,before=await s.readHead(teacher);
    const plan=await stage(f,edit(f,2),f.archive,'rollback');
    for(let at=0;at<=6;at++){
      f.injectFailureAt(at);
      const result=await s.commitPlan(teacher,plan);
      assert.equal(result.code,'STATE_CHANGED');
      assert.deepEqual(await s.readHead(teacher),before);
      assert.equal((await s.readSave(teacher,plan.save_id)).state,'staging');
      assert.equal((await one(f.db,'SELECT state FROM generation_candidates WHERE candidate_id=?',plan.candidate_id)).state,'sealed');
    }
    assert.equal((await s.commitPlan(teacher,plan)).committed_revision,2);
  });
  test(name+': activity, membership, clock and cleanup fences',async()=>{
    const f=await fixture(provider),s=f.storage;
    const stale=await stage(f,edit(f,2),f.archive,'stale:activity');
    const event=await command(f);const a=await s.acceptActivity(student,event);
    assert.deepEqual(await s.acceptActivity(student,event),a);
    assert.equal((await s.commitPlan(teacher,stale)).code,'STATE_CHANGED');
    const membership=await stage(f,edit(f,2),f.archive,'stale:membership');
    const state=await s.readAuthorizedViewState(student,{class_id:event.class_id});
    await s.changeMembership(admin,{client_operation_id:'revoke',class_id:event.class_id,student_id:student.id,active:false,expected_policy_revision:state.policy_revision});
    assert.equal((await s.commitPlan(teacher,membership)).code,'STATE_CHANGED');
    await assert.rejects(s.readDescriptor(student,state.descriptor.doc_id),{code:'FORBIDDEN'});
    assert.equal((await s.readAuthorizedViewState(student,{assignment_id:event.assignment_id,version:1})).history[0].event_id,a.event_id);
    const clock=await stage(f,edit(f,2),f.archive,'stale:clock',{fences:{valid_until:f.examples.now+1}});
    await s.advanceClock(admin,f.examples.now+1);
    assert.equal((await s.commitPlan(teacher,clock)).code,'STATE_CHANGED');
    const expired=await stage(f,edit(f,2),f.archive,'cleanup');
    await s.advanceClock(admin,f.examples.now+86400002);
    const [result]=await Promise.all([s.commitPlan(teacher,expired),s.abandonExpired(admin)]);
    // Clock mutation independently fences this plan. No partial publication.
    assert.equal(result.code,'STATE_CHANGED');assert.equal((await s.readHead(teacher)).revision,1);
    assert.equal(await s.readSave(teacher,expired.save_id),null);
  });
  test(name+': concurrent same-save finalization returns one original receipt',async()=>{
    const f=await fixture(provider),s=f.storage;
    const plan=await stage(f,edit(f,2),f.archive,'race');
    const [a,b]=await Promise.all([s.commitPlan(teacher,plan),s.commitPlan(teacher,plan)]);
    assert.deepEqual(a,b);assert.equal(a.committed_revision,2);
    assert.equal((await one(f.db,'SELECT COUNT(*) AS n FROM save_receipts WHERE save_id=?',plan.save_id)).n,1);
  });
}
test('chunk bounds, tampered gzip, raw identity retries',async()=>{
  const f=await fixture(sqlite),s=f.storage;
  const encoded=await encodeDocument(new TextEncoder().encode('{"a":"hello"}'),{teacher_id:teacher.id,doc_id:'test:doc',kind:'manifest'});
  for await(const ch of encoded.chunks){
    const first=await s.stageChunk(teacher,'chunks',ch);
    const bad={...ch,gzip:ch.gzip.slice()};bad.gzip[bad.gzip.length-1]^=1;
    await assert.rejects(s.stageChunk(teacher,'chunks',bad),{code:'INVALID_DOCUMENT'});
    await assert.rejects(s.stageChunk(teacher,'chunks',{...ch,descriptor:{...ch.descriptor,raw_bytes:1000001}}),{code:'CHUNK_TOO_LARGE'});
    await assert.rejects(s.stageChunk(teacher,'chunks',{...ch,descriptor:{...ch.descriptor,gzip_bytes:1800000}}),{code:'CHUNK_TOO_LARGE'});
    assert.deepEqual(await s.stageChunk(teacher,'chunks',ch),first);
  }
});

test('cleanup versus commit competes by candidate state without a clock change',async()=>{
  const f=await fixture(miniflare),s=f.storage;
  const plan=await stage(f,edit(f,2),f.archive,'cleanup:race');
  await run(f.db,'UPDATE save_staging SET expires_at=created_at WHERE teacher_id=? AND save_id=?',teacher.id,plan.save_id);
  const [result]=await Promise.all([s.commitPlan(teacher,plan),s.abandonExpired(admin)]);
  const state=await one(f.db,'SELECT state FROM generation_candidates WHERE candidate_id=?',plan.candidate_id);
  if(state.state==='committed'){
    assert.equal(result.committed_revision,2);
    assert.deepEqual(await s.readSave(teacher,plan.save_id),result);
  }else{
    assert.equal(state.state,'abandoned');assert.equal(result.code,'STATE_CHANGED');
    assert.equal((await s.readHead(teacher)).revision,1);assert.equal(await s.readSave(teacher,plan.save_id),null);
  }
});
