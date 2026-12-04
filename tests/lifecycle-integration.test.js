import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {FakeIndexedDB} from './helpers/fake-indexeddb.js';
import {buildContentManifest} from '../web/lifecycle-contracts.js';
import {createBrowserMediaStore} from '../web/browser-media-store.js';
import {createCloudflareMediaTransport} from '../web/cloudflare-media-transport.js';
import {createUploadManager} from '../web/upload-manager.js';
import {persistUploadPart,teacherState} from '../cloudflare/lms.js';
import {commitStudentDraftMedia} from '../cloudflare/student-submissions.js';
import {saveWorkspaceMetadata} from '../cloudflare/review-lifecycle.js';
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
  await app.db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),course.id,student.email,student.id,Date.now()).run();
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
    await app.db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),course.id,second.email,second.id,Date.now()).run();
    const grants=(await app.db.prepare('SELECT id FROM class_memberships WHERE class_id=? ORDER BY email').bind(course.id).all()).results;
    const removal=await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,method:'DELETE',body:{membership_ids:grants.map(row=>row.id)}});
    assert.equal(removal.removed,2);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS count FROM class_memberships WHERE class_id=?').bind(course.id).first()).count,0);

    assert.equal((await app.db.prepare('SELECT COUNT(*) AS count FROM class_invitation_removals WHERE class_id=?').bind(course.id).first()).count,2);
    const archiveStudent=await app.account('archive-student');
    await app.db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),course.id,archiveStudent.email,archiveStudent.id,Date.now()).run();
    await app.ok(`/api/classes/${course.id}`,{cookie:teacher.cookie,method:'PATCH',body:{archived:true}});
    const archived=await app.ok('/api/lms/dashboard',{cookie:teacher.cookie,method:'GET'});
    assert.ok(archived.classes_teaching.find(item=>item.id===course.id).archived_at);
    const studentDashboard=await app.ok('/api/lms/dashboard',{cookie:archiveStudent.cookie,method:'GET'});
    assert.ok(studentDashboard.classes_participating.some(item=>item.id===course.id),'archiving does not revoke student access');
    await app.ok(`/api/classes/${course.id}`,{cookie:teacher.cookie,method:'PATCH',body:{archived:false}});
    assert.equal((await app.db.prepare('SELECT archived_at FROM classes WHERE id=?').bind(course.id).first()).archived_at,null);
  }finally{await app.close();}
});
async function createWorkflow(app,actor,kind,id,details={},expected=201) {
  const bytes=new Uint8Array([1,2,3,4]);
  return (await app.ok('/api/media/workflows',{cookie:actor.cookie,body:{protocol_version:2,client_request_id:id,
    kind,filename:'take.webm',mime:'video/webm',size:4,metadata:{duration:2,width:160,height:120},
    manifest:await buildContentManifest(new Blob([bytes])),...details}},expected)).workflow;
}
async function finishWorkflow(app,actor,wf) {
  const session=await app.ok(`/api/media/workflows/${wf.id}/uploads`,{cookie:actor.cookie,body:{}},201);
  await app.ok(`/api/uploads/${session.upload_id}/parts/1`,{cookie:actor.cookie,method:'PUT',
    body:new Uint8Array([1,2,3,4]),headers:{'Content-Length':'4'}});
  await app.ok(`/api/uploads/${session.upload_id}/complete`,{cookie:actor.cookie,body:{}},201);
  return app.ok(`/api/media/workflows/${wf.id}/commit`,{cookie:actor.cookie,body:{}});
}

