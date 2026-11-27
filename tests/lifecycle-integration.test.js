import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {buildContentManifest} from '../web/lifecycle-contracts.js';
import {lifecycleBackfillSql} from '../cloudflare/lifecycle-cutover.js';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';

test('cutover adopts submissions written after the foundation migration and preserves publications',async()=>{
  const app=await lifecycleMiniflareFixture();
  try {
    await seedLegacyLifecycleData(app.db);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM submission_intents').first()).n,0);
    const before=await app.db.prepare('SELECT * FROM submissions WHERE id=?').bind('submission').first();
    await app.db.exec(lifecycleBackfillSql.replace(/\n/g,' '));
    await app.db.exec(lifecycleBackfillSql.replace(/\n/g,' '));
    const after=await app.db.prepare('SELECT * FROM submissions WHERE id=?').bind('submission').first();
    assert.deepEqual(after,before);
    const intent=await app.db.prepare('SELECT * FROM submission_intents WHERE id=?').bind('submission').first();
    assert.equal(intent.source,'legacy');assert.equal(intent.selected_asset_id,'asset');
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM review_publications').first()).n,2);
  }finally{await app.close();}
});

export async function setupLifecycle() {
  const app=await personalCloudflareFixture();
  const teacher=await app.account('lifecycle-teacher'),student=await app.account('lifecycle-student');
  const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Lifecycle'}},201);
  await app.ok(`/api/classes/${course.id}/configuration`,{cookie:teacher.cookie,method:'PUT',body:{timing_revision:0,schedule_timezone:'UTC',submission_deadline_time:'00:00'}});
  const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
  const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Response',description:'Record'}},201);
  await app.ok(`/api/assignments/${assignment.id}/release`,{cookie:teacher.cookie,body:{schedule_starts_at:new Date(Date.now()-86400000).toISOString().slice(0,10),closes_at:new Date(Date.now()+86400000).toISOString().slice(0,10),expected_timing_revision:0,expected_video_asset_id:null}});
  await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
  await app.db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=?,writes_available=1 WHERE singleton=1').bind(Date.now()).run();
  return {...app,teacher,student,course,unit,assignment};
}
test('archived assignments disappear from class trees and reject direct writes',async()=>{
  const app=await setupLifecycle();
  try{
    await app.db.prepare('UPDATE assignments SET archived_at=? WHERE id=?').bind(Date.now(),app.assignment.id).run();
    const dashboard=await app.ok('/api/lms/dashboard',{cookie:app.teacher.cookie,method:'GET'});
    assert.deepEqual(dashboard.classes_teaching[0].units[0].assignments,[]);
    const student=await app.ok('/api/lms/dashboard',{cookie:app.student.cookie,method:'GET'});
    assert.deepEqual(student.classes_participating[0].units,[]);
    assert.equal((await app.api('/api/assignments/'+app.assignment.id,{cookie:app.teacher.cookie,
      method:'PATCH',body:{name:'Old'}})).status,404);
  }finally{await app.close();}
});
test('class setup supports archive, bulk access removal, partial renames, and mixed unit creation order',async()=>{
  const app=await setupLifecycle();
  try{
    const {teacher,student,course,unit,assignment}=app;
    await app.db.prepare('UPDATE classes SET video_retention_days=180 WHERE id=?').bind(course.id).run();
    await app.ok(`/api/classes/${course.id}`,{cookie:teacher.cookie,method:'PATCH',body:{name:'Renamed class'}});
    assert.equal((await app.db.prepare('SELECT video_retention_days FROM classes WHERE id=?').bind(course.id).first()).video_retention_days,180);

    await app.ok(`/api/assignments/${assignment.id}`,{cookie:teacher.cookie,method:'PATCH',body:{extra_time_seconds:90,max_attempts:3}});
    await app.ok(`/api/assignments/${assignment.id}`,{cookie:teacher.cookie,method:'PATCH',body:{name:'Timed practice'}});
    const timed=await app.db.prepare('SELECT extra_time_seconds,max_attempts FROM assignments WHERE id=?').bind(assignment.id).first();
    assert.equal(timed.extra_time_seconds,90);assert.equal(timed.max_attempts,3);

    const now=Date.now();
    await app.db.prepare(`INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,position,hidden,created_at,updated_at)
      VALUES(?,?,?,'[]',0,0,?,?)`).bind('ordered-lesson',unit.id,'A lesson',now,now).run();
    const later=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Later assignment',description:'A prompt'}},201);
    const dashboard=await app.ok('/api/lms/dashboard',{cookie:teacher.cookie,method:'GET'});
    const renderedUnit=dashboard.classes_teaching.find(item=>item.id===course.id).units.find(item=>item.id===unit.id);
    assert.deepEqual(renderedUnit.content_items.map(item=>`${item.kind}:${item.id}`),[
      `assignment:${assignment.id}`,'lesson:ordered-lesson',`assignment:${later.id}`
    ]);
    const lessonList=await app.ok(`/api/units/${unit.id}/lessons`,{cookie:teacher.cookie,method:'GET'});
    await app.ok(`/api/units/${unit.id}/lessons/ordered-lesson`,{cookie:teacher.cookie,method:'PATCH',body:{title:'Renamed lesson',revision:lessonList.unit.revision}});
    assert.equal((await app.db.prepare('SELECT title_override FROM unit_lessons WHERE id=?').bind('ordered-lesson').first()).title_override,'Renamed lesson');

    const second=await app.account('lifecycle-student-2');
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[second.email]}},201);
    const grants=(await app.db.prepare('SELECT id FROM class_memberships WHERE class_id=? ORDER BY email').bind(course.id).all()).results;
    const removal=await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,method:'DELETE',body:{membership_ids:grants.map(row=>row.id)}});
    assert.equal(removal.removed,2);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS count FROM class_memberships WHERE class_id=?').bind(course.id).first()).count,0);

    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    await app.ok(`/api/classes/${course.id}`,{cookie:teacher.cookie,method:'PATCH',body:{archived:true}});
    const archived=await app.ok('/api/lms/dashboard',{cookie:teacher.cookie,method:'GET'});
    assert.ok(archived.classes_teaching.find(item=>item.id===course.id).archived_at);
    const studentDashboard=await app.ok('/api/lms/dashboard',{cookie:student.cookie,method:'GET'});
    assert.ok(studentDashboard.classes_participating.some(item=>item.id===course.id),'archiving does not revoke student access');
    await app.ok(`/api/classes/${course.id}`,{cookie:teacher.cookie,method:'PATCH',body:{archived:false}});
    assert.equal((await app.db.prepare('SELECT archived_at FROM classes WHERE id=?').bind(course.id).first()).archived_at,null);
  }finally{await app.close();}
});
async function createWorkflow(app,actor,kind,id,details={}) {
  const bytes=new Uint8Array([1,2,3,4]);
  return (await app.ok('/api/media/workflows',{cookie:actor.cookie,body:{protocol_version:2,client_request_id:id,
    kind,filename:'take.webm',mime:'video/webm',size:4,metadata:{duration:2,width:160,height:120},
    manifest:await buildContentManifest(new Blob([bytes])),...details}},201)).workflow;
}
async function finishWorkflow(app,actor,wf) {
  const session=await app.ok(`/api/media/workflows/${wf.id}/uploads`,{cookie:actor.cookie,body:{}},201);
  await app.ok(`/api/uploads/${session.upload_id}/parts/1`,{cookie:actor.cookie,method:'PUT',
    body:new Uint8Array([1,2,3,4]),headers:{'Content-Length':'4'}});
  await app.ok(`/api/uploads/${session.upload_id}/complete`,{cookie:actor.cookie,body:{}},201);
  return app.ok(`/api/media/workflows/${wf.id}/commit`,{cookie:actor.cookie,body:{}});
}

