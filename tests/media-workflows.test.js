import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import fixtures from './fixtures/media-workflows-v1.json' with {type: 'json'};

const bytes = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52,50]);
const media = (assignment, request = 'req-1', extras = {}) => ({
  client_request_id: request, kind: 'submission', assignment_id: assignment.id,
  filename: 'response.mp4', mime: 'video/mp4', size: bytes.length,
  metadata: {duration:3,width:160,height:120}, recording_source: 'recorded', ...extras,
});
async function classroom(app) {
  const teacher = await app.account('durable-teacher');
  const student = await app.account('durable-student');
  const peer = await app.account('durable-peer');
  const outsider = await app.account('durable-outsider');
  const course = await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Media workflow'}},201);
  const unit = await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
  const assignment = await app.ok('/api/assignments',{cookie:teacher.cookie,
    body:{unit_id:unit.id,name:'ASL response',description:'Record once'}},201);
  await app.ok('/api/classes/'+course.id+'/members',{cookie:teacher.cookie,
    body:{emails:[student.email,peer.email]}},201);
  return {teacher,student,peer,outsider,course,unit,assignment};
}
async function start(app, actor, body) {
  return app.ok('/api/media/workflows',{cookie:actor.cookie,body},201);
}
async function reserve(app, actor, id, status = 201) {
  return app.ok('/api/media/workflows/'+id+'/uploads',{cookie:actor.cookie,body:{}},status);
}
async function finish(app, actor, uploadId, code = 201) {
  await app.ok('/api/uploads/'+uploadId+'/parts/1',{cookie:actor.cookie,body:bytes,
    method:'PUT',headers:{'Content-Length':String(bytes.length)}});
  return app.ok('/api/uploads/'+uploadId+'/complete',{cookie:actor.cookie,method:'POST'},code);
}
async function error(app,path,options,status,code,message) {
  const response = await app.api(path,options);
  assert.equal(response.status,status,path);
  const body = await response.json();
  assert.equal(body.error?.code,code,JSON.stringify(body));
  if (message) assert.equal(body.error.message,message);
  return body;
}

test('protocol golden cases reserve, discover, complete, commit and repeat one canonical outcome', async () => {
  const app = await personalCloudflareFixture();
  try {
    const {student,teacher,peer,outsider,assignment} = await classroom(app);
    assert.equal(fixtures.version,1);
    const body = media(assignment);
    const initial = await start(app,student,body);
    const workflow = initial.workflow;
    assert.equal(workflow.kind,'submission');
    assert.equal(workflow.status,'reserved');
    assert.equal(workflow.destination_key,'submission:'+assignment.id+':'+student.id);
    assert.equal(workflow.generation,1);
    assert.equal(workflow.upload_id,null);
    assert.equal((await app.ok('/api/media/workflows',{cookie:student.cookie,body})).workflow.id,workflow.id);
    assert.deepEqual((await app.ok('/api/uploads/by-request/req-1',{cookie:student.cookie})),
      {workflow_id:workflow.id,upload_id:null,status:'reserved'});
    const conflict = fixtures.errors.find(entry => entry.name==='same-request-different-payload');
    await error(app,'/api/media/workflows',{cookie:student.cookie,
      body:{...body,filename:'different.mp4'}},conflict.status,
    conflict.body.error.code,conflict.body.error.message);
    assert.equal((await app.api('/api/media/workflows/'+workflow.id,
      {cookie:outsider.cookie})).status,404);
    const waitingStudent = await app.ok('/api/state?view=participating',{cookie:student.cookie});
    const waitingTeacher = await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const waitingPeer = await app.ok('/api/state?view=participating',{cookie:peer.cookie});
    assert.equal(waitingStudent.pending_media.some(row=>row.workflow_id===workflow.id),true);
    assert.equal(waitingTeacher.pending_media.some(row=>row.workflow_id===workflow.id),true);
    assert.equal(waitingPeer.pending_media.some(row=>row.workflow_id===workflow.id),false);
    const session = await reserve(app,student,workflow.id);
    assert.equal((await reserve(app,student,workflow.id,200)).upload_id,session.upload_id);
    assert.deepEqual((await app.ok('/api/uploads/by-request/req-1',{cookie:student.cookie})),
      {workflow_id:workflow.id,upload_id:session.upload_id,status:'uploading'});
    const ready = await finish(app,student,session.upload_id);
    assert.equal(ready.asset_id,(await app.ok('/api/media/workflows/'+workflow.id,{cookie:student.cookie})).workflow.asset_id);
    assert.equal((await app.api('/media/'+ready.asset_id,{cookie:student.cookie})).status,403);
    const replay = await app.ok('/api/uploads/'+session.upload_id+'/complete',
      {cookie:student.cookie,method:'POST'});
    assert.deepEqual(replay,{...ready});
    const result = await app.ok('/api/media/workflows/'+workflow.id+'/commit',
      {cookie:student.cookie,body:{}});
    assert.equal(result.status,'committed');
    assert.equal(result.asset_id,ready.asset_id);
    assert.deepEqual(await app.ok('/api/media/workflows/'+workflow.id+'/commit',
      {cookie:student.cookie,body:{}}),result);
    assert.equal((await app.api('/media/'+ready.asset_id,{cookie:student.cookie})).status,200);
    const final = await app.ok('/api/state?view=participating',{cookie:student.cookie});
    assert.equal(final.pending_media.some(row=>row.workflow_id===workflow.id),false);
    assert.equal(final.state.submissions.some(row=>row.asset_id===ready.asset_id),true);
    const count = await app.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE assignment_id=? AND participant_id=?')
      .bind(assignment.id,student.id).first();
    assert.equal(count.n,1);
  } finally {await app.close();}
});