async function setupPublishedUploadAssignment(app, assignmentSettings = {}) {
  const teacher = await app.account('upload-teacher');
  const student = await app.account('upload-student');
  const course = await app.ok('/api/classes', {cookie:teacher.cookie,body:{name:'Upload lifecycle'}}, 201);
  const unit = await app.ok('/api/units', {cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}}, 201);
  const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie,body:{unit_id:unit.id,
    client_creation_id:'upload-assignment',content:{title:'Upload',description:[],asset_id:null,assignment:assignmentSettings}}}, 201);
  const now = Date.now();
  await app.db.batch([
    app.db.prepare("UPDATE classes SET publication_state='published' WHERE id=?").bind(course.id),
    app.db.prepare("UPDATE units SET publication_state='published' WHERE id=?").bind(unit.id),
    app.db.prepare("UPDATE assignments SET publication_state='published',release_at=? WHERE id=?").bind(now - 1000, assignment.id),
    app.db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(), course.id, student.email, student.id, now),
  ]);
  return {teacher,student,assignment};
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
  const app=await personalCloudflareFixture();
  try {
    const {teacher,student,assignment}=await setupPublishedUploadAssignment(app,{extra_time_seconds:0,max_attempts:2});
    const prompt=await createWorkflow(app,teacher,'assignment','prompt',{assignment_id:assignment.id,content_revision_id:assignment.content_revision_id});
    await finishWorkflow(app,teacher,prompt);
    const {content_revision_id}=await app.ok(`/api/assignments/${assignment.id}`,{cookie:teacher.cookie});
    const path=`/api/student/assignments/${assignment.id}`;
    const startAttempt=client_request_id=>app.ok(path+'/attempts',{cookie:student.cookie,
      body:{protocol_version:2,client_request_id,content_revision_id}},201);
    const first=await startAttempt('first');
    const firstDetails={
      assignment_id:assignment.id,content_revision_id,evaluation_attempt_id:first.id,timed_take_id:first.take_id,recording_source:'recorded',
      evaluation_manifest:{version:2,format:'separate',teacher_asset_id:first.teacher_asset_id,teacher_start_offset_seconds:0}};
    const firstWf=await createWorkflow(app,student,'submission','first-recording',firstDetails);
    const takeRow=()=>app.db.prepare('SELECT * FROM timed_attempt_takes WHERE id=?').bind(first.take_id).first();
    const headRow=()=>app.db.prepare('SELECT * FROM media_destination_heads WHERE latest_workflow_id=?').bind(firstWf.id).first();
    const initialTake=await takeRow();
    for(let i=0;i<10;i++)assert.equal((await createWorkflow(app,student,'submission','first-recording',firstDetails,200)).id,firstWf.id);
    assert.deepEqual(await takeRow(),initialTake);
    // Complete bytes without committing, then simulate a superseding mutation
    // after the initial reads but immediately before the commitment batch.
    const session=await app.ok(`/api/media/workflows/${firstWf.id}/uploads`,{cookie:student.cookie,body:{}},201);
    await app.ok(`/api/uploads/${session.upload_id}/parts/1`,{cookie:student.cookie,method:'PUT',body:new Uint8Array([1,2,3,4]),headers:{'Content-Length':'4'}});
    await app.ok(`/api/uploads/${session.upload_id}/complete`,{cookie:student.cookie,body:{}},201);
    const beforeRace=await takeRow();
    let injected=false;
    const raceDB={prepare:sql=>app.db.prepare(sql),batch:async statements=>{
      if(!injected){injected=true;await app.db.prepare("UPDATE media_workflows SET status='superseded' WHERE id=?").bind(firstWf.id).run();}
      return app.db.batch(statements);
    }};
    await assert.rejects(()=>commitStudentDraftMedia({DB:raceDB},student,{workflow_id:firstWf.id}),e=>e.code==='STALE_DESTINATION');
    assert.ok(injected);
    assert.deepEqual(await takeRow(),beforeRace,'a failed workflow commitment cannot attach a timed take');
    await app.db.prepare("UPDATE media_workflows SET status='ready' WHERE id=?").bind(firstWf.id).run();
    await app.ok(`/api/media/workflows/${firstWf.id}/commit`,{cookie:student.cookie,body:{}});
    const completedTake=await takeRow(),committedHead=await headRow();
    for(let i=0;i<10;i++){
      await commitStudentDraftMedia({DB:app.db},student,{workflow_id:firstWf.id});
    }
    assert.deepEqual(await takeRow(),completedTake);
    assert.deepEqual(await headRow(),committedHead);
    assert.equal((await createWorkflow(app,student,'submission','first-recording',firstDetails,200)).id,firstWf.id);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent,null);
    const second=await startAttempt('second');
    assert.equal(second.attempt_count,2);assert.notEqual(second.take_id,first.take_id);
    const secondDetails={
      assignment_id:assignment.id,content_revision_id,evaluation_attempt_id:second.id,timed_take_id:second.take_id,recording_source:'recorded',
      evaluation_manifest:{version:2,format:'separate',teacher_asset_id:second.teacher_asset_id,teacher_start_offset_seconds:0}};
    const secondWf=await createWorkflow(app,student,'submission','second-recording',secondDetails);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent.workflow_id,secondWf.id);
    for(let i=0;i<10;i++)assert.equal((await createWorkflow(app,student,'submission','second-recording',secondDetails,200)).id,secondWf.id);
    const committed=await finishWorkflow(app,student,secondWf);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).media_ready,true);
    await app.ok(`/api/teacher/assignments/${assignment.id}/attempts/${second.id}/reset`,{cookie:teacher.cookie,
      body:{protocol_version:2,client_request_id:'reset'}});
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent,null);
    assert.equal((await app.api(`/api/media/workflows/${firstWf.id}/commit`,{cookie:student.cookie,body:{}})).status,409);
    // The accepted take remains available to immutable history. Replaying its
    // receipt cannot restore the submission that the teacher just reset.
    assert.deepEqual(await app.ok(`/api/media/workflows/${secondWf.id}/commit`,{cookie:student.cookie,body:{}}),committed);
    assert.equal((await app.ok(path+'/final',{cookie:student.cookie})).final_intent,null);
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