test('shared player lock endpoint authorizes each destination and isolates locks',async()=>{
  const app=await setupLifecycle();
  try {
    const {teacher,student,assignment}=app;
    const path=(kind,id)=>'/api/media/replacement-lock?kind='+encodeURIComponent(kind)+
      '&resource_id='+encodeURIComponent(id);
    assert.equal((await app.ok(path('assignment',assignment.id),{cookie:teacher.cookie})).replacement_not_allowed,false);
    assert.equal((await app.api(path('assignment',assignment.id),{cookie:student.cookie})).status,403);
    assert.equal((await app.ok(path('submission',assignment.id),{cookie:student.cookie})).replacement_not_allowed,false);
    await app.db.prepare(
      'INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) VALUES(?,?,?,?)'
    ).bind('assignment:'+assignment.id,Date.now(),'test',teacher.id).run();
    assert.equal((await app.ok(path('assignment',assignment.id),{cookie:teacher.cookie})).replacement_not_allowed,true);

    const libraryId='owned-library-entry';
    await app.db.prepare(`INSERT INTO workspace_states(user_id,library_json)
      VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET library_json=excluded.library_json`)
      .bind(teacher.id,JSON.stringify([{id:libraryId}])).run();
    assert.equal((await app.ok(path('library',libraryId),{cookie:teacher.cookie})).replacement_not_allowed,false);
    assert.equal((await app.api(path('library',libraryId),{cookie:student.cookie})).status,404);

    const wf=await createWorkflow(app,teacher,'reference','owned-reference-clip');
    const ready=await finishWorkflow(app,teacher,wf);
    assert.equal((await app.ok(path('asset',ready.asset_id),{cookie:teacher.cookie})).replacement_not_allowed,false);
    assert.equal((await app.api(path('asset',ready.asset_id),{cookie:student.cookie})).status,404);
    assert.equal((await app.api(path('inbox','unknown'),{cookie:teacher.cookie})).status,404);
    assert.equal((await app.api(path('unit_video','unknown'),{cookie:teacher.cookie})).status,404);
    assert.equal((await app.api(path('unsupported','known'),{cookie:teacher.cookie})).status,400);
  }finally{await app.close();}
});

