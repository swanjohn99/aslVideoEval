import test from 'node:test';
import assert from 'node:assert/strict';
import {createExamples,createMemoryStorage,createMemoryViews,fixtureActors,candidateClasses} from '../../helpers/classes-data-contracts.js';
import {requestHash} from '../../../shared/classes-data/contracts.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';
import {createTeacherSave} from '../../../cloudflare/classes-data/save/index.js';
const teacher=fixtureActors.teacher,student=fixtureActors.student;
async function harness(){
  const e=await createExamples(),storage=await createMemoryStorage({examples:e}),views=createMemoryViews(storage);
  let staged=structuredClone(e.workspace),reads=0;
  const save=createTeacherSave({storage,views,readSubmittedSnapshot:async()=>{reads++;const {classes,...metadata}=staged;return {metadata,classes:candidateClasses({classes})};}});
  const request=async(id,base=1,reviewed=null)=>{
    const head=await storage.readHead(teacher);
    const r={protocol_version:1,save_id:id,base_revision:base,reviewed_revision:reviewed,root_descriptor:await storage.readRoot(teacher,head.generation_id),actions:[],request_hash:'0'.repeat(64)};
    r.request_hash=await requestHash(r);return r;
  };
  const edit=(fn)=>fn(staged);
  const event=(id='event:one',policy=0)=>({client_event_id:id,class_id:e.course.id,assignment_id:e.assignment.id,version:1,definition_revision:e.assignment.definition_revision,kind:'submitted',expected_policy_revision:policy});
  return {e,storage,save,request,edit,event,reads:()=>reads};
}
test('no-op receipt replay before reading staged bytes, including after a newer save',async()=>{
  const h=await harness(),first=await h.request('save:one');
  const receipt=await h.save.save(teacher,first);
  assert.equal(receipt.committed_revision,1);
  h.edit(w=>w.classes[0].title='Changed');
  assert.equal((await h.save.save(teacher,await h.request('save:two'))).committed_revision,2);
  const reads=h.reads();
  assert.deepEqual(await h.save.save(teacher,first),receipt);
  assert.equal(h.reads(),reads);
  const reused={...first,base_revision:2};reused.request_hash=await requestHash(reused);
  await assert.rejects(h.save.save(teacher,reused),{code:'SAVE_ID_REUSED'});
});
test('reviewed revision is exact, even if base still matches',async()=>{
  const h=await harness(),r=await h.request('save:one',1,0);
  const conflict=await h.save.save(teacher,r);
  assert.equal(conflict.code,'WORKSPACE_CHANGED');
  assert.equal(conflict.current_revision,1);
  assert.equal(h.reads(),0);
});
test('activity accepted first protects version and replay returns original event',async()=>{
  const h=await harness(),command=h.event();
  const accepted=await h.save.acceptActivity(student,command);
  assert.deepEqual(await h.save.acceptActivity(student,command),accepted);
  h.edit(w=>{w.classes[0].units[0].items[1].description={type:'doc',content:[]};});
  // Client definition hash is part of the verified submitted record.
  h.edit(w=>{const i=w.classes[0].units[0].items[1];i.definition_revision='0'.repeat(64);});
  // Set actual hash before submission.
  const desc={...h.e.assignment,description:{type:'doc',content:[]}};
  const hash=await definitionRevision(desc);
  h.edit(w=>w.classes[0].units[0].items[1].definition_revision=hash);
  const receipt=await h.save.save(teacher,await h.request('save:one'));
  assert.equal(receipt.committed_revision,2);
  const items=h.storage.inspect().workspace.classes[0].units[0].items;
  assert.equal(items[1].definition_revision,h.e.assignment.definition_revision);
  assert.equal(items[2].publication_state,'draft');
  await assert.rejects(h.save.acceptActivity(fixtureActors.other,h.event('event:other',1)),{code:'STATE_CHANGED'});
});
test('teacher edit first rejects stale definition even with current policy revision',async()=>{
  const h=await harness(),desc={...h.e.assignment,description:{type:'doc',content:[]}};
  desc.definition_revision=await definitionRevision(desc);
  h.edit(w=>w.classes[0].units[0].items[1]=desc);
  await h.save.save(teacher,await h.request('save:one'));
  await assert.rejects(h.save.acceptActivity(student,h.event('event:old',1)),{code:'STATE_CHANGED'});
  const result=await h.save.acceptActivity(student,{...h.event('event:new',1),definition_revision:desc.definition_revision});
  assert.equal(result.definition_revision,desc.definition_revision);
});
