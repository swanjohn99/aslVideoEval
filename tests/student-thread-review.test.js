import test from 'node:test';
import assert from 'node:assert/strict';
import {groupStudentReviews,reviewCounts,reviewCountLabel} from '../web/student-thread-review.js';
test('private review groups use student IDs, chronological tiles and pending-first order',()=>{
  const comments=[
    {id:'b',author_id:'a',author_name:'Same',created_at:20},
    {id:'a',author_id:'a',author_name:'Same',created_at:10},
    {id:'c',author_id:'b',author_name:'Same',created_at:50},
    {id:'d',author_id:'c',created_at:70,status:'draft'},
    {id:'t',author_id:'teacher',is_teacher:true,created_at:100}
  ];
  const groups=groupStudentReviews(comments,[{student_id:'b',student_revision:2,reviewed_at:123}]);
  assert.deepEqual(groups.map(g=>g.student_id),['a','b']);
  assert.deepEqual(groups[0].items.map(c=>c.id),['a','b']);
  assert.deepEqual(reviewCounts(groups),{remaining:1,reviewed:1,unknown:0});
  assert.equal(reviewCountLabel(reviewCounts(groups)),'1 remaining');
  assert.equal(reviewCountLabel({remaining:0,reviewed:1,unknown:1}),'Review count pending refresh');
});
