import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,draftCorrection,publishCorrection} from '../helpers/studio-video.mjs';
import {videoPayload} from '../media-functional/mp4-helper.mjs';

test('removing enrollment preserves the student response and published video feedback', {timeout:120000},async t=>{
  const room=await classroom(t);
  await draftCorrection(room);
  await publishCorrection(room);
  const evaluations=await room.feedback(room.student);
  const returned=evaluations[0].feedback[0].clips[0].asset_id;
  const ownPath='/api/classes-data/lessons/'+room.ids.assignmentId+'/comments?class_id='+room.ids.classId+'&private=1';
  const before=await (await room.student.context.request.get(ownPath)).json();
  assert.equal(before.student_threads[0].teacher_evaluations[0].feedback.length,1);
  const user=(await (await room.student.context.request.get('/api/auth/status')).json()).user;
  const remove=await room.teacher.context.request.delete('/api/classes-data/teacher/classes/'+room.ids.classId+'/members',{
    headers:{Origin:new URL(room.url).origin},data:{user_ids:[user.id]}});
  assert.equal(remove.status(),200);
  const response=await room.student.context.request.get(ownPath);
  const video=await room.student.context.request.get('/media/'+returned);
  assert.deepEqual([response.status(),video.status()],[200,200],'RED-GREEN: removed student retains own thread and returned video');
  const after=await response.json();
  assert.deepEqual(after.student_threads,before.student_threads);
  const submission=await room.student.context.request.get('/media/'+before.student_threads[0].comments[0].asset_id);
  assert.equal(submission.status(),200);
  assert.ok((await submission.body()).equals((await videoPayload('standard')).buffer));
  assert.ok((await video.body()).equals((await videoPayload('alternate')).buffer));
});