test('server scheduling preserves starts, independent unit ends and academic cutoffs',async t=>{
  const {contentLifecycleRoute}=await import('../cloudflare/content-lifecycle.js');
  const {handleLms}=await import('../cloudflare/lms.js');
  const {scheduleDate,scheduleTimestamp,shiftCalendarDays}=await import('../web/schedule-dates.js');
  const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());
  const db=app.db,env={DB:db},teacher={id:'schedule-teacher'},zone='America/New_York',deadline='17:00';
  const sql=(q,...args)=>db.prepare(q).bind(...args);
  const run=(q,...args)=>sql(q,...args).run(), first=(q,...args)=>sql(q,...args).first();
  const date=n=>scheduleDate(Date.now()+n*86400000,zone);
  const start=n=>scheduleTimestamp(date(n),zone);
  const end=n=>scheduleTimestamp(date(n),zone,true,deadline);
  await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',teacher.id,'schedule-teacher@example.test','Teacher','s','h',Date.now(),Date.now());
  await run('INSERT INTO workspace_states(user_id) VALUES(?)',teacher.id);
  await run("UPDATE lifecycle_policy SET active_protocol=2,writes_available=0 WHERE singleton=1");
  await run("UPDATE lifecycle_rollout SET stage='preview',release_id=?,schema_fingerprint=? WHERE singleton=1",'a'.repeat(64),'b'.repeat(24));
  await run("UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1");
  await run('INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at,schedule_timezone,submission_deadline_time,submission_settings_configured) VALUES(?,?,?,?,?,?,?,?,1)','schedule-class','Class',teacher.id,Date.now(),start(2),end(40),zone,deadline);
  const create=body=>handleLms(new Request('https://test.example/api/units',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env,teacher,'/api/units');
  const created=await create({class_id:'schedule-class',title:'Two weeks',starts_at:date(4),ends_at:date(17)});
  assert.equal(created.status,201);
  const {id:unit}=await created.json();
  const unitRow=()=>first('SELECT * FROM units WHERE id=?',unit);
  const classRow=()=>first("SELECT * FROM classes WHERE id='schedule-class'");
  assert.equal((await unitRow()).starts_at,start(4));
  assert.equal((await unitRow()).ends_at,end(17));
  assert.equal((await unitRow()).publication_state,'draft');
  const count=await first("SELECT COUNT(*) AS n FROM units WHERE class_id='schedule-class'");
  await assert.rejects(()=>create({class_id:'schedule-class',title:'Outside',starts_at:date(3),ends_at:date(41)}),{code:'INVALID_SCHEDULE'});
  assert.deepEqual(await first("SELECT COUNT(*) AS n FROM units WHERE class_id='schedule-class'"),count);
  // The D1 trigger must also reject an explicit end outside the parent.
  await assert.rejects(()=>run('INSERT INTO units(id,class_id,title,position,starts_at,ends_at) VALUES(?,?,?,?,?,?)','invalid','schedule-class','Invalid',100,start(3),end(41)),/INVALID_SCHEDULE/);
  await run('INSERT INTO assignments(id,unit_id,title,position,schedule_starts_at,due_at,grace_days,closes_at,end_origin) VALUES(?,?,?,?,?,?,?,?,?)','scheduled-assignment',unit,'Scheduled',0,start(6),end(9),2,shiftCalendarDays(end(9),2,zone),'schedule');
  await run('INSERT INTO assignments(id,unit_id,title,position) VALUES(?,?,?,?)','missing-assignment',unit,'Missing',1);
  const assignmentRow=id=>first('SELECT * FROM assignments WHERE id=?',id);
  let requestNumber=0;
  const call=async(kind,id,body)=>{
    const path='/api/content/'+kind+'/'+id+'/lifecycle';
    return (await contentLifecycleRoute(new Request('https://test.example'+path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),env,teacher,path)).json();
  };
  const command=async(kind,id,action,fields={})=>{
    const snapshot=await call(kind,id);
    const body={action,contract_version:1,client_request_id:'schedule-'+(++requestNumber),expected_revision:snapshot.item.lifecycle_revision,expected_hierarchy_revision:snapshot.hierarchy_revision,...fields};
    return {body,result:await call(kind,id,body)};
  };
  // A calendar move shifts an independent unit end, not to the class end.
  await command('unit',unit,'schedule',{schedule:{start:date(5)}});
  assert.equal((await unitRow()).ends_at,end(18));
  assert.equal((await assignmentRow('scheduled-assignment')).schedule_starts_at,start(7));
  const moved=await assignmentRow('scheduled-assignment');
  await assert.rejects(()=>command('unit',unit,'schedule',{schedule:{end:date(41)}}),{code:'INVALID_SCHEDULE',conflicting_ids:[unit]});
  assert.equal((await unitRow()).ends_at,end(18));
  // Publish under a future class: raw start is the exact server instant,
  // while a previously missing descendant gets the effective parent start.
  const published=await command('unit',unit,'publish');
  assert.equal((await unitRow()).starts_at,published.result.accepted_at);
  assert.equal((await assignmentRow('missing-assignment')).schedule_starts_at,start(2));
  assert.equal((await assignmentRow('scheduled-assignment')).schedule_starts_at,moved.schedule_starts_at);
  assert.equal((await assignmentRow('missing-assignment')).publication_state,'draft');
  assert.deepEqual(await call('unit',unit,published.body),published.result);
  const storedStart=(await unitRow()).starts_at;
  // Ordinary class Publish preserves the already published unit and draft children.
  const coursePublish=await command('class','schedule-class','publish');
  assert.equal((await classRow()).starts_at,coursePublish.result.accepted_at);
  assert.equal((await unitRow()).starts_at,storedStart);
  assert.equal((await assignmentRow('scheduled-assignment')).publication_state,'draft');
  // Incomplete assignments remain drafts even during Publish All.
  await assert.rejects(()=>command('class','schedule-class','publish',{recursive:true}),{code:'ASSIGNMENT_CONTENT_REQUIRED'});
  assert.equal((await assignmentRow('missing-assignment')).publication_state,'draft');
  await run("UPDATE assignments SET instructions='Record your response' WHERE unit_id=?",unit);
  // Publish All sets publication states without rewriting descendant starts.
  const recursive=await command('class','schedule-class','publish',{recursive:true});
  assert.equal((await classRow()).starts_at,recursive.result.accepted_at);
  assert.equal((await unitRow()).starts_at,storedStart);
  assert.equal((await assignmentRow('scheduled-assignment')).publication_state,'published');
  assert.equal((await assignmentRow('scheduled-assignment')).schedule_starts_at,moved.schedule_starts_at);
  assert.equal((await assignmentRow('missing-assignment')).publication_state,'published');
  await assert.rejects(()=>call('unit',unit,{...published.body,client_request_id:'stale-revision'}),{code:'LIFECYCLE_CONFLICT'});
  const academic=await assignmentRow('scheduled-assignment');
  const closed=await command('assignment','scheduled-assignment','close');
  const closedRow=await assignmentRow('scheduled-assignment');
  assert.equal(closedRow.closes_at,closed.result.accepted_at);
  assert.equal(closedRow.due_at,academic.due_at);
  assert.equal(closedRow.grace_days,academic.grace_days);
  const closure=await first("SELECT * FROM assignment_closures WHERE assignment_id='scheduled-assignment'");
  assert.ok(closure);
  // Even a redundant due/grace payload must not reopen a manual closure.
  await command('assignment','scheduled-assignment','schedule',{schedule:{due:scheduleDate(academic.due_at,zone,true),grace_days:academic.grace_days}});
  assert.equal((await assignmentRow('scheduled-assignment')).closes_at,closedRow.closes_at);
  await command('assignment','scheduled-assignment','draft');
  assert.equal((await assignmentRow('scheduled-assignment')).closes_at,closedRow.closes_at);
  assert.deepEqual(await first("SELECT * FROM assignment_closures WHERE assignment_id='scheduled-assignment'"),closure);
  // Closing the class does not rewrite its unit or assignment cutoffs.
  const classClose=await command('class','schedule-class','close');
  assert.equal((await classRow()).ends_at,classClose.result.accepted_at);
  assert.equal((await unitRow()).ends_at,end(18));
  assert.equal((await assignmentRow('scheduled-assignment')).closes_at,closedRow.closes_at);
  assert.equal((await first("SELECT COUNT(*) AS n FROM content_schedule_conflicts WHERE class_id='schedule-class'")).n,0);
});


