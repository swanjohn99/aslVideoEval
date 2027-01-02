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
  const ownPath='/api/classes-data/student/responses/'+room.ids.assignmentId;
  const before=(await (await room.student.context.request.get(ownPath)).json()).response;
  assert.equal(before.published_feedback_data.annotations.length,1);
  const submissionAssetId=before.submitted_data.comments[0].content.videos[0].assetId;
  const user=(await (await room.student.context.request.get('/api/auth/status')).json()).user;
  const remove=await room.teacher.context.request.delete('/api/classes-data/teacher/classes/'+room.ids.classId+'/members',{
    headers:{Origin:new URL(room.url).origin},data:{user_ids:[user.id]}});
  assert.equal(remove.status(),200);
  const response=await room.student.context.request.get(ownPath);
  const video=await room.student.context.request.get('/media/'+returned);
  assert.deepEqual([response.status(),video.status()],[200,200],'RED-GREEN: removed student retains own thread and returned video');
  const after=(await response.json()).response;
  assert.deepEqual(after.published_feedback_data,before.published_feedback_data);
  assert.deepEqual(after.submitted_data,before.submitted_data);
  const submission=await room.student.context.request.get('/media/'+submissionAssetId);
  assert.equal(submission.status(),200);
  assert.ok((await submission.body()).equals((await videoPayload('standard')).buffer));
  assert.ok((await video.body()).equals((await videoPayload('alternate')).buffer));
});
