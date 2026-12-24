import test from 'node:test';
import assert from 'node:assert/strict';
import {assignment,courseFor,fixture,gzip,now,saveCourse} from './fixture.mjs';
import {canReadCommentVideo} from '../../cloudflare/response-comment-blobs.js';

test('removed students retain only their own assignment thread and public feedback, read-only',async t=>{
  const {db,env,users,enroll,call,snapshot}=fixture(t);
  const item=await assignment();
  await saveCourse(env,courseFor(item));
  const path='/lessons/original/comments';
  const save=(user,revision)=>call('/lessons/original/student-comments',user,{method:'POST',body:{
    class_id:'course',assignment_version:item.definition_revision,expected_student_revision:revision,
    client_request_id:'save-'+user.id+revision,comments:[{id:user.id,body:user.id,timestamp:1,created_at:now}]
  }});
  for(const user of [users.alice,users.bob]){
    enroll(user.id);
    assert.equal((await save(user,0)).status,200);
    const replies=[{id:'returned',asset_id:user.id+'-reply'},{id:'unpublished',asset_id:'draft',status:'draft'}];
    const feedback=[{id:'visible',private_note:'private',clips:[{id:'clip',asset_id:user.id+'-clip'}]},
      {id:'hidden',status:'draft',clips:[{id:'hidden-clip',asset_id:'hidden'}]}];
    db.prepare('UPDATE lesson_student_comment_blobs SET teacher_replies_data=?,teacher_revision=2 WHERE student_id=?')
      .run(gzip({replies,evaluations:[{target_comment_id:user.id,feedback}]}),user.id);
  }
  db.prepare(`INSERT INTO lesson_teacher_comment_blobs(lesson_id,class_id,teacher_id,teacher_comments_data,revision,updated_at)
    VALUES('original','course','teacher',?,5,?)`).run(gzip([{id:'prompt',asset_id:'instruction'}]),now);
  const media=id=>canReadCommentVideo(env.DB,'alice',{id,owner_id:'teacher'},{allowExpired:true});
  assert.equal(await media('instruction'),true);
  assert.equal(await media('bob-reply'),false);
  assert.equal(await media('alice-clip'),true);
  const before=snapshot();
  const removed=await call('/teacher/classes/course/members',users.teacher,{method:'DELETE',body:{user_ids:['alice','removed']}});
  assert.equal(removed.status,200);
  const read=async suffix=>{
    const response=await call(path+suffix);
    assert.equal(response.status,200);
    return response.json();
  };
  const result=await read('?class_id=course');
  assert.equal(result.comments_private,true);
  assert.deepEqual(result.teacher_comments,[]);
  assert.equal(result.teacher_revision,0);
  assert.deepEqual(result.student_threads.map(row=>row.student_id),['alice']);
  const [own]=result.student_threads;
  assert.deepEqual(own.teacher_replies.map(reply=>reply.asset_id),['alice-reply']);
  const feedback=own.teacher_evaluations[0].feedback;
  assert.deepEqual(feedback.map(entry=>entry.id),['visible']);
  assert.equal('private_note' in feedback[0],false);
  assert.deepEqual((await read('?class_id=course&student_ids=bob')).student_threads,[]);
  const revisions=await read('/revisions?class_id=course');
  assert.equal(revisions.teacher_revision,0);
  assert.deepEqual(revisions.student_revisions.map(r=>[r.student_id,r.teacher_revision]),[['alice',2]]);
  for(const id of ['alice-clip','alice-reply']) assert.equal(await media(id),true,id);
  for(const id of ['instruction','bob-clip','bob-reply','draft','hidden']) assert.equal(await media(id),false,id);
  assert.equal(await canReadCommentVideo(env.DB,'alice',{id:'alice-clip',owner_id:'teacher'}),false);
  assert.equal((await save(users.alice,1)).status,403);
  assert.equal((await call(path+'?class_id=course',users.excluded)).status,403);
  assert.deepEqual(snapshot(),before);
  db.prepare("DELETE FROM assignment_response_blobs WHERE student_id='alice'").run();
  assert.equal((await call(path+'?class_id=course&private=1')).status,403);
  assert.equal(await media('alice-clip'),false);
});