test('private class tags and favorites are atomic, idempotent, access checked and copied independently',async()=>{
  const app=await setupLifecycle();
  try{
    const {teacher,student,course}=app;
    const get=(cookie)=>app.ok('/api/class-labels',{cookie,method:'GET'});
    const put=(kind,body,cookie=teacher.cookie)=>app.api('/api/class-labels/classes/'+course.id+'/'+kind,{cookie,method:'PUT',body});
    const before=await app.db.prepare('SELECT publication_state,starts_at,ends_at FROM classes WHERE id=?').bind(course.id).first();
    const tags={client_request_id:'class-tags-1',tags:['ASL','Fall 2026'],expected_labels:[]};
    assert.equal((await put('tags',tags)).status,200);
    assert.equal((await put('tags',tags)).status,200);
    let metadata=await get(teacher.cookie);
    assert.equal(metadata.labels.length,2);
    assert.equal(metadata.memberships.length,2);
    assert.equal((await put('tags',{client_request_id:'class-tags-stale',tags:['Other'],expected_labels:[]})).status,409);
    assert.equal((await get(teacher.cookie)).memberships.length,2);
    assert.equal((await put('favorite',{client_request_id:'class-fav-1',favorite:true})).status,200);
    assert.deepEqual((await get(teacher.cookie)).favorites,[course.id]);
    assert.deepEqual((await get(student.cookie)).favorites,[]);
    assert.deepEqual((await get(student.cookie)).labels,[]);
    const stranger=await app.account('class-tag-stranger');
    assert.equal((await put('favorite',{client_request_id:'forbidden-fav',favorite:true},stranger.cookie)).status,403);
    assert.equal((await put('tags',{client_request_id:'forbidden-tags',tags:['Other'],expected_labels:[]},stranger.cookie)).status,403);
    const copy=await app.ok('/api/classes/'+course.id+'/copy',{cookie:teacher.cookie,method:'POST',body:{client_request_id:'class-tags-copy',name:'Copy with tags'}},201);
    metadata=await get(teacher.cookie);
    assert.equal(metadata.memberships.filter(m=>m.class_id===copy.id).length,2);
    assert.deepEqual(metadata.favorites,[course.id]);
    const expected=metadata.labels.map(({id,revision})=>({id,revision}));
    assert.equal((await put('tags',{client_request_id:'class-tags-remove',tags:['asl'],expected_labels:expected})).status,200);
    metadata=await get(teacher.cookie);
    assert.equal(metadata.labels.length,2,'detaching a tag does not delete its catalogue entry');
    assert.equal(metadata.memberships.filter(m=>m.class_id===course.id).length,1);
    assert.equal((await put('favorite',{client_request_id:'class-fav-2',favorite:false})).status,200);
    assert.deepEqual((await get(teacher.cookie)).favorites,[]);
    assert.deepEqual(await app.db.prepare('SELECT publication_state,starts_at,ends_at FROM classes WHERE id=?').bind(course.id).first(),before);
  }finally{await app.close();}
});

