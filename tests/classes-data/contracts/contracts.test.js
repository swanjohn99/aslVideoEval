import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {canonicalJson,hashJson,sha256,requestHash,verifyCommitRequest,validateAction,validateErrorEnvelope,validateReceipt,validateCommitRequest,MAX_RAW_CHUNK_BYTES,logicalDescriptor,ContractError} from '../../../shared/classes-data/contracts.js';
import {StreamingSha256,encodeDocument,decodeDocument,readUtf8,verifyChunk,splitDescriptor,joinDescriptor,pageReferences} from '../../../shared/classes-data/codec.js';
import {classRecords,validateClass,validateWorkspace,definitionRevision,fixtureId,newEntityId,canParticipate} from '../../../shared/classes-data/model.js';
import {candidateClasses,createExamples,createMemoryStorage,createMemoryViews,createMemorySave,createMemoryWorkspaceStore,createMemoryClassesAdapter,fixtureActors} from '../../helpers/classes-data-contracts.js';

const bytes=s=>new TextEncoder().encode(s);
const collect=async stream=>{const out=[];for await(const item of stream)out.push(item);return out;};
const {teacher,student,other,admin}=fixtureActors;
async function makeRequest(root,save_id='save:one',base_revision=1,actions=[]){
  const request={protocol_version:1,save_id,base_revision,reviewed_revision:null,root_descriptor:root,actions};
  return {...request,request_hash:await requestHash(request)};
}
test('canonical hashes are deterministic, preserve arrays and reject lossy/deep JSON',async()=>{
  assert.equal(canonicalJson({z:1,a:[2,1]}),'{"a":[2,1],"z":1}');
  assert.equal(await hashJson({a:1,b:2}),await hashJson({b:2,a:1}));
  assert.notEqual(await hashJson([1,2]),await hashJson([2,1]));
  assert.notEqual(await hashJson({}),await hashJson({x:null}));
  let nested=null;for(let i=0;i<65;i++)nested={nested};
  for(const bad of [nested,{x:undefined},[,,],{x:NaN},JSON.parse('{"__proto__":{}}')])
    assert.throws(()=>canonicalJson(bad),{code:'INVALID_DOCUMENT'});
  const cyclic={};cyclic.self=cyclic;
  assert.throws(()=>canonicalJson(cyclic),{code:'INVALID_DOCUMENT'});
});
test('incremental SHA-256 matches independent WebCrypto including padding boundaries',async()=>{
  for(const n of [0,1,55,56,63,64,65,127,128,1025,1_000_003]){
    const raw=Uint8Array.from({length:n},(_,i)=>i%251),hasher=new StreamingSha256();
    for(let at=0;at<n;at+=31)hasher.update(raw.subarray(at,at+31));
    assert.equal(hasher.hex(),await sha256(raw),'length '+n);
  }
  assert.equal(new StreamingSha256().hex(),'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});
test('raw split may bisect a UTF-8 character; decode rejoins verified bytes',async()=>{
  const text='a'.repeat(MAX_RAW_CHUNK_BYTES-1)+'🌍 end';
  const raw=bytes(text);
  const encoded=await encodeDocument([raw.subarray(0,19),raw.subarray(19)],{teacher_id:teacher.id,doc_id:'doc:utf8',kind:'working-class'});
  assert.deepEqual(encoded.descriptor.chunks.map(c=>c.raw_bytes),[MAX_RAW_CHUNK_BYTES,7]);
  const chunks=await collect(encoded.chunks);
  assert.equal(encoded.descriptor.raw_sha256,await sha256(raw));
  assert.equal(await readUtf8(decodeDocument(encoded.descriptor,c=>chunks[c.ordinal].gzip)),text);
  await assert.rejects(collect(decodeDocument(encoded.descriptor,c=>chunks[c.ordinal].gzip,{maxRawBytes:12})),{code:'CHUNK_TOO_LARGE'});
  await assert.rejects(collect(decodeDocument({...encoded.descriptor,raw_sha256:'0'.repeat(64)},c=>chunks[c.ordinal].gzip)),{code:'INVALID_DOCUMENT'});
});
test('gzip truncation, corruption, wrong length and bounded inflation fail',async()=>{
  const enc=await encodeDocument(bytes('a'.repeat(1000)),{teacher_id:teacher.id,doc_id:'doc:bad',kind:'manifest'});
  const [chunk]=await collect(enc.chunks),{descriptor:d,gzip}=chunk;
  const truncated=gzip.slice(0,-3);
  await assert.rejects(verifyChunk({...d,gzip_bytes:truncated.length},truncated),{code:'INVALID_DOCUMENT'});
  const corrupt=gzip.slice();corrupt[corrupt.length-5]^=255;
  await assert.rejects(verifyChunk(d,corrupt),{code:'INVALID_DOCUMENT'});
  await assert.rejects(verifyChunk({...d,raw_bytes:3},gzip),{code:'INVALID_DOCUMENT'});
  await assert.rejects(verifyChunk({...d,raw_sha256:'0'.repeat(64)},gzip),{code:'INVALID_DOCUMENT'});
});
test('descriptor chains cap pages, pin generation, and hash logical metadata independent of gzip',async()=>{
  const enc=await encodeDocument(bytes('x'.repeat(260)),{teacher_id:teacher.id,doc_id:'doc:pages',kind:'catalog',chunkBytes:1});
  const {root,pages}=await splitDescriptor(enc.descriptor,'generation:pinned');
  assert.equal(root.pages.length,1);
  assert.deepEqual(pages.map(p=>p.page.chunks.length),[256,4]);
  assert.deepEqual(await joinDescriptor(root,ref=>pages[ref.ordinal].page),enc.descriptor);
  await assert.rejects(joinDescriptor(root,ref=>({...pages[ref.ordinal].page,generation_id:'other'})),{code:'INVALID_DOCUMENT'});
  const recompressed={...enc.descriptor,chunks:enc.descriptor.chunks.map(c=>({...c,gzip_bytes:c.gzip_bytes+1}))};
  const second=await splitDescriptor(recompressed,'generation:pinned');
  assert.deepEqual(second.root,root);
  assert.equal(await requestHash(await makeRequest(second.root)),await requestHash(await makeRequest(root)));
  assert.deepEqual(pageReferences(Array.from({length:257},(_,i)=>i)).map(x=>x.length),[256,1]);
  assert.deepEqual(logicalDescriptor(enc.descriptor).chunks[0].gzip_bytes,undefined);
});
test('omitted action and explicit null differ, unknown fields and malformed commands fail',async()=>{
  const storage=await createMemoryStorage(),root=await storage.readRoot(teacher);
  const absent=await makeRequest(root,'save:schedule',1,[{kind:'schedule',entity_id:'class:one'}]);
  const clear=await makeRequest(root,'save:schedule',1,[{kind:'schedule',entity_id:'class:one',ends_at:null}]);
  assert.notEqual(absent.request_hash,clear.request_hash);
  await verifyCommitRequest(clear);
  assert.throws(()=>validateAction({kind:'publish',entity_id:'class:one',ends_at:null}));
  assert.throws(()=>validateCommitRequest({...clear,teacher_id:teacher.id}));
  await assert.rejects(verifyCommitRequest({...clear,base_revision:2}),{code:'INVALID_DOCUMENT'});
});
test('error envelope does not leak owner head on forbidden and receipts are bounded',async()=>{
  const forbidden=new ContractError('FORBIDDEN','Content unavailable');
  assert.equal(forbidden.status,403);
  assert.deepEqual(validateErrorEnvelope(forbidden.toJSON()),{error:{code:'FORBIDDEN',message:'Content unavailable'}});
  assert.throws(()=>validateErrorEnvelope({error:{code:'FORBIDDEN',message:'No',current_revision:2}}));
  const s=await createMemoryStorage(),root=await s.readRoot(teacher);
  assert.throws(()=>validateReceipt({save_id:'save:x',request_hash:'a'.repeat(64),committed_revision:1,generation_id:root.generation_id,
    snapshot_root:root,reconciliations:Array.from({length:1000},(_,i)=>({code:'RETAINED',entity_ids:['entity:'+i]})),accepted_at:1}),{code:'INVALID_DOCUMENT'});
});
test('model validates workspace and streaming records, rejects duplicate identities and unknown top-level keys',async()=>{
  const {workspace,course,assignment}=await createExamples();
  assert.deepEqual(await validateWorkspace(workspace),workspace);
  assert.equal((await collect(validateClass(classRecords(course)))).length,6);
  const duplicate=structuredClone(workspace);duplicate.classes[0].units[0].items.push(assignment);
  await assert.rejects(validateWorkspace(duplicate),{code:'INVALID_DOCUMENT'});
  await assert.rejects(validateWorkspace({...workspace,student_id:'not-authority'}),{code:'INVALID_DOCUMENT'});
  const invalid=structuredClone(course);invalid.units[0].items[1].description={type:'text',text:'changed'};
  await assert.rejects(collect(validateClass(classRecords(invalid))),{code:'INVALID_DOCUMENT'});
  assert.equal(await definitionRevision({...assignment,title:'cosmetic'}),assignment.definition_revision);
  assert.notEqual(await definitionRevision({...assignment,description:'changed'}),assignment.definition_revision);
  assert.equal(fixtureId('a','b:c'),fixtureId('a','b:c'));
  assert.notEqual(fixtureId('a','b:c'),fixtureId('a:b','c'));
  assert.match(newEntityId(),/^[0-9a-f-]{36}$/);
});
test('future published body readable, draft ancestors hidden, views contain no rosters or private metadata',async()=>{
  const e=await createExamples(),storage=await createMemoryStorage({examples:e}),views=createMemoryViews(storage);
  const manifest=await views.readStudentManifest(student);
  const state=manifest.classes.find(c=>c.class_id===e.course.id);
  assert.ok(state);
  const d=await storage.readDescriptor(student,state.descriptor.doc_id);
  const view=JSON.parse(await readUtf8(await storage.readDocument(student,d)));
  assert.deepEqual(view.units.map(u=>u.id),['unit:one']);
  assert.equal(view.units[0].items[0].title,'Future lesson');
  assert.equal('submission_student_ids' in view.units[0].items[1],false);
  assert.equal('tags' in view,false);
  const before=await views.readOverlay(student,manifest.access_revision);
  assert.equal(before.eligibility[0].eligible,true);
  assert.equal(canParticipate({course:e.course,unit:e.course.units[0],item:e.assignment,membership:true,eligible:true,now:e.assignment.closes_at}),false);
});
test('identical raw gzip retries reuse the first server encoding',async()=>{
  const s=await createMemoryStorage(),raw=bytes('abc'.repeat(10000)),hash=await sha256(raw);
  const a=gzipSync(raw,{level:1}),b=gzipSync(raw,{level:9});
  assert.notEqual(a.length,b.length);
  const d={ordinal:0,chunk_id:teacher.id+':'+hash,raw_bytes:raw.length,raw_sha256:hash};
  const first=await s.stageChunk(teacher,'save:gzip',{descriptor:{...d,gzip_bytes:a.length},gzip:a});
  const retry=await s.stageChunk(teacher,'save:gzip',{descriptor:{...d,gzip_bytes:b.length},gzip:b});
  assert.deepEqual(retry,first);
});
function activityCommand(e,overrides={}){
  return {client_event_id:'event:one',class_id:e.course.id,assignment_id:e.assignment.id,version:1,
    definition_revision:e.assignment.definition_revision,kind:'submitted',expected_policy_revision:0,...overrides};
}
test('activity retries return original receipt; stale definition and revoked membership fail; own history remains',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e}),v=createMemoryViews(s);
  const command=activityCommand(e);
  const acceptance=await s.acceptActivity(student,command);
  assert.deepEqual(await s.acceptActivity(student,command),acceptance);
  assert.equal((await s.readHead(teacher)).activity_epoch,1);
  await assert.rejects(s.acceptActivity(other,activityCommand(e,{definition_revision:'0'.repeat(64)})),{code:'STATE_CHANGED'});
  const manifest=await v.readStudentManifest(student),doc=manifest.classes[0].descriptor.doc_id;
  const d=await s.readDescriptor(student,doc);
  const membership={client_operation_id:'operation:one',class_id:e.course.id,student_id:student.id,active:false,expected_policy_revision:0};
  assert.deepEqual(await s.changeMembership(admin,membership),await s.changeMembership(admin,membership));
  await assert.rejects(s.readDescriptor(student,doc),{code:'FORBIDDEN'});
  await assert.rejects(s.readDocument(student,d),{code:'FORBIDDEN'});
  assert.equal((await v.readHistory(student,e.assignment.id,1)).history[0].event_id,acceptance.event_id);
  await assert.rejects(v.readHistory(other,e.assignment.id,1),{code:'FORBIDDEN'});
});
test('save double restores protected parent path and creates deterministic replacement',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e}),p=createMemorySave();
  await s.acceptActivity(student,activityCommand(e));
  const current=await s.readPlanningState(teacher,[e.course.id]);
  const edited=structuredClone(e.course);edited.units[0].items[1].description='new';
  edited.units[0].items[1].definition_revision=await definitionRevision(edited.units[0].items[1]);
  const plan=await p.planClass(classRecords(e.course),classRecords(edited),current,'save:replacement');
  const records=Array.from(plan.records);
  const replacement=records.find(r=>r.value.predecessor_id===e.assignment.id).value;
  assert.equal(replacement.version,2);assert.equal(replacement.publication_state,'draft');
  assert.deepEqual(replacement.submission_student_ids,[other.id]);
  const pruned=await p.planClass(classRecords(e.course),classRecords({...e.course,units:[]}),current,'save:prune');
  assert.deepEqual(pruned.retained_ids,['unit:one','assignment:one']);
});
async function stage(s,e,save_id='save:commit'){
  const state=await s.readPlanningState(teacher,[e.course.id]),request=await makeRequest(state.root,save_id,state.head.revision);
  const workspace=structuredClone(s.inspect().workspace);workspace.revision++;workspace.classes[0].revision++;workspace.classes[0].title+=' edited';
  const fences={revision:state.head.revision,activity_epoch:state.head.activity_epoch,policy_epoch:state.head.policy_epoch,clock_revision:state.clock.revision};
  const {classes,...header}=workspace;
  const candidate_id=await s.stageCandidate(teacher,save_id,{request,workspace:header,fences,classes:candidateClasses(workspace,[e.archived])});
  const c=await s.readCandidate(teacher,candidate_id);
  await s.sealCandidate(teacher,candidate_id,{fences,root_hash:c.root.raw_sha256,document_count:c.document_count});
  return {save_id,candidate_id,request_hash:request.request_hash,expected_revision:state.head.revision,reconciliations:[]};
}
test('sealed candidates stay invisible until commit, replay stays pinned after a later save, fences prevent stale commits',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e});
  const original=await s.readRoot(teacher),plan=await stage(s,e);
  assert.deepEqual(await s.readRoot(teacher),original);
  const receipt=await s.commitPlan(teacher,plan);assert.equal(receipt.committed_revision,2);
  const next=await stage(s,e,'save:next');await s.commitPlan(teacher,next);
  assert.equal((await s.readHead(teacher)).revision,3);
  assert.deepEqual(await s.commitPlan(teacher,plan),receipt);
  assert.deepEqual(await s.readRoot(teacher,original.generation_id),original);
  const stale=await stage(s,e,'save:stale');await s.acceptActivity(student,activityCommand(e));
  assert.equal((await s.commitPlan(teacher,stale)).code,'STATE_CHANGED');
  assert.equal((await s.readHead(teacher)).revision,3);
  await assert.rejects(s.commitPlan(teacher,{...plan,request_hash:'0'.repeat(64)}),{code:'SAVE_ID_REUSED'});
});
test('private preferences are revisioned and isolated; archive catalog is generation pinned',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e});
  const root=await s.readRoot(teacher);
  const archive=await s.readArchiveCatalog(teacher,root.generation_id);
  assert.equal(archive.records[0].id,e.archived.id);
  const pref=await s.commitStudentPreferences(student,{expected_preference_revision:0,values:{favorites:[e.course.id]}});
  assert.equal(pref.preference_revision,1);
  assert.deepEqual((await s.readAuthorizedViewState(other,{class_id:e.course.id})).values,{});
  await assert.rejects(s.commitStudentPreferences(student,{expected_preference_revision:0,values:{}}),{code:'STATE_CHANGED'});
});
test('browser double freezes immutable save and preserves dirty work on hydrate',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e}),root=await s.readRoot(teacher);
  const store=await createMemoryWorkspaceStore('browser:one',{initial:e.workspace});
  await store.edit(w=>{w.classes[0].title='Local draft';return w;});
  assert.equal((await store.hydrate(e.workspace)).classes[0].title,'Local draft');
  const make=()=>makeRequest(root,'save:browser');
  const frozen=await store.freezeSave(make);
  assert.deepEqual(await store.freezeSave(make),frozen);
  await assert.rejects(store.edit(w=>w),{code:'STATE_CHANGED'});
  const receipt={save_id:frozen.request.save_id,request_hash:frozen.request.request_hash,committed_revision:2};
  assert.deepEqual(await store.acknowledge(receipt,null),{acknowledgment_pending:true});
  const latest={...e.workspace,revision:3};
  assert.deepEqual(await store.acknowledge(receipt,latest),{acknowledgment_pending:false});
  assert.equal(store.inspect().working.revision,3);
  const adapter=await createMemoryClassesAdapter(store,{comparison:async()=>e.workspace});
  assert.equal((await adapter.openComparison(root.generation_id)).read_only,true);
});

test('candidate streams reject duplicate scopes and interrupted input without publishing',async()=>{
  const e=await createExamples(),s=await createMemoryStorage({examples:e});
  const head=await s.readHead(teacher),root=await s.readRoot(teacher);
  const {classes,...workspace}=e.workspace;
  const fences={revision:head.revision,activity_epoch:head.activity_epoch,policy_epoch:head.policy_epoch,clock_revision:0};
  const request=await makeRequest(root,'save:stream');
  await assert.rejects(s.stageCandidate(teacher,request.save_id,{request,workspace,fences,
    classes:candidateClasses(e.workspace,[e.course])}),{code:'INVALID_DOCUMENT'});
  const broken={async *[Symbol.asyncIterator](){
    yield {scope:'working',records:classRecords(e.course)};
    throw new Error('source interrupted');
  }};
  await assert.rejects(s.stageCandidate(teacher,request.save_id,{request,workspace,fences,classes:broken}),/source interrupted/);
  assert.deepEqual(await s.readHead(teacher),head);
  assert.equal(await s.readSave(teacher,request.save_id),null);
});
