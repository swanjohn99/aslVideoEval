import test from 'node:test';
import assert from 'node:assert/strict';
import {createExamples,createMemoryStorage,createMemoryViews,fixtureActors,candidateClasses} from '../../helpers/classes-data-contracts.js';
import {requestHash} from '../../../shared/classes-data/contracts.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';
import {createTeacherSave} from '../../../cloudflare/classes-data/save/index.js';
const teacher=fixtureActors.teacher,student=fixtureActors.student;
async function harness(options={}){
  const e=await createExamples(),storage=await createMemoryStorage({examples:e}),views=createMemoryViews(storage);
  let staged=structuredClone(e.workspace),reads=0;
  const save=createTeacherSave({storage,views,...options,readSubmittedSnapshot:async()=>{reads++;const {classes,...metadata}=staged;return {metadata,classes:candidateClasses({classes})};}});
  const request=async(id,base=1,reviewed=null,actions=[])=>{
    const head=await storage.readHead(teacher);
    const r={protocol_version:1,save_id:id,base_revision:base,reviewed_revision:reviewed,root_descriptor:await storage.readRoot(teacher,head.generation_id),actions,request_hash:'0'.repeat(64)};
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

test('archive reconciliation advances head and leaves dirty draft unapplied',async()=>{
  const e=await createExamples();e.workspace.classes[0].ends_at=e.now+1000;
  const storage=await createMemoryStorage({examples:e}),views=createMemoryViews(storage);
  const draft=structuredClone(e.workspace);draft.classes[0].title='Unsaved local edit';
  const save=createTeacherSave({storage,views,readSubmittedSnapshot:async()=>{
    const {classes,...metadata}=draft;return {metadata,classes:candidateClasses({classes})};
  }});
  const head=await storage.readHead(teacher),root=await storage.readRoot(teacher,head.generation_id);
  const request={protocol_version:1,save_id:'save:archive',base_revision:head.revision,reviewed_revision:null,
    root_descriptor:root,actions:[],request_hash:'0'.repeat(64)};
  request.request_hash=await requestHash(request);
  await storage.advanceClock(fixtureActors.admin,e.now+1000);
  const response=await save.save(teacher,request);
  assert.equal(response.code,'WORKSPACE_CHANGED');
  const current=storage.inspect();
  assert.equal(current.head.revision,2);
  assert.equal(current.workspace.classes.length,0);
  assert.equal(current.archived.find(c=>c.id===e.course.id).title,e.course.title);
});
test('simultaneous different saves from one base cannot both commit',async()=>{
  const h=await harness();h.edit(w=>w.classes[0].title='Updated');
  const a=await h.request('save:a'),b=await h.request('save:b');
  const results=await Promise.all([h.save.save(teacher,a),h.save.save(teacher,b)]);
  assert.equal(results.filter(x=>x.committed_revision===2).length,1);
  assert.equal(results.filter(x=>x.code==='WORKSPACE_CHANGED').length,1);
});
test('membership revocation and exact cutoff reject new events',async()=>{
  const h=await harness();
  await h.storage.changeMembership(fixtureActors.admin,{client_operation_id:'membership:one',class_id:h.e.course.id,student_id:student.id,active:false,expected_policy_revision:0});
  await assert.rejects(h.save.acceptActivity(student,h.event('event:revoked',1)),{code:'FORBIDDEN'});
  await h.storage.advanceClock(fixtureActors.admin,h.e.assignment.closes_at);
  await assert.rejects(h.save.acceptActivity(fixtureActors.other,h.event('event:cutoff',1)),{code:'STATE_CHANGED'});
});

// A held provider call is a deterministic interleaving, with no timer or
// scheduler assumption. Each race begins with zero accepted activity.
function pauseOnce(provider,name,after=false){
  const original=provider[name].bind(provider);
  let entered,release,used=false;
  const reached=new Promise(resolve=>entered=resolve),held=new Promise(resolve=>release=resolve);
  provider[name]=async(...args)=>{
    if(used)return original(...args);
    used=true;
    const value=after?await original(...args):undefined;
    entered();await held;
    return after?value:original(...args);
  };
  return {reached,release};
}

for(const [label,method,after] of [
  ['before fence capture','readPlanningState',false],
  ['after activity read','readPlanningState',true],
  ['after sealing','sealCandidate',true],
  ['just before publication','commitPlan',false]
])test(`first participation ${label} is preserved by the frozen save`,async()=>{
  const h=await harness();
  const item={...h.e.assignment,description:{type:'doc',content:[]}};
  item.definition_revision=await definitionRevision(item);
  h.edit(w=>w.classes[0].units[0].items[1]=item);
  const r=await h.request('save:race'),barrier=pauseOnce(h.storage,method,after);
  const pending=h.save.save(teacher,r);
  await barrier.reached;
  try{await h.save.acceptActivity(student,h.event());}finally{barrier.release();}
  const receipt=await pending;
  assert.equal(receipt.save_id,r.save_id);
  assert.equal(receipt.request_hash,r.request_hash);
  const items=h.storage.inspect().workspace.classes[0].units[0].items;
  assert.equal(items[1].definition_revision,h.e.assignment.definition_revision);
  assert.equal(items[2].publication_state,'draft');
  assert.deepEqual(items[2].submission_student_ids,[fixtureActors.other.id]);
  assert.equal(h.reads(),1);
});

test('duplicate simultaneous finalizations return the same receipt',async()=>{
  const h=await harness();h.edit(w=>w.classes[0].title='Once');
  const r=await h.request('save:duplicate');
  const [a,b]=await Promise.all([h.save.save(teacher,r),h.save.save(teacher,r)]);
  assert.deepEqual(a,b);
  assert.equal(h.storage.inspect().head.revision,2);
});

test('lost response resolves the original receipt before a newer save',async()=>{
  const h=await harness();h.edit(w=>w.classes[0].title='First');
  const first=await h.request('save:lost'),commit=h.storage.commitPlan.bind(h.storage);
  let dropped=false;
  h.storage.commitPlan=async(...args)=>{
    const receipt=await commit(...args);
    if(!dropped){dropped=true;throw new Error('Response lost after publication');}
    return receipt;
  };
  const receipt=await h.save.save(teacher,first);
  h.edit(w=>w.classes[0].title='Second');
  await h.save.save(teacher,await h.request('save:newer',2));
  assert.deepEqual(await h.save.resolveSave(teacher,first),receipt);
  assert.deepEqual(await h.save.save(teacher,first),receipt);
  assert.equal(h.storage.inspect().head.revision,3);
});

test('three policy conflicts exhaust the retry budget without publication',async()=>{
  const h=await harness();h.edit(w=>w.classes[0].title='Uncommitted');
  const commit=h.storage.commitPlan.bind(h.storage);
  let count=0;
  h.storage.commitPlan=async(...args)=>{
    await h.storage.changeMembership(fixtureActors.admin,{client_operation_id:`membership:race:${count}`,
      class_id:h.e.course.id,student_id:student.id,active:count%2===1,expected_policy_revision:count});
    count++;
    return commit(...args);
  };
  const result=await h.save.save(teacher,await h.request('save:bounded'));
  assert.equal(result.code,'STATE_CHANGED');
  assert.equal(count,3);
  assert.equal(h.storage.inspect().head.revision,1);
});

test('class ending during preparation archives before applying the dirty draft',async()=>{
  const h=await harness();
  h.edit(w=>w.classes[0].ends_at=h.e.now+1000);
  await h.save.save(teacher,await h.request('save:end'));
  h.edit(w=>w.classes[0].title='Dirty draft');
  const r=await h.request('save:ending',2),barrier=pauseOnce(h.storage,'commitPlan');
  const pending=h.save.save(teacher,r);
  await barrier.reached;
  try{await h.storage.advanceClock(fixtureActors.admin,h.e.now+1000);}finally{barrier.release();}
  assert.equal((await pending).code,'WORKSPACE_CHANGED');
  const current=h.storage.inspect();
  assert.equal(current.head.revision,3);
  assert.equal(current.workspace.classes.length,0);
  assert.equal(current.archived.find(c=>c.id===h.e.course.id).title,h.e.course.title);
});

test('a third save invalidates a manually reviewed comparison',async()=>{
  const h=await harness();h.edit(w=>w.classes[0].title='Second');
  await h.save.save(teacher,await h.request('save:second'));
  const reviewed=await h.request('save:reviewed',1,2);
  h.edit(w=>w.classes[0].title='Third');
  await h.save.save(teacher,await h.request('save:third',2));
  const result=await h.save.save(teacher,reviewed);
  assert.equal(result.code,'WORKSPACE_CHANGED');
  assert.equal(result.current_revision,3);
});

test('large reconciliation results are staged before candidate inspection and sealing',async()=>{
  const e=await createExamples();
  const assignments=Array.from({length:40},(_,n)=>({...structuredClone(e.assignment),
    id:`assignment:${n}:`+'a'.repeat(220),group_id:`group:${n}`}));
  e.course.units[0].items=assignments;
  const storage=await createMemoryStorage({examples:e}),views=createMemoryViews(storage);
  for(let n=0;n<assignments.length;n++)await storage.acceptActivity(student,{
    client_event_id:`event:${n}`,class_id:e.course.id,assignment_id:assignments[n].id,
    version:1,definition_revision:assignments[n].definition_revision,kind:'submitted',expected_policy_revision:0
  });
  const draft=structuredClone(e.workspace),order=[];
  for(const item of draft.classes[0].units[0].items){
    item.description={type:'doc',content:[]};item.definition_revision=await definitionRevision(item);
  }
  const seal=storage.sealCandidate.bind(storage);
  storage.sealCandidate=async(...args)=>{order.push('seal');return seal(...args);};
  const save=createTeacherSave({storage,views,
    readSubmittedSnapshot:async()=>{const {classes,...metadata}=draft;return {metadata,classes:candidateClasses({classes})};},
    // This spy proves ordering, not persistence of reconciliation documents.
    stageReconciliations:async(a,candidate,records)=>{
      assert.equal(records[0].entity_ids.length,40);order.push('results');
      return {result_descriptor:{...(await storage.readCandidate(a,candidate)).root,kind:'reconciliations'}};
    },
    candidateInfo:async(...args)=>{order.push('inspect');return storage.readCandidate(...args);}
  });
  const head=await storage.readHead(teacher),root=await storage.readRoot(teacher,head.generation_id);
  const request={protocol_version:1,save_id:'save:large-results',base_revision:1,reviewed_revision:null,root_descriptor:root,actions:[],request_hash:'0'.repeat(64)};
  request.request_hash=await requestHash(request);
  const result=await save.save(teacher,request);
  assert.equal(result.committed_revision,2);
  assert.ok(result.reconciliations.result_descriptor);
  assert.deepEqual(order,['results','inspect','seal']);
});

test('planning-state conflicts retry without inventing a new save ID',async()=>{
  const h=await harness(),read=h.storage.readPlanningState.bind(h.storage);
  let count=0;
  h.storage.readPlanningState=async(...args)=>{
    if(count++===0)throw Object.assign(new Error('Changed during preparation'),{code:'STATE_CHANGED'});
    return read(...args);
  };
  const request=await h.request('save:planning-retry');
  const result=await h.save.save(teacher,request);
  assert.equal(count,2);
  assert.equal(result.save_id,request.save_id);
});