test('local schedule fences preserve inherited ancestors, exceptions and guarded atomicity',async t=>{
  const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());
  const db=app.db,stmt=(sql,...args)=>db.prepare(sql).bind(...args),run=(sql,...args)=>stmt(sql,...args).run(),first=(sql,...args)=>stmt(sql,...args).first();
  const day=86400000,base=Date.now()+10*day,at=n=>base+n*day;
  await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)','local-teacher','local-teacher@example.test','Teacher','s','h',1,1);
  await run("UPDATE lifecycle_policy SET active_protocol=2,writes_available=0 WHERE singleton=1");
  await run("UPDATE lifecycle_rollout SET stage='preview',release_id=?,schema_fingerprint=? WHERE singleton=1",'a'.repeat(64),'b'.repeat(24));
  await run("UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1");
  const course=(id,start,end)=>run('INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at) VALUES(?,?,?,?,?,?)',id,id,'local-teacher',1,start,end);
  const unit=(id,classId,start,end)=>run('INSERT INTO units(id,class_id,title,starts_at,ends_at) VALUES(?,?,?,?,?)',id,classId,id,start,end);
  const assignment=(id,unitId,start,end)=>run('INSERT INTO assignments(id,unit_id,title,schedule_starts_at,due_at,grace_days,closes_at,end_origin) VALUES(?,?,?,?,?,0,?,?)',id,unitId,id,start,end,end,'schedule');
  await course('local-class',at(0),at(40));
  await unit('local-unit','local-class',null,null);
  await unit('bounded-unit','local-class',at(2),at(15));
  await assert.rejects(()=>unit('bad-unit','local-class',at(-1),at(15)),/INVALID_SCHEDULE/);
  // A NULL unit start must not hide the class lower bound.
  await assert.rejects(()=>assignment('bad-leaf','local-unit',at(-1),at(5)),/INVALID_SCHEDULE/);
  await assert.rejects(()=>assignment('bad-parent','bounded-unit',at(1),at(5)),/INVALID_SCHEDULE/);
  await assignment('local-assignment','local-unit',at(5),at(8));
  await assignment('bounded-assignment','bounded-unit',at(5),at(20));
  await run('INSERT INTO unit_lessons(id,unit_id,base_title,starts_at,created_at,updated_at) VALUES(?,?,?,?,?,?)','local-lesson','local-unit','Lesson',at(6),1,1);
  await assert.rejects(()=>run('UPDATE units SET starts_at=? WHERE id=?',at(7),'bounded-unit'),/INVALID_SCHEDULE/);
  await assert.rejects(()=>run('UPDATE classes SET starts_at=? WHERE id=?',at(7),'local-class'),/INVALID_SCHEDULE/);
  // Guard defers checks within a coordinated batch, but rejects an invalid final state.
  await assert.rejects(()=>db.batch([
    stmt('INSERT INTO content_schedule_guards(class_id,token) VALUES(?,?)','local-class','local-test'),
    stmt('UPDATE assignments SET schedule_starts_at=? WHERE id=?',at(-1),'local-assignment'),
    stmt('DELETE FROM content_schedule_guards WHERE class_id=?','local-class')
  ]),/INVALID_SCHEDULE/);
  assert.equal((await first('SELECT schedule_starts_at FROM assignments WHERE id=?','local-assignment')).schedule_starts_at,at(5));
  assert.equal((await first('SELECT count(*) n FROM content_schedule_guards')).n,0);
  // Historical child dates survive parent Publish; manual close preserves child cutoffs.
  await run("UPDATE classes SET starts_at=?,start_origin='publish' WHERE id=?",at(10),'local-class');
  await run("UPDATE classes SET ends_at=?,end_origin='manual_close' WHERE id=?",at(3),'local-class');
  assert.equal((await first('SELECT closes_at FROM assignments WHERE id=?','local-assignment')).closes_at,at(8));
  assert.equal((await first('SELECT count(*) n FROM content_schedule_conflicts')).n,0);
  // A no-op schedule-column write must not run the old class-wide fence.
  await run('UPDATE units SET ends_at=ends_at WHERE id=?','local-unit');
  const plan=(await stmt('EXPLAIN QUERY PLAN SELECT 1 FROM content_schedule_assignment_conflicts WHERE id=?','local-assignment').all()).results.map(row=>row.detail);
  assert.ok(plan.some(detail=>/SEARCH a .*\(id=\?\)/.test(detail)),plan.join('\n'));
  assert.ok(plan.every(detail=>!/^SCAN (a|u|c)( |$)/.test(detail)),plan.join('\n'));
  // The class-level guard must be able to start from the class/unit index,
  // rather than materializing all schedule nodes before filtering.
  const branchPlan=(await stmt('EXPLAIN QUERY PLAN SELECT 1 FROM content_schedule_assignment_conflicts WHERE class_id=?','local-class').all()).results.map(row=>row.detail);
  assert.ok(branchPlan.some(detail=>/SEARCH u .*\(class_id=\?\)/.test(detail)),branchPlan.join('\n'));
  assert.ok(branchPlan.every(detail=>!/^SCAN (a|u|c)( |$)/.test(detail)),branchPlan.join('\n'));
});