test('latest destination head wins even when older bytes are already complete', async () => {
  const app = await personalCloudflareFixture();
  try {
    const {student,assignment} = await classroom(app);
    const first = (await start(app,student,media(assignment,'old'))).workflow;
    const firstSession = await reserve(app,student,first.id);
    await finish(app,student,firstSession.upload_id);
    const next = (await start(app,student,media(assignment,'new'))).workflow;
    assert.equal(next.generation,first.generation+1);
    assert.equal((await app.ok('/api/media/workflows/'+first.id,
      {cookie:student.cookie})).workflow.status,'superseded');
    const fixture = fixtures.errors.find(entry=>entry.name==='newer-workflow-wins');
    await error(app,'/api/media/workflows/'+first.id+'/commit',
      {cookie:student.cookie,body:{}},fixture.status,fixture.body.error.code,fixture.body.error.message);
    const secondSession = await reserve(app,student,next.id);
    const secondAsset = await finish(app,student,secondSession.upload_id);
    const committed = await app.ok('/api/media/workflows/'+next.id+'/commit',{cookie:student.cookie,body:{}});
    assert.equal(committed.asset_id,secondAsset.asset_id);
    const stored = await app.db.prepare('SELECT asset_id FROM submissions WHERE assignment_id=? AND participant_id=?')
      .bind(assignment.id,student.id).first();
    assert.equal(stored.asset_id,secondAsset.asset_id);
  } finally {await app.close();}
});

test('an expired pending multipart session restarts with the same durable identity', async () => {
  const app = await personalCloudflareFixture();
  try {
    const {student,assignment} = await classroom(app);
    const first = (await start(app,student,media(assignment,'session-retry'))).workflow;
    const session1 = await reserve(app,student,first.id);
    await app.db.prepare('UPDATE media_workflow_sessions SET expires_at=? WHERE upload_id=?')
      .bind(Date.now()-1,session1.upload_id).run();
    const session2 = await reserve(app,student,first.id);
    assert.notEqual(session1.upload_id,session2.upload_id);
    const status = await app.ok('/api/media/workflows/'+first.id,{cookie:student.cookie});
    assert.equal(status.workflow.id,first.id);
    assert.equal(status.workflow.generation,first.generation);
    assert.equal(status.workflow.upload_id,session2.upload_id);
    assert.equal((await app.db.prepare('SELECT state FROM uploads WHERE id=?')
      .bind(session1.upload_id).first()).state,'aborted');
    const complete = await finish(app,student,session2.upload_id);
    assert.equal((await app.ok('/api/media/workflows/'+first.id+'/commit',
      {cookie:student.cookie,body:{}})).asset_id,complete.asset_id);
  } finally {await app.close();}
});

