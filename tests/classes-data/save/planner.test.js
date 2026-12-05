import test from 'node:test';
import assert from 'node:assert/strict';
import {createExamples,fixtureActors} from '../../helpers/classes-data-contracts.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';
import {reconcileClass} from '../../../cloudflare/classes-data/save/planner.js';
const clone=structuredClone;
function event(e,kind='submitted',student=fixtureActors.student.id){
  return {student_id:student,command:{class_id:e.course.id,assignment_id:e.assignment.id,version:1,definition_revision:e.assignment.definition_revision,kind}};
}
const state=(e,activity=[])=>({clock:{now:e.now},activity});
test('protected instructional edit retains original and produces deterministic draft replacement',async()=>{
  const e=await createExamples(),next=clone(e.course);
  next.units[0].items[1].description={type:'doc',content:[]};
  next.units[0].items[1].definition_revision=await definitionRevision(next.units[0].items[1]);
  const args=[e.course,next,state(e,[event(e)]),'save:one'];
  const a=await reconcileClass(...args),b=await reconcileClass(...args);
  assert.deepEqual(a,b);
  const [,original,replacement]=a.course.units[0].items;
  assert.equal(original.definition_revision,e.assignment.definition_revision);
  assert.equal(original.closes_at,e.now);
  assert.deepEqual(original.submission_student_ids,[fixtureActors.student.id]);
  assert.deepEqual(replacement.submission_student_ids,[fixtureActors.other.id]);
  assert.equal(replacement.publication_state,'draft');
  assert.equal(replacement.predecessor_id,original.id);
  assert.equal(replacement.version,2);
  assert.equal(a.course.revision,e.course.revision+1);
});
test('started but not submitted protects original without excluding learner from replacement',async()=>{
  const e=await createExamples(),next=clone(e.course);
  next.units[0].items[1].description={type:'doc',content:[]};
  const result=await reconcileClass(e.course,next,state(e,[event(e,'started')]),'save:one');
  assert.deepEqual(result.course.units[0].items[1].submission_student_ids,[]);
  assert.deepEqual(result.course.units[0].items[2].submission_student_ids,e.assignment.submission_student_ids);
});
test('deleting parent retains original path and removes unprotected siblings',async()=>{
  const e=await createExamples();
  const result=await reconcileClass(e.course,null,state(e,[event(e)]),'save:one',[{kind:'delete',entity_id:e.course.id}]);
  assert.equal(result.course.id,e.course.id);
  assert.deepEqual(result.course.units.map(u=>u.id),[e.course.units[0].id]);
  assert.deepEqual(result.course.units[0].items,[e.assignment]);
  const next=clone(e.course);next.units[0].items.pop();
  await assert.rejects(reconcileClass(e.course,next,state(e,[event(e)]),'save:one',[{kind:'delete',entity_id:e.assignment.id}]),{code:'PROTECTED_DELETION'});
});
test('cosmetic edits retain definition and no-op retains revision',async()=>{
  const e=await createExamples();
  assert.equal((await reconcileClass(e.course,e.course,state(e),'save:one')).course.revision,e.course.revision);
  const next=clone(e.course);next.units[0].items[1].title='New title';
  const r=await reconcileClass(e.course,next,state(e,[event(e)]),'save:two');
  assert.equal(r.course.units[0].items.length,2);
  assert.equal(r.course.units[0].items[1].definition_revision,e.assignment.definition_revision);
});
test('new items draft; timezone preserves future local clock; manual cutoff remains',async()=>{
  const e=await createExamples(),old=clone(e.course);
  old.units[0].items[1].close_origin='manual_close';
  const next=clone(old);next.timezone='America/Chicago';
  next.units[0].items.push({...clone(next.units[0].items[0]),id:'lesson:new'});
  const r=await reconcileClass(old,next,state(e),'save:one');
  assert.equal(r.course.units[0].items[0].starts_at,old.units[0].items[0].starts_at+3600000);
  assert.equal(r.course.units[0].items[1].closes_at,old.units[0].items[1].closes_at);
  assert.equal(r.course.units[0].items[2].publication_state,'draft');
});
test('ended class cannot be edited and exact end is read-only',async()=>{
  const e=await createExamples(),old=clone(e.course);old.ends_at=e.now;
  const next=clone(old);next.title='Not allowed';
  await assert.rejects(reconcileClass(old,next,state(e),'save:one'),{code:'INVALID_SCHEDULE'});
});