test('lifecycle reads only the requested branch and batches pending assignment workflows',async t=>{
  const {contentLifecycleRoute}=await import('../cloudflare/content-lifecycle.js');
  const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());
  const db=app.db,teacher={id:'scope-teacher'},now=Date.now();
  const run=(q,...args)=>db.prepare(q).bind(...args).run();
  const first=(q,...args)=>db.prepare(q).bind(...args).first();
  await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',teacher.id,'scope@example.test','Teacher','s','h',now,now);
  await run('INSERT INTO workspace_states(user_id) VALUES(?)',teacher.id);
  await run("UPDATE lifecycle_policy SET active_protocol=2,writes_available=0 WHERE singleton=1");
  await run("UPDATE lifecycle_rollout SET stage='preview',release_id=?,schema_fingerprint=? WHERE singleton=1",'a'.repeat(64),'b'.repeat(24));
  await run("UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1");
  await run('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)','scope-class','Class',teacher.id,now);
  for(const id of ['scope-unit','other-unit']){
    await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)',id,'scope-class',id,0);
    await run('INSERT INTO unit_lessons(id,unit_id,base_title,created_at,updated_at) VALUES(?,?,?,?,?)',id+'-lesson',id,'Lesson',now,now);
    for(const suffix of ['-a','-b'])await run('INSERT INTO assignments(id,unit_id,title,position,instructions) VALUES(?,?,?,?,?)',id+suffix,id,'Assignment',0,'Record your response');
  }
  const queries=[];
  const env={DB:{prepare(sql){queries.push(sql);return db.prepare(sql);},batch:statements=>db.batch(statements)}};
  const call=async(kind,id,body,actor=teacher)=>{
    const path='/api/content/'+kind+'/'+id+'/lifecycle';
    return (await contentLifecycleRoute(new Request('https://test.example'+path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env,actor,path)).json();
  };
  let sequence=0;
  const publish=async(kind,id,recursive)=>{
    const snapshot=await call(kind,id);
    queries.length=0;
    return call(kind,id,{action:'publish',recursive,contract_version:1,client_request_id:'scope-'+(++sequence),
      expected_revision:snapshot.item.lifecycle_revision,expected_hierarchy_revision:snapshot.hierarchy_revision});
  };
  const graphReads=()=>queries.filter(q=>q.includes('SELECT * FROM units')||q.includes('JOIN effective_unit_lessons')||q.includes('JOIN effective_assignments'));
  const pendingReads=()=>queries.filter(q=>q.includes('FROM media_workflows'));
  queries.length=0;
  const leaf=await call('assignment','scope-unit-a');
  assert.equal(leaf.item.id,'scope-unit-a');
  assert.deepEqual(leaf.subtree_summary,{class:0,unit:0,lesson:0,assignment:1});
  assert.deepEqual(leaf.descendants,[]);
  assert.equal(graphReads().length,2);
  assert.ok(graphReads().some(q=>q.includes('WHERE a.id=? AND a.unit_id=?')));
  assert.ok(!graphReads().some(q=>q.includes('effective_unit_lessons')));
  queries.length=0;
  const lesson=await call('lesson','scope-unit-lesson');
  assert.equal(lesson.item.title,'Lesson');
  assert.deepEqual(lesson.descendants,[]);
  assert.equal(graphReads().length,2);
  assert.ok(graphReads().some(q=>q.includes('WHERE l.id=? AND l.unit_id=?')));
  assert.ok(!queries.some(q=>q.includes('FROM assignment_closures')));
  queries.length=0;
  const unit=await call('unit','scope-unit');
  assert.deepEqual(unit.descendants.map(n=>n.id).sort(),['scope-unit-a','scope-unit-b','scope-unit-lesson']);
  assert.deepEqual(unit.subtree_summary,{class:0,unit:1,lesson:1,assignment:2});
  assert.ok(graphReads().some(q=>q.includes('WHERE a.unit_id=?')));
  assert.ok(graphReads().some(q=>q.includes('WHERE l.unit_id=?')));
  const course=await call('class','scope-class');
  assert.deepEqual(course.subtree_summary,{class:1,unit:2,lesson:2,assignment:4});
  await assert.rejects(()=>call('assignment','scope-unit-a',null,{id:'not-owner'}),{code:'FORBIDDEN'});
  const workflow=(id,assignment,status,expiry)=>run(
    'INSERT INTO media_workflows(id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,status,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    id,teacher.id,id,'assignment',assignment,'assignment:'+assignment,'{}','fingerprint',status,expiry,now,now);
  await workflow('expired','scope-unit-a','ready',now-1000);
  await workflow('committed','scope-unit-b','committed',now+3600000);
  await workflow('pending','other-unit-a','uploading',now+3600000);
  await publish('unit','scope-unit',true);
  assert.equal(pendingReads().length,1);
  assert.ok(pendingReads()[0].includes('json_each(?)'));
  assert.equal((await first("SELECT publication_state FROM assignments WHERE id='scope-unit-b'")).publication_state,'published');
  await assert.rejects(()=>publish('class','scope-class',true),{code:'MEDIA_PENDING'});
  assert.equal(pendingReads().length,1);
  await run("UPDATE media_workflows SET status='discarded' WHERE id='pending'");
  await publish('class','scope-class',true);
  assert.equal(pendingReads().length,1);
  assert.equal((await first("SELECT publication_state FROM assignments WHERE id='other-unit-a'")).publication_state,'published');
  const plan=(await db.prepare('EXPLAIN QUERY PLAN '+pendingReads()[0]).bind(teacher.id,now,JSON.stringify(['scope-unit-a','other-unit-a'])).all()).results.map(row=>row.detail);
  assert.ok(plan.some(detail=>detail.includes('media_workflows_pending_assignment')&&detail.includes('assignment_id=?')),plan.join('\n'));
});


