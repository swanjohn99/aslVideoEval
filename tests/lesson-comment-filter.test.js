import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionStudioDiscussion,orderDiscussionThreads} from '../web/studio-discussion-order.js';
test('teacher instruction group precedes chronological public discussion, not all teacher comments',()=>{
  const items=[{id:'student',created_at:30},{id:'teacher-comment',is_teacher:true,created_at:20},
    {id:'instruction',is_teacher:true,instruction:true,created_at:40},{id:'prompt',is_prompt:true,is_teacher:true,created_at:99},
    {id:'study',is_teacher:true,is_study_material:true,created_at:10}];
  const {instructions,discussion}=partitionStudioDiscussion(items);
  assert.deepEqual(instructions.map(x=>x.id),['prompt','study','instruction']);
  assert.deepEqual(orderDiscussionThreads(discussion).map(x=>x.id),['teacher-comment','student']);
});
test('assignment legacy teacher notes remain instructions; new discussion remains independent',()=>{
  const {instructions,discussion}=partitionStudioDiscussion([
    {id:'legacy',is_teacher:true},{id:'independent',is_teacher:true,instruction:false},
    {id:'reply',is_teacher:true,parent_comment_id:'student'},{id:'student'}],{isAssignment:true});
  assert.deepEqual(instructions.map(x=>x.id),['legacy']);
  assert.deepEqual(discussion.map(x=>x.id),['independent','reply','student']);
});
test('replies stay below their root in creation order, with one level and no discarded orphans',()=>{
  const items=[{id:'root',created_at:1},{id:'other',created_at:2},{id:'reply',parent_comment_id:'root',created_at:3},
    {id:'nested',parent_comment_id:'reply',created_at:4},{id:'orphan',parent_comment_id:'missing',created_at:5}];
  assert.deepEqual(orderDiscussionThreads(items).map(x=>x.id),['root','reply','nested','other','orphan']);
});
test('malformed cyclic links do not hide comments',()=>{
  const items=[{id:'a',parent_comment_id:'b'},{id:'b',parent_comment_id:'a'}];
  assert.deepEqual(orderDiscussionThreads(items).map(x=>x.id),['a','b']);
});