test('first student UPLOAD_STARTED permanently locks teacher assignment video without waiting for R2',async()=>{
  const app=await setupLifecycle();
  try {
    const {teacher,student,assignment}=app;
    const lockKey='assignment:'+assignment.id;
    const before=await app.db.prepare('SELECT 1 FROM media_replacement_locks WHERE destination_key=?')
      .bind(lockKey).first();
    assert.equal(before,null);

    // An upload that was accepted before the new lock must still be allowed
    // to commit afterward, even when a student has started uploading.
    const acceptedTeacher=await createWorkflow(app,teacher,'assignment','teacher-before-student',
      {assignment_id:assignment.id});
    const studentWorkflow=await createWorkflow(app,student,'submission','first-student-accepted',
      {assignment_id:assignment.id});
    assert.equal(studentWorkflow.status,'reserved');
    const lock=await app.db.prepare('SELECT * FROM media_replacement_locks WHERE destination_key=?')
      .bind(lockKey).first();
    assert.equal(lock.trigger_kind,'student_upload_started');
    assert.equal(lock.triggered_by,student.id);
    assert.ok(lock.locked_at);
    const lockEvents=async()=> (await app.db.prepare(
      "SELECT * FROM media_lifecycle_events WHERE destination_key=? AND event_type='REPLACEMENT_NOT_ALLOWED'"
    ).bind(lockKey).all()).results;
    assert.equal((await lockEvents()).length,1);
    assert.equal((await lockEvents())[0].trigger_kind,'student_upload_started');
    assert.equal((await lockEvents())[0].actor_id,student.id);
    assert.equal((await lockEvents())[0].occurred_at,lock.locked_at);

    // No teacher instructional-video replacement may be accepted afterward.
    await assert.rejects(createWorkflow(app,teacher,'assignment','teacher-after-student',
      {assignment_id:assignment.id}));
    const rejected=await app.db.prepare(
      'SELECT id FROM media_workflows WHERE owner_id=? AND client_request_id=?'
    ).bind(teacher.id,'teacher-after-student').first();
    assert.equal(rejected,null);
    const finished=await finishWorkflow(app,teacher,acceptedTeacher);
    assert.ok(finished.asset_id);
    const latest=await app.db.prepare('SELECT video_asset_id FROM assignments WHERE id=?')
      .bind(assignment.id).first();
    assert.equal(latest.video_asset_id,finished.asset_id);

    // A student's second accepted upload must not modify the first lock, and
    // an assignment lock must not block that student's own response uploads.
    const second=await createWorkflow(app,student,'submission','second-student-accepted',
      {assignment_id:assignment.id});
    assert.ok(second.id);
    const retained=await app.db.prepare('SELECT * FROM media_replacement_locks WHERE destination_key=?')
      .bind(lockKey).first();
    assert.deepEqual(retained,lock);
    assert.equal((await lockEvents()).length,1,'second student video must not emit a second lock event');
  }finally{await app.close();}
});