test('verified multipart receipt replay preserves metadata and rejects a stale session',async()=>{
  const app=await personalCloudflareFixture();
  try {
    const actor=await app.account('part-replay');
    await app.db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=?,writes_available=1 WHERE singleton=1').bind(Date.now()).run();
    const bytes=new Uint8Array([1,2,3,4]);
    const body={protocol_version:2,client_request_id:'stable-part-replay',kind:'reference',
      filename:'take.webm',mime:'video/webm',size:bytes.length,metadata:{duration:2,width:160,height:120},
      manifest:await buildContentManifest(new Blob([bytes]))};
    const wf=(await app.ok('/api/media/workflows',{cookie:actor.cookie,body},201)).workflow;
    const workflowRow=()=>app.db.prepare('SELECT * FROM media_workflows WHERE id=?').bind(wf.id).first();
    const reserved=await workflowRow();
    for(let i=0;i<10;i++){
      const replay=await app.ok('/api/media/workflows',{cookie:actor.cookie,body});
      assert.equal(replay.workflow.id,wf.id);
    }
    assert.deepEqual(await workflowRow(),reserved);
    const conflict=await app.api('/api/media/workflows',{cookie:actor.cookie,body:{...body,filename:'different.webm'}});
    assert.equal(conflict.status,409);
    const session=await app.ok(`/api/media/workflows/${wf.id}/uploads`,{cookie:actor.cookie,body:{}},201);
    const partPath=`/api/uploads/${session.upload_id}/parts/1`;
    const receipt=()=>app.db.prepare('SELECT * FROM upload_parts WHERE upload_id=? AND part_number=1').bind(session.upload_id).first();
    await app.ok(partPath,{cookie:actor.cookie,method:'PUT',body:bytes,headers:{'Content-Length':'4'}});
    const original=await receipt();
    assert.ok(original.verified_sha256 && original.verified_at);
    const recoveryPath='/api/uploads/by-request/'+body.client_request_id;
    const resume=await app.ok(recoveryPath,{cookie:actor.cookie});
    assert.equal(resume.workflow_generation,wf.generation);
    assert.equal(resume.upload_id,session.upload_id);
    assert.deepEqual(resume.verified_parts,[{part_number:1,number:1,size:4,etag:original.etag,sha256:original.verified_sha256}]);
    const outsider=await app.account('part-replay-outsider');
    assert.equal(await app.ok(recoveryPath,{cookie:outsider.cookie}),null);
    await app.db.prepare('UPDATE media_workflow_sessions SET expires_at=? WHERE upload_id=?').bind(Date.now()-1,session.upload_id).run();
    assert.deepEqual((await app.ok(recoveryPath,{cookie:actor.cookie})).verified_parts,[]);
    await app.db.prepare('UPDATE media_workflow_sessions SET expires_at=? WHERE upload_id=?').bind(Date.now()+86400000,session.upload_id).run();
    const args={uploadId:session.upload_id,workflowId:wf.id,number:1,etag:original.etag,
      size:original.size,digest:original.verified_sha256};
    // Test the real D1 persistence boundary with the same R2 ETag. The
    // provider may return a different ETag on re-upload, which is not a no-op.
    for(let i=0;i<10;i++){
      const replay=await persistUploadPart({DB:app.db},args);
      assert.equal(replay.accepted,true);
      assert.equal(replay.meta.changes,0);
      assert.equal(replay.meta.rows_written,0);
    }
    assert.deepEqual(await receipt(),original);
    const bad=await app.api(partPath,{cookie:actor.cookie,method:'PUT',body:new Uint8Array([4,3,2,1]),headers:{'Content-Length':'4'}});
    assert.equal(bad.status,422);
    assert.deepEqual(await receipt(),original);
    const completePath=`/api/uploads/${session.upload_id}/complete`;
    const complete=await app.ok(completePath,{cookie:actor.cookie,body:{}},201);
    const ready=await workflowRow();
    for(let i=0;i<10;i++)assert.deepEqual(await app.ok(completePath,{cookie:actor.cookie,body:{}}),complete);
    assert.deepEqual(await workflowRow(),ready);
    const stale=await persistUploadPart({DB:app.db},args);
    assert.equal(stale.accepted,false,'matching part data cannot bypass a closed session fence');
    assert.equal(stale.meta.changes,0);
    assert.deepEqual(await receipt(),original);
    const commitPath=`/api/media/workflows/${wf.id}/commit`;
    const committed=await app.ok(commitPath,{cookie:actor.cookie,body:{}});
    const committedRow=await workflowRow();
    for(let i=0;i<10;i++)assert.deepEqual(await app.ok(commitPath,{cookie:actor.cookie,body:{}}),committed);
    assert.deepEqual(await workflowRow(),committedRow);
    const recovered=await app.ok(recoveryPath,{cookie:actor.cookie});
    assert.equal(recovered.status,'committed');
    assert.equal(recovered.asset_id,committed.asset_id);
    assert.equal(recovered.workflow_generation,wf.generation);
    assert.deepEqual(recovered.verified_parts,[]);
  }finally{await app.close();}
});

