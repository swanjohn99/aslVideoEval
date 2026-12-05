import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedProvider} from '../../../shared/classes-data/contracts.js';
import {readUtf8,joinDescriptor,encodeDocument} from '../../../shared/classes-data/codec.js';
import {createExamples,createMemoryStorage,createMemoryViews,fixtureActors} from '../../helpers/classes-data-contracts.js';

// PR 2 and PR 5 can import this suite, injecting their isolated provider
// factories. The harness supplies the same seed logical identities and time.
// It must have an independently fresh state for every invocation.
export function runProviderContractSuite(name,makeHarness){
  test(name+': owner head, pinned descriptor pages and unauthorized read',async()=>{
    const {storage:raw,actors:{teacher,student}}=await makeHarness();
    const storage=checkedProvider(raw,'storage');
    const head=await storage.readHead(teacher),root=await storage.readRoot(teacher,head.generation_id);
    assert.equal(root.doc_id,head.manifest_root_id);
    const d=await joinDescriptor(root,ref=>storage.readPage(teacher,root.doc_id,ref));
    assert.equal(d.raw_sha256,root.raw_sha256);
    assert.ok(JSON.parse(await readUtf8(await storage.readDocument(teacher,d))));
    await assert.rejects(storage.readDescriptor(student,d.doc_id),{code:'FORBIDDEN'});
    await assert.rejects(storage.readHead(student),{code:'FORBIDDEN'});
  });
  test(name+': staged immutable chunks do not advance the head',async()=>{
    const {storage:raw,actors:{teacher}}=await makeHarness(),storage=checkedProvider(raw,'storage');
    const before=await storage.readHead(teacher);
    const enc=await encodeDocument(new TextEncoder().encode('{"example":1}'),{teacher_id:teacher.id,doc_id:'contract:example',kind:'manifest'});
    for await(const chunk of enc.chunks){
      const receipt=await storage.stageChunk(teacher,'contract:stage',chunk);
      assert.equal(receipt.raw_sha256,chunk.descriptor.raw_sha256);
      assert.deepEqual(await storage.stageChunk(teacher,'contract:stage',chunk),receipt);
    }
    assert.deepEqual(await storage.readHead(teacher),before);
    assert.equal((await storage.readSave(teacher,'contract:stage')).state,'staging');
  });
  test(name+': shared descriptor authorization and personal history after revocation',async()=>{
    const {storage:raw,views:rawViews,examples:e,actors:{teacher,student,other,admin}}=await makeHarness();
    const storage=checkedProvider(raw,'storage'),views=checkedProvider(rawViews,'views');
    const manifest=await views.readStudentManifest(student);
    const selected=manifest.classes.find(c=>c.class_id===e.course.id);
    const otherManifest=await views.readStudentManifest(other);
    assert.deepEqual(otherManifest.classes.find(c=>c.class_id===e.course.id).descriptor,selected.descriptor);
    const view=JSON.parse(await readUtf8(await storage.readDocument(student,await storage.readDescriptor(student,selected.descriptor.doc_id))));
    assert.equal(view.units.some(u=>u.id==='unit:draft'),false);
    const policy=await storage.readAuthorizedViewState(student,{class_id:e.course.id});
    const command={client_event_id:'contract:event',class_id:e.course.id,assignment_id:e.assignment.id,version:e.assignment.version,
      definition_revision:e.assignment.definition_revision,kind:'submitted',expected_policy_revision:policy.policy_revision};
    const accepted=await storage.acceptActivity(student,command);
    assert.deepEqual(await storage.acceptActivity(student,command),accepted);
    await assert.rejects(storage.acceptActivity(student,{...command,client_event_id:'contract:stale',definition_revision:'0'.repeat(64)}),{code:'STATE_CHANGED'});
    const membership={client_operation_id:'contract:revoke',class_id:e.course.id,student_id:student.id,active:false,expected_policy_revision:policy.policy_revision};
    const changed=await storage.changeMembership(admin,membership);
    assert.deepEqual(await storage.changeMembership(admin,membership),changed);
    await assert.rejects(storage.readDescriptor(student,selected.descriptor.doc_id),{code:'FORBIDDEN'});
    const history=await views.readHistory(student,e.assignment.id,e.assignment.version);
    assert.ok(history.history.some(h=>h.event_id===accepted.event_id));
    await assert.rejects(views.readHistory(other,e.assignment.id,e.assignment.version),{code:'FORBIDDEN'});
    assert.ok((await storage.readHead(teacher)).activity_epoch>=accepted.activity_epoch);
  });
  test(name+': preference revisions isolate students and reject stale updates',async()=>{
    const {storage:raw,examples:e,actors:{student,other}}=await makeHarness(),storage=checkedProvider(raw,'storage');
    const prev=await storage.readAuthorizedViewState(student,{class_id:e.course.id});
    const next=await storage.commitStudentPreferences(student,{expected_preference_revision:prev.preference_revision,values:{favorites:[e.course.id]}});
    assert.equal(next.preference_revision,prev.preference_revision+1);
    await assert.rejects(storage.commitStudentPreferences(student,{expected_preference_revision:prev.preference_revision,values:{}}),{code:'STATE_CHANGED'});
    const otherState=await storage.readAuthorizedViewState(other,{class_id:e.course.id});
    assert.deepEqual(otherState.values,{});
  });
}
runProviderContractSuite('memory providers',async()=>{
  const examples=await createExamples(),storage=await createMemoryStorage({examples});
  return {storage,views:createMemoryViews(storage),examples,actors:fixtureActors};
});