test('publish_all publishes draft descendants and respects explicit child draft',async()=>{
  const e=await createExamples(),next=clone(e.course);
  const result=await reconcileClass(e.course,next,state(e),'save:publish',[
    {kind:'publish_all',entity_id:e.course.id},
    {kind:'draft',entity_id:e.course.units[0].items[0].id}
  ]);
  assert.equal(result.course.units[1].publication_state,'published');
  assert.equal(result.course.units[1].items[0].publication_state,'published');
  assert.equal(result.course.units[1].starts_at,e.course.units[1].starts_at);
  assert.equal(result.course.units[1].items[0].starts_at,e.course.units[1].items[0].starts_at);
  assert.equal(result.course.units[0].items[0].publication_state,'draft');
});

test('new assignments use authoritative membership, with explicit roster override',async()=>{
  const e=await createExamples(),next=clone(e.course);
  const added={...clone(e.assignment),id:'assignment:new',group_id:'group:new',submission_student_ids:['student:forged']};
  next.units[0].items.push(added);
  await assert.rejects(reconcileClass(e.course,next,state(e),'save:new'),{code:'RETRYABLE'});
  const current={...state(e),members:[fixtureActors.student.id]};
  const result=await reconcileClass(e.course,next,current,'save:new');
  assert.deepEqual(result.course.units[0].items[2].submission_student_ids,current.members);
  const override=await reconcileClass(e.course,next,current,'save:override',[
    {kind:'roster',entity_id:added.id,student_ids:[fixtureActors.other.id]}
  ]);
  assert.deepEqual(override.course.units[0].items[2].submission_student_ids,[fixtureActors.other.id]);
});

test('explicit roster can add a group submitter back to a replacement',async()=>{
  const e=await createExamples(),next=clone(e.course);
  next.units[0].items[1].description={type:'doc',content:[]};
  const result=await reconcileClass(e.course,next,state(e,[event(e)]),'save:add-back',[
    {kind:'roster',entity_id:e.assignment.id,student_ids:e.assignment.submission_student_ids}
  ]);
  assert.deepEqual(result.course.units[0].items[2].submission_student_ids,e.assignment.submission_student_ids);
});

test('clearing a scheduled due date clears the derived cutoff',async()=>{
  const e=await createExamples();
  const result=await reconcileClass(e.course,e.course,state(e),'save:due',[
    {kind:'schedule',entity_id:e.assignment.id,due_at:null}
  ]);
  assert.equal(result.course.units[0].items[1].closes_at,null);
  assert.equal(result.course.units[0].items[1].due_at,null);
});

test('publish initializes only missing starts for every node and preserves scheduled starts on republish',async()=>{
  const e=await createExamples();
  for(const kind of ['class','unit','lesson','assignment']){
    const old=clone(e.course);
    const select=c=>kind==='class'?c:kind==='unit'?c.units[0]:c.units[0].items[kind==='lesson'?0:1];
    for(const start of [null,e.now-12345,e.now+12345]){
      const base=clone(old),node=select(base);
      for(const other of [base,...base.units,...base.units.flatMap(u=>u.items)])if(other!==node)other.starts_at=null;
      node.publication_state='draft';node.starts_at=start;
      const result=await reconcileClass(base,base,state(e),'save:publish',[{kind:'publish',entity_id:node.id}]);
      assert.equal(select(result.course).starts_at,start??e.now);
      assert.equal(select(result.course).publication_state,'published');
      const draft=await reconcileClass(result.course,result.course,state(e),'save:draft',[{kind:'draft',entity_id:node.id}]);
      const again=await reconcileClass(draft.course,draft.course,{...state(e),clock:{now:e.now+500}},'save:again',[{kind:'publish',entity_id:node.id}]);
      assert.equal(select(again.course).starts_at,start??e.now);
    }
  }
});