test('student upload and replacement produce four durable, idempotent D1 media events',async()=>{
  const app=await setupLifecycle();
  try {
    const {student,assignment}=app;
    const destination='submission:'+assignment.id+':'+student.id;
    const events=async()=> (await app.db.prepare(
      'SELECT event_type,workflow_id,generation,asset_id,superseded_asset_id FROM media_lifecycle_events WHERE destination_key=? ORDER BY id'
    ).bind(destination).all()).results;
    const submit=async(wf,key,expected=202)=>app.ok(
      `/api/student/assignments/${assignment.id}/submit`,{cookie:student.cookie,body:{
        protocol_version:2,client_request_id:key,workflow_id:wf.id,workflow_generation:wf.generation
      }},expected);

    const first=await createWorkflow(app,student,'submission','event-upload-start',
      {assignment_id:assignment.id});
    assert.deepEqual(await events(),[], 'a transport reservation is not yet an accepted final media reference');
    await submit(first,'event-upload-save');
    let journal=await events();
    assert.deepEqual(journal.map(row=>row.event_type),['UPLOAD_STARTED']);
    assert.equal(journal[0].asset_id,null);
    const firstReady=await finishWorkflow(app,student,first);
    journal=await events();
    assert.deepEqual(journal.map(row=>row.event_type),['UPLOAD_STARTED','UPLOAD_COMPLETED']);
    assert.equal(journal[1].asset_id,firstReady.asset_id);

    const newer=await createWorkflow(app,student,'submission','event-replacement-start',
      {assignment_id:assignment.id});
    await submit(newer,'event-replacement-save');
    journal=await events();
    assert.deepEqual(journal.map(row=>row.event_type),
      ['UPLOAD_STARTED','UPLOAD_COMPLETED','REPLACEMENT_STARTED']);
    assert.equal(journal[2].superseded_asset_id,firstReady.asset_id);
    assert.equal(journal[2].asset_id,null);
    const pending=await app.db.prepare('SELECT status,selected_asset_id FROM submission_intents WHERE assignment_id=? AND student_id=?')
      .bind(assignment.id,student.id).first();
    assert.equal(pending.status,'pending_media');
    assert.equal(pending.selected_asset_id,null);
    const replacementReady=await finishWorkflow(app,student,newer);
    journal=await events();
    assert.deepEqual(journal.map(row=>row.event_type),
      ['UPLOAD_STARTED','UPLOAD_COMPLETED','REPLACEMENT_STARTED','REPLACEMENT_COMPLETED']);
    assert.equal(journal[3].asset_id,replacementReady.asset_id);
    const committed=await app.db.prepare('SELECT status,selected_asset_id FROM submission_intents WHERE assignment_id=? AND student_id=?')
      .bind(assignment.id,student.id).first();
    assert.equal(committed.status,'ready');
    assert.equal(committed.selected_asset_id,replacementReady.asset_id);

    // Network retries must not duplicate transitions.
    await app.ok(`/api/media/workflows/${newer.id}/commit`,{cookie:student.cookie,body:{}});
    assert.equal((await events()).length,4);
  }finally{await app.close();}
});