test('multipart recovery renews a stale R2 receipt and finishes the original accepted submission', async t => {
  const app = await personalCloudflareFixture();
  t.after(() => app.close());
  const {student,assignment} = await setupPublishedUploadAssignment(app);
  const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();

  const requestId = 'stale-r2-receipt';
  const partRequests = [];
  const transport = createCloudflareMediaTransport({fetchImpl: async (path, options) => {
    const headers = new Headers(options.headers);
    headers.set('Cookie', student.cookie);
    let body = options.body;
    if (body instanceof Blob) {
      headers.set('Content-Length', String(body.size));
      partRequests.push(path);
      body = new Uint8Array(await body.arrayBuffer());
    }
    return app.mf.dispatchFetch('https://personal.test' + path, {...options,headers,body});
  }});
  const store = createBrowserMediaStore({indexedDB:new FakeIndexedDB(),accountId:student.id});
  const manager = createUploadManager({store,transport,accountId:student.id,protocolVersion:2,autoStart:false});
  t.after(() => manager.stop());
  const bytes = new Uint8Array([1,2,3,4]);
  await manager.enqueue({clientRequestId:requestId,blob:new Blob([bytes],{type:'video/webm'}),
    destination:{kind:'submission',assignment_id:assignment.id,content_revision_id:assignment.content_revision_id},
    metadata:{duration:2,width:160,height:120}});
  const {workflowId,workflowGeneration} = await manager.ensureWorkflow(requestId);
  const studentPath = `/api/student/assignments/${assignment.id}`;
  const {submission_contract:contract} = await app.ok(studentPath+'/final', {cookie:student.cookie});
  const accepted = await app.ok(studentPath+'/submit', {cookie:student.cookie,body:{protocol_version:2,
    submission_version:1,client_request_id:'accept-original-submission',content_revision_id:contract.content_revision_id,
    expected_generation:contract.expected_generation,expected_revision:contract.expected_revision,
    expected_writing_draft_revision:contract.writing_draft_revision,window_generation:contract.window_generation,
    window_revision:contract.lifecycle_revision,text:null,video:{workflow_id:workflowId,workflow_generation:workflowGeneration}}}, 202);
  const intent = () => first('SELECT * FROM submission_intents WHERE assignment_id=? AND student_id=?', assignment.id, student.id);
  const originalIntent = await intent();
  assert.equal(originalIntent.status, 'pending_media');

  const {upload_id:oldUploadId} = await transport.reserveDeferredUpload({workflowId});
  const oldPath = `/api/uploads/${oldUploadId}`;
  const originalPart = await app.ok(oldPath+'/parts/1', {cookie:student.cookie,method:'PUT',
    body:bytes,headers:{'Content-Length':String(bytes.length)}});
  const {object_key, multipart_id} = await first('SELECT object_key,multipart_id FROM uploads WHERE id=?', oldUploadId);
  const bucket = await app.mf.getR2Bucket('VIDEOS');
  // Overwrite the part in R2 without updating D1. Miniflare gives the same bytes
  // a new part ETag, reproducing a receipt whose part R2 can no longer assemble.
  const overwritten = await bucket.resumeMultipartUpload(object_key, multipart_id).uploadPart(1, bytes);
  assert.notEqual(overwritten.etag, originalPart.etag);
  const lookup = () => transport.findUploadByClientRequest({clientRequestId:requestId});
  assert.equal((await lookup()).verified_parts[0].etag, originalPart.etag);

  await manager.pumpQueue();
  const retry = await store.getJob(requestId);
  assert.equal(retry.errorCode, 'UPLOAD_EXPIRED');
  assert.equal(retry.renewUpload, true);
  assert.deepEqual(partRequests, [], 'the original resume skipped the recorded part');
  assert.deepEqual((await lookup()).verified_parts, []);
  assert.deepEqual(await intent(), originalIntent);
  const oldRetry = await app.api(oldPath+'/complete', {cookie:student.cookie,body:{}});
  assert.equal(oldRetry.status, 409);
  assert.equal((await oldRetry.json()).error.code, 'UPLOAD_EXPIRED');

  await manager.pumpQueue();
  const synced = await store.getJob(requestId);
  assert.equal(synced.status, 'synced', synced.lastError);
  const recovered = await lookup();
  assert.equal(recovered.status, 'committed');
  assert.equal(recovered.workflow_id, workflowId);
  assert.equal(recovered.workflow_generation, workflowGeneration);
  assert.notEqual(recovered.upload_id, oldUploadId);
  assert.deepEqual(partRequests, [`/api/uploads/${recovered.upload_id}/parts/1`]);
  assert.equal(synced.outcome.asset_id, recovered.asset_id);
  const lateRetry = await app.api(oldPath+'/complete', {cookie:student.cookie,body:{}});
  assert.equal(lateRetry.status, 409);
  assert.equal((await lateRetry.json()).error.code, 'UPLOAD_EXPIRED');
  const latePart = await app.api(oldPath+'/parts/1', {cookie:student.cookie,method:'PUT',
    body:bytes,headers:{'Content-Length':String(bytes.length)}});
  assert.equal(latePart.status, 409);
  assert.equal((await latePart.json()).error.code, 'UPLOAD_EXPIRED');
  assert.deepEqual(await lookup(), recovered);
  const ready = await intent();
  assert.equal(ready.id, originalIntent.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.selected_asset_id, recovered.asset_id);
  const revisions = (await app.db.prepare(`SELECT id FROM assignment_submission_revisions
    WHERE assignment_id=? AND student_id=?`).bind(assignment.id, student.id).all()).results;
  assert.deepEqual(revisions, [{id:accepted.bundle_id}]);
});

test('workspace initialization races converge and unchanged metadata preserves revision and write token',async()=>{
  const app=await personalCloudflareFixture();
  try {
    const teacher=await app.account('workspace-race');
    const env={DB:app.db};
    const initial=await Promise.all(Array.from({length:10},()=>teacherState(env,teacher.id)));
    for(const row of initial)assert.deepEqual(row,initial[0]);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM workspace_states WHERE user_id=?').bind(teacher.id).first()).n,1);
    const state={library:[],session:{marker:'metadata'}};
    const saved=await saveWorkspaceMetadata(env,teacher,{revision:initial[0].revision,state});
    const before=await teacherState(env,teacher.id);
    let written=0;
    const measured={DB:{prepare:sql=>app.db.prepare(sql),batch:async statements=>{
      const results=await app.db.batch(statements);
      written+=results.reduce((n,r)=>n+(r.meta.rows_written||0),0);
      return results;
    }}};
    for(let i=0;i<10;i++)assert.deepEqual(await saveWorkspaceMetadata(measured,teacher,{revision:saved.revision,state}),saved);
    assert.equal(written,0);
    assert.deepEqual(await teacherState(env,teacher.id),before);
    await assert.rejects(()=>saveWorkspaceMetadata(env,teacher,{revision:initial[0].revision,state}),e=>e.code==='STALE_WORKSPACE');
  }finally{await app.close();}
});