test('pending audiences honor live enrollment and instructor-only library privacy', async () => {
  const app = await personalCloudflareFixture();
  try {
    const {student,teacher,peer,course,assignment} = await classroom(app);
    const w = (await start(app,student,media(assignment,'pending-scope'))).workflow;
    assert.equal((await app.ok('/api/lms/dashboard',{cookie:teacher.cookie}))
      .pending_media.some(entry=>entry.workflow_id===w.id),true);
    await app.db.prepare('DELETE FROM class_memberships WHERE class_id=? AND user_id=?')
      .bind(course.id,student.id).run();
    assert.equal((await app.ok('/api/state?view=participating',{cookie:student.cookie}))
      .pending_media.some(entry=>entry.workflow_id===w.id),false);
    const reference = (await start(app,teacher,{
      client_request_id:'private-lib',kind:'reference',filename:'teacher.mp4',mime:'video/mp4',
      size:bytes.length,metadata:{duration:3,width:160,height:120}})).workflow;
    assert.equal((await app.ok('/api/state?view=teaching',{cookie:peer.cookie}))
      .pending_media.some(entry=>entry.workflow_id===reference.id),false);
    const session = await reserve(app,teacher,reference.id);
    const completed = await finish(app,teacher,session.upload_id);
    assert.equal((await app.api('/media/'+completed.asset_id,{cookie:teacher.cookie})).status,403);
    await app.ok('/api/media/workflows/'+reference.id+'/commit',{cookie:teacher.cookie,body:{}});
    assert.equal((await app.api('/media/'+completed.asset_id,{cookie:teacher.cookie})).status,200);
  } finally {await app.close();}
});

test('discard is idempotent; locked student submissions cannot be replaced', async () => {
  const app = await personalCloudflareFixture();
  try {
    const {student,teacher,assignment} = await classroom(app);
    const obsolete = (await start(app,student,media(assignment,'obsolete'))).workflow;
    const session = await reserve(app,student,obsolete.id);
    const cancelled = await app.ok('/api/media/workflows/'+obsolete.id,
      {cookie:student.cookie,method:'DELETE'});
    assert.deepEqual(cancelled,{workflow_id:obsolete.id,status:'discarded'});
    assert.deepEqual(await app.ok('/api/media/workflows/'+obsolete.id,
      {cookie:student.cookie,method:'DELETE'}),cancelled);
    assert.equal((await app.db.prepare('SELECT state FROM uploads WHERE id=?').bind(session.upload_id).first()).state,'aborted');
    const fixture = fixtures.errors.find(entry=>entry.name==='discarded-workflow');
    await error(app,'/api/media/workflows/'+obsolete.id+'/commit',
      {cookie:student.cookie,body:{}},fixture.status,fixture.body.error.code,fixture.body.error.message);
    const uploaded = await app.upload(student,{kind:'submission',assignment_id:assignment.id});
    assert.ok(uploaded.upload_id);
    const current = await app.db.prepare('SELECT id,asset_id FROM submissions WHERE assignment_id=? AND participant_id=?')
      .bind(assignment.id,student.id).first();
    await app.ok('/api/teacher/review-in-progress',{cookie:teacher.cookie,
      body:{submission_id:current.id,asset_id:current.asset_id}});
    await error(app,'/api/media/workflows',{cookie:student.cookie,
      body:media(assignment,'blocked')},409,'DESTINATION_LOCKED');
    const legacy = await app.db.prepare("SELECT COUNT(*) AS n FROM uploads WHERE kind='submission' AND assignment_id=?")
      .bind(assignment.id).first();
    assert.ok(legacy.n>=2);
  } finally {await app.close();}
});