test('private assignment uploads attach once while unit video attachments stay archived',async()=>{
  const app=await setupLifecycle();
  try {
    const {teacher,assignment,unit}=app;
    const assignmentVideo=await createWorkflow(app,teacher,'reference','private-assignment-video');
    const assignmentReceipt=await finishWorkflow(app,teacher,assignmentVideo);
    const attached=await app.ok('/api/media/attachments',{cookie:teacher.cookie,body:{
      client_request_id:'attach-assignment',asset_id:assignmentReceipt.asset_id,kind:'assignment',
      assignment_id:assignment.id,expected_asset_id:null}});
    assert.equal(attached.asset_id,assignmentReceipt.asset_id);
    assert.equal((await app.db.prepare('SELECT video_asset_id FROM assignments WHERE id=?').bind(assignment.id).first()).video_asset_id,
      assignmentReceipt.asset_id);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM assets WHERE id=?').bind(assignmentReceipt.asset_id).first()).n,1);
    await app.ok('/api/media/attachments',{cookie:teacher.cookie,body:{
      client_request_id:'attach-assignment',asset_id:assignmentReceipt.asset_id,kind:'assignment',
      assignment_id:assignment.id,expected_asset_id:null}});

    const unitVideo=await createWorkflow(app,teacher,'reference','private-unit-video');
    const unitReceipt=await finishWorkflow(app,teacher,unitVideo);
    const unitAttachment={client_request_id:'attach-unit',asset_id:unitReceipt.asset_id,kind:'unit_feedback',
      unit_id:unit.id,title:'Unit introduction'};
    assert.equal((await app.api('/api/media/attachments',{cookie:teacher.cookie,body:unitAttachment})).status,409);
    const row=await app.db.prepare('SELECT * FROM unit_feedback_videos WHERE id=?').bind('attach-unit').first();
    assert.equal(row,null);
  }finally{await app.close();}
});

