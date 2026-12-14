import test from 'node:test';
import assert from 'node:assert/strict';
import {publishTeacherVideoComment,commentRetryable} from '../web/comment-sync.js';
const job=(target={},record={})=>({outcome:{committed_receipt:{asset_id:'video-1'}},commentPublication:{
  target:{id:'assignment-A',class_id:'class-A',is_assignment:true,...target},
  record:{commentId:'comment-1',requestId:'request-1',createdAt:123,body:'feedback',...record}
}});
test('discussion publication targets captured class and assignment, not current UI',async()=>{
  const calls=[];
  await publishTeacherVideoComment({job:job({locked:true}),request:async(path,options)=>{
    calls.push([path,options]);return {teacher_comments:[{id:'old'}],teacher_revision:7};
  }});
  assert.match(calls[1][0],/assignment-A\/teacher-comments$/);
  const body=JSON.parse(calls[1][1].body);
  assert.equal(body.class_id,'class-A');assert.equal(body.expected_revision,7);assert.equal(body.client_request_id,'request-1');
  assert.deepEqual(body.comments.map(x=>x.id),['old','comment-1']);
  assert.equal(body.comments[1].asset_id,'video-1');
});
test('lost acknowledgement does not append duplicate',async()=>{
  let calls=0;
  await publishTeacherVideoComment({job:job({locked:true}),request:async()=>{calls++;return {teacher_comments:[{id:'comment-1'}]};}});
  assert.equal(calls,1);
});
test('study material appends under class store lock rather than replacing comments',async()=>{
  let args;
  await publishTeacherVideoComment({job:job(),request:async()=>({student_threads:[]}),
    teacherStore:{saveItemContent:async(...a)=>{args=a;return {status:'saved',item:{id:'assignment-A'}};}}});
  assert.equal(args[0],'class-A');assert.equal(args[1],'assignment-A');assert.equal(args[2].appendComment.id,'comment-1');
});
test('reply retains original student and timestamp',async()=>{
  const calls=[];
  await publishTeacherVideoComment({job:job({locked:true},{timestamp:4,replyTarget:{student_id:'student-A',comment_id:'student-comment'}}),
    request:async(path,options)=>{calls.push([path,options]);return {student_threads:[{student_id:'student-A',teacher_revision:5,comments:[{id:'student-comment'}],teacher_replies:[]}]};}});
  assert.match(calls[1][0],/student-A\/replies$/);
  const b=JSON.parse(calls[1][1].body);assert.equal(b.expected_teacher_revision,5);
  assert.equal(b.replies[0].target_comment_id,'student-comment');assert.equal(b.replies[0].timestamp,4);
});
test('permanent errors stop automatic retry',()=>{
  assert.equal(commentRetryable({status:401}),false);assert.equal(commentRetryable({code:'WORKSPACE_CHANGED'}),false);assert.equal(commentRetryable({status:503}),true);
});

test('explicit independent teacher comment does not modify an unlocked assignment definition',async()=>{
  const calls=[];
  await publishTeacherVideoComment({job:job({}, {instruction:false}), request:async(path,options)=>{
    calls.push([path,options]);return {student_threads:[],teacher_comments:[],teacher_revision:1};
  },teacherStore:{saveItemContent:async()=>{throw Error('must not modify definition');}}});
  assert.match(calls[1][0],/teacher-comments$/);
  assert.equal(JSON.parse(calls[1][1].body).comments[0].instruction,false);
});
test('queued instructions update assignments after students start',async()=>{
  let saved;
  await publishTeacherVideoComment({job:job({student_started:true},{instruction:true}),
    request:async()=>({student_threads:[{comments:[{body:'Student reply'}]}]}),
    teacherStore:{saveItemContent:async(...args)=>{saved=args;return {status:'saved'};}}});
  assert.equal(saved[1],'assignment-A');
  assert.equal(saved[2].appendComment.asset_id,'video-1');
});
