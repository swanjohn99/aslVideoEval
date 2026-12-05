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