test('timed retakes keep earlier takes private and final take auto-submits; reset fences old takes',async()=>{
  const app=await setupLifecycle();
  try {
    const {teacher,student,assignment}=app;
    const prompt=await createWorkflow(app,teacher,'assignment','prompt',{assignment_id:assignment.id});
    await finishWorkflow(app,teacher,prompt);
    await app.db.prepare('UPDATE assignments SET extra_time_seconds=0,max_attempts=2 WHERE id=?').bind(assignment.id).run();
    const path=`/api/student/assignments/${assignment.id}`;
    const first=await app.ok(path+'/attempts',{cookie:student.cookie,body:{protocol_version:2,client_request_id:'first'}},201);
    const firstWf=await createWorkflow(app,student,'submission','first-recording',{
      assignment_id:assignment.id,evaluation_attempt_id:first.id,timed_take_id:first.take_id,recording_source:'recorded',
      evaluation_manifest:{version:2,format:'separate',teacher_asset_id:first.teacher_asset_id,teacher_start_offset_seconds:0}});
    await finishWorkflow(app,student,firstWf);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent,null);
    const second=await app.ok(path+'/attempts',{cookie:student.cookie,body:{protocol_version:2,client_request_id:'second'}},201);
    assert.equal(second.attempt_count,2);assert.notEqual(second.take_id,first.take_id);
    const secondWf=await createWorkflow(app,student,'submission','second-recording',{
      assignment_id:assignment.id,evaluation_attempt_id:second.id,timed_take_id:second.take_id,recording_source:'recorded',
      evaluation_manifest:{version:2,format:'separate',teacher_asset_id:second.teacher_asset_id,teacher_start_offset_seconds:0}});
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent.workflow_id,secondWf.id);
    await finishWorkflow(app,student,secondWf);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).media_ready,true);
    await app.ok(`/api/teacher/assignments/${assignment.id}/attempts/${second.id}/reset`,{cookie:teacher.cookie,
      body:{protocol_version:2,client_request_id:'reset'}});
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent,null);
    assert.equal((await app.api(`/api/media/workflows/${secondWf.id}/commit`,{cookie:student.cookie,body:{}})).status,409);
  }finally{await app.close();}
});
test('activated lifecycle keeps drafts private, verifies bytes and finalizes Submit/Done/Publish',async()=>{
  const app=await setupLifecycle();
  try {
    const {student,teacher,assignment}=app, bytes=new Uint8Array([1,2,3,4]);
    const manifest=await buildContentManifest(new Blob([bytes]));
    const created=await app.ok('/api/media/workflows',{cookie:student.cookie,body:{protocol_version:2,
      client_request_id:'draft',kind:'submission',assignment_id:assignment.id,filename:'take.webm',mime:'video/webm',
      size:bytes.length,metadata:{duration:2,width:160,height:120},manifest}},201);
    const wf=created.workflow;
    const hidden=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    assert.equal(hidden.state.submissions.length,0);assert.equal(hidden.pending_media.length,0);
    const submitted=await app.ok(`/api/student/assignments/${assignment.id}/submit`,{cookie:student.cookie,body:{protocol_version:2,
      client_request_id:'final',workflow_id:wf.id,workflow_generation:wf.generation}},202);
    assert.equal(submitted.ready,false);
    const pending=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    assert.equal(pending.state.submissions[0].media_ready,false);
    const reserved=await app.ok(`/api/media/workflows/${wf.id}/uploads`,{cookie:student.cookie,body:{}},201);
    const wrong=await app.api(`/api/uploads/${reserved.upload_id}/parts/1`,{cookie:student.cookie,method:'PUT',
      body:new Uint8Array([4,3,2,1]),headers:{'Content-Length':'4'}});
    assert.equal(wrong.status,422);
    await app.ok(`/api/uploads/${reserved.upload_id}/parts/1`,{cookie:student.cookie,method:'PUT',body:bytes,headers:{'Content-Length':'4'}});
    await app.ok(`/api/uploads/${reserved.upload_id}/complete`,{cookie:student.cookie,body:{}},201);
    const committed=await app.ok(`/api/media/workflows/${wf.id}/commit`,{cookie:student.cookie,body:{}});
    assert.equal(committed.status,'committed');
    const workspace=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const row=workspace.state.submissions[0];assert.equal(row.media_ready,true);
    await app.ok(`/api/teacher/reviews/${row.id}/done`,{cookie:teacher.cookie,body:{protocol_version:2,client_request_id:'done',
      source_asset_id:row.asset_id,expected_review_edit_revision:0,review:{feedback:[{id:'feedback',start:0,end:0,note:'Good signing',clips:[]}]}}});
    const reviewLockEvents=(await app.db.prepare(
      "SELECT * FROM media_lifecycle_events WHERE destination_key=? AND event_type='REPLACEMENT_NOT_ALLOWED'"
    ).bind('submission:'+assignment.id+':'+student.id).all()).results;
    assert.equal(reviewLockEvents.length,1,'first teacher Done must emit the fifth lifecycle event');
    assert.equal(reviewLockEvents[0].actor_id,teacher.id);
    assert.equal(reviewLockEvents[0].trigger_kind,'review_done');
    await app.ok(`/api/teacher/reviews/${row.id}/publication`,{cookie:teacher.cookie,body:{protocol_version:2,client_request_id:'publish',
      source_asset_id:row.asset_id,review_edit_revision:1}});
    const final=await app.ok(`/api/student/assignments/${assignment.id}/final`,{cookie:student.cookie});
    assert.equal(final.published,true);assert.equal(final.media_ready,true);
    assert.equal((await app.api('/api/student/submit',{cookie:student.cookie,body:{}})).status,426);
  }finally{await app.close();}
});

test('queued publication survives the client and resolves media without another Publish',async()=>{
  const app=await setupLifecycle();
  try {
    const {teacher,student,assignment}=app,bytes=new Uint8Array([1,2,3,4]);
    async function workflow(actor,kind,id) {
      return (await app.ok('/api/media/workflows',{cookie:actor.cookie,body:{protocol_version:2,client_request_id:id,
        kind,...(kind==='submission'?{assignment_id:assignment.id}:{}),filename:'clip.webm',mime:'video/webm',size:4,
        metadata:{duration:2,width:160,height:120},manifest:await buildContentManifest(new Blob([bytes]))}},201)).workflow;
    }
    async function finish(actor,wf) {
      const session=await app.ok(`/api/media/workflows/${wf.id}/uploads`,{cookie:actor.cookie,body:{}},201);
      await app.ok(`/api/uploads/${session.upload_id}/parts/1`,{cookie:actor.cookie,method:'PUT',body:bytes,headers:{'Content-Length':'4'}});
      const completed=await app.ok(`/api/uploads/${session.upload_id}/complete`,{cookie:actor.cookie,body:{}},201);
      if(wf.kind==='correction')return completed; // No client workflow commit after bytes finish.
      return app.ok(`/api/media/workflows/${wf.id}/commit`,{cookie:actor.cookie,body:{}});
    }
    const wf=await workflow(student,'submission','student-draft');
    await finish(student,wf);
    const final=await app.ok(`/api/student/assignments/${assignment.id}/submit`,{cookie:student.cookie,body:{protocol_version:2,
      client_request_id:'final',workflow_id:wf.id,workflow_generation:wf.generation}});
    const clip=await workflow(teacher,'correction','feedback-draft');
    const review={feedback:[{id:'section',start:0,end:0,note:'Watch this clip',clips:[{id:'clip',workflow_id:clip.id,
      workflow_generation:clip.generation,attachment_token:'attachment'}]}]};
    const path=`/api/teacher/reviews/${final.submission_id}`;
    await app.ok(path+'/done',{cookie:teacher.cookie,body:{protocol_version:2,client_request_id:'done',source_asset_id:final.asset_id,
      expected_review_edit_revision:0,review}});
    const pub=await app.ok(path+'/publication',{cookie:teacher.cookie,body:{protocol_version:2,client_request_id:'publish',
      source_asset_id:final.asset_id,review_edit_revision:1}},202);
    assert.equal(pub.status,'pending');
    await app.db.prepare('UPDATE media_workflows SET expires_at=0 WHERE id=?').bind(clip.id).run();
    const {scheduledCleanup}=await import('../cloudflare/lms.js');
    await scheduledCleanup({DB:app.db,VIDEOS:await app.mf.getR2Bucket('VIDEOS')});
    assert.equal((await app.db.prepare('SELECT status FROM media_workflows WHERE id=?').bind(clip.id).first()).status,'reserved');
    const committed=await finish(teacher,clip);
    const published=await app.ok('/api/state?view=participating',{cookie:student.cookie});
    assert.equal(published.state.submissions[0].published,true);
    assert.equal(published.state.submissions[0].feedback[0].clips[0].asset_id,committed.asset_id);
    assert.equal((await app.api('/media/'+committed.asset_id,{cookie:student.cookie})).status,200);
  }finally{await app.close();}
});
