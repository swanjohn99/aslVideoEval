import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {
  ReviewLifecycleError, saveReviewDone, markReviewStarted, resolveReviewMedia, projectReviewMedia,
  createReviewPublication, finalizeReviewPublication, cancelReviewPublication,
  reconcileReviewPublications, saveWorkspaceMetadata, publicReviewSnapshot
} from '../cloudflare/review-lifecycle.js';

// Run the feature tests against PR1's real migrated D1 schema.
async function fixture() {
  const base=await lifecycleMiniflareFixture(),db=base.db;
  const env={DB:db},teacher={id:'teacher-1'},outsider={id:'outsider'};
  const sql=(query,...args)=>db.prepare(query).bind(...args).run();
  const first=(query,...args)=>db.prepare(query).bind(...args).first();
  const list=async(query,...args)=>(await db.prepare(query).bind(...args).all()).results;
  const now=Date.now();
  for(const id of [teacher.id,outsider.id]){
    await sql('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',
      id,id+'@example.test',id,'s','hash',now,now);
    await sql('INSERT INTO workspace_states(user_id) VALUES(?)',id);
  }
  await sql('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)','c1','Review class',teacher.id,now);
  await sql('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','u1','c1','Unit',0);
  for(const [assignment,submission,asset] of [['a1','s1','source-1'],['a2','s2','source-2']]){
    await sql('INSERT INTO assignments(id,unit_id,title,position) VALUES(?,?,?,?)',assignment,'u1','Review',0);
    await sql('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      asset,outsider.id,'submission','media/'+asset,asset+'.webm','video/webm',20,JSON.stringify({duration:30}),now);
    await sql('INSERT INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at) VALUES(?,?,?,?,?,?)',
      submission,assignment,outsider.id,asset,'initial',now);
  }
  for(const [asset,kind] of [['clip-1','correction'],['clip-2','reference']]){
    await sql('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      asset,teacher.id,kind,'media/'+asset,asset+'.webm','video/webm',20,JSON.stringify({duration:3}),now);
  }
  for(const [workflow,kind,status,asset] of [['flow-1','correction','uploading',null],['flow-2','reference','committed','clip-2']]){
    await sql('INSERT INTO media_workflows ' +
      '(id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,status,generation,asset_id,expires_at,created_at,updated_at) ' +
      'VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      workflow,teacher.id,'req-'+workflow,kind,'a1','reference:'+teacher.id+':'+workflow,
      '{}','hash-'+workflow,status,1,asset,now+86400000,now,now);
  }
  const blank=()=>({feedback:[]});
  const note=(value='Visible correction')=>({feedback:[
    {id:'f1',start:2,end:2,note:value,private_note:'Never deliver this',clips:[]}
  ],private_note:'Confidential teacher note',position:4,student_id:'spoof',assignment_id:'wrong'});
  const clip=(workflow='flow-1',token='token-1')=>({feedback:[
    {id:'f1',start:3,end:3,note:'',private_note:'',clips:[
      {id:'clip',workflow_id:workflow,workflow_generation:1,attachment_token:token,title:'Try again'}
    ]}
  ]});
  const done=(review,{request='done-1',reviewId='s1',source='source-1',revision=0,kind='submission'}={})=>
    saveReviewDone(env,teacher,{submission_id:reviewId,asset_id:source,
      expected_edit_revision:revision,client_request_id:request,kind,review});
  const publish=(id='publication-1',revision=1,reviewId='s1')=>
    createReviewPublication(env,teacher,{publication_id:id,client_request_id:'publish-'+id,submission_id:reviewId,
      asset_id:reviewId==='s1'?'source-1':'source-2',edit_revision:revision});
  return {...base,db,env,teacher,outsider,sql,first,list,blank,note,clip,done,publish,close:base.close};
}
async function hasCode(call, code) {
  await assert.rejects(call, error => error instanceof ReviewLifecycleError && error.code === code);
}
test('blank Done locks without an empty marker, returns durable receipt and is idempotent', async () => {
  const a = await fixture();
  try {
    const input = {feedback: [{id: 'empty', start: 1, end: 1, note: '', private_note: '', clips: []}]};
    const ack = await a.done(input);
    assert.deepEqual(ack, {saved: true, acknowledged: true, review_id: 's1', edit_revision: 1, request_id: 'done-1'});
    assert.deepEqual(JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json).feedback, []);
    assert.equal((await a.first('SELECT in_progress_locked,version FROM submissions WHERE id=?', 's1')).in_progress_locked, 1);
    assert.deepEqual(await a.done(input), ack); // dropped HTTP acknowledgement
    assert.equal((await a.first('SELECT revision FROM workspace_states WHERE user_id=?', 'teacher-1')).revision, 1);
    await hasCode(() => a.done(a.note(), {request: 'done-1'}), 'IDEMPOTENCY_KEY_REUSED');
    await hasCode(() => a.done(a.note(), {request: 'new', revision: 0}), 'REVIEW_CONFLICT');
  } finally {await a.close();}
});
test('concurrent Done requests fence all dependent writes; unrelated videos have distinct revisions', async () => {
  const a = await fixture();
  try {
    const responses = await Promise.allSettled([
      a.done(a.note('A'), {request: 'r-a'}),
      a.done(a.note('B'), {request: 'r-b'})
    ]);
    assert.equal(responses.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(responses.filter(result => result.status === 'rejected').length, 1);
    assert.equal((await a.first("SELECT COUNT(*) AS n FROM lifecycle_operations WHERE operation='review_done'")).n, 1);
    assert.equal((await a.first('SELECT revision FROM workspace_states WHERE user_id=?', 'teacher-1')).revision, 1);
    const two = await a.done(a.note('Other'), {request: 'r-c', reviewId: 's2', source: 'source-2'});
    assert.equal(two.edit_revision, 1);
    assert.equal((await a.first('SELECT review_edit_revision FROM submissions WHERE id=?', 's1')).review_edit_revision, 1);
    assert.equal((await a.first('SELECT review_edit_revision FROM submissions WHERE id=?', 's2')).review_edit_revision, 1);
    await hasCode(() => a.done(a.note(), {request: 'stale', reviewId: 's1', source: 'source-2'}), 'REVIEW_CONFLICT');
    await hasCode(() => a.done(a.note(), {request: 'outsider', revision: 1, kind: 'inbox'}), 'FORBIDDEN');
  } finally {await a.close();}
});
test('committed media attaches before Done; pending media resolves later without rewriting workflow refs', async () => {
  const a = await fixture();
  try {
    await a.done(a.clip('flow-2', 'token-2'));
    let bindings = await projectReviewMedia(a.env, 'student', 's1');
    assert.equal(bindings[0].state, 'ready');
    assert.equal(bindings[0].asset_id, 'clip-2');
    const review = JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json);
    assert.equal(review.feedback[0].clips[0].workflow_id, 'flow-2');

    await a.done(a.clip(), {request: 'd2', reviewId: 's2', source: 'source-2'});
    assert.equal((await projectReviewMedia(a.env, 'student', 's2'))[0].state, 'pending');
    await a.sql("UPDATE media_workflows SET status='committed',asset_id=? WHERE id=?", 'clip-1', 'flow-1');
    assert.equal((await resolveReviewMedia(a.env, {workflowId: 'flow-1'})).resolved, 1);
    bindings = await projectReviewMedia(a.env, 'student', 's2');
    assert.equal(bindings[0].asset_id, 'clip-1');
    assert.equal(bindings[0].state, 'ready');
    assert.equal(JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's2')).review_json)
      .feedback[0].clips[0].asset_id, undefined);
  } finally {await a.close();}
});
test('replaced/deleted tokens cannot be restored by late uploads', async () => {
  const a = await fixture();
  try {
    await a.done(a.clip());
    await a.done(a.blank(), {request: 'remove', revision: 1});
    await a.sql("UPDATE media_workflows SET status='committed',asset_id='clip-1' WHERE id='flow-1'");
    assert.equal((await resolveReviewMedia(a.env, {workflowId: 'flow-1'})).resolved, 0);
    assert.equal((await projectReviewMedia(a.env, 'student', 's1')).length, 0);
    await a.done(a.clip('flow-2', 'replacement'), {request: 'replace', revision: 2});
    assert.equal((await projectReviewMedia(a.env, 'student', 's1'))[0].asset_id, 'clip-2');
    assert.equal((await resolveReviewMedia(a.env, {workflowId: 'flow-1'})).resolved, 0);
  } finally {await a.close();}
});
test('queued Publish freezes, resumes on commit, then finalizes exactly once and hides private notes', async () => {
  const a = await fixture();
  try {
    await a.done({...a.clip(), private_note: 'secret'});
    const queued = await a.publish();
    assert.equal(queued.status, 'pending');
    assert.equal(queued.http_status, 202);
    await hasCode(() => a.done(a.note(), {request: 'frozen', revision: 1}), 'PUBLICATION_PENDING');
    assert.equal((await a.first('SELECT published FROM submissions WHERE id=?', 's1')).published, 0);
    await a.sql("UPDATE media_workflows SET status='committed',asset_id='clip-1' WHERE id='flow-1'");
    assert.equal((await resolveReviewMedia(a.env, {workflowId: 'flow-1'})).resolved, 1);
    const delivered = await reconcileReviewPublications(a.env, a.teacher);
    assert.equal(delivered[0].status, 'published');
    const published = await a.first('SELECT * FROM review_publications WHERE id=?', 'publication-1');
    const publicDoc = JSON.parse(published.frozen_snapshot_json);
    assert.equal(JSON.stringify(publicDoc).includes('secret'), false);
    assert.equal(publicReviewSnapshot(a.note()).feedback[0].private_note, undefined);
    const source = await a.first('SELECT * FROM submissions WHERE id=?', 's1');
    assert.equal(source.published, 1);
    assert.equal(source.submission_locked, 1);
    assert.equal(source.in_progress_locked, 1);
    assert.equal(source.publish_id, 'publication-1');
    assert.equal((await a.publish()).status, 'pending'); // replay returns the original 202 receipt
    assert.equal((await finalizeReviewPublication(a.env, a.teacher, 'publication-1')).status, 'published');
    assert.equal((await cancelReviewPublication(a.env, a.teacher, 'publication-1')).cancelled, false);
  } finally {await a.close();}
});
test('terminal workflow failure blocks; cancellation unlocks editing, not submission lock', async () => {
  const a = await fixture();
  try {
    await a.done(a.clip());
    await a.publish();
    await a.sql("UPDATE media_workflows SET status='expired' WHERE id='flow-1'");
    assert.equal((await finalizeReviewPublication(a.env, a.teacher, 'publication-1')).status, 'blocked');
    await hasCode(() => a.done(a.note(), {revision: 1, request: 'during-block'}), 'PUBLICATION_PENDING');
    const cancelled = await cancelReviewPublication(a.env, a.teacher, 'publication-1');
    assert.equal(cancelled.cancelled, true);
    assert.equal((await a.first('SELECT in_progress_locked FROM submissions WHERE id=?', 's1')).in_progress_locked, 1);
    assert.equal((await a.done(a.note(), {revision: 1, request: 'after-cancel'})).edit_revision, 2);
  } finally {await a.close();}
});
test('publication versus cancellation has one winner (no cancelled publication can publish)', async () => {
  const a = await fixture();
  try {
    await a.done(a.note());
    // Save publication, but its text-only review may publish immediately.
    const pub = await a.publish();
    assert.equal(pub.status, 'published');
    const [cancel, finalize] = await Promise.all([
      cancelReviewPublication(a.env, a.teacher, 'publication-1'),
      finalizeReviewPublication(a.env, a.teacher, 'publication-1')
    ]);
    assert.equal(cancel.cancelled, false);
    assert.equal(finalize.status, 'published');
    assert.equal((await a.first('SELECT status FROM review_publications WHERE id=?', 'publication-1')).status, 'published');
  } finally {await a.close();}
});
test('metadata workspace save keeps ownership, asset and revision validation without feedback writes', async () => {
  const a = await fixture();
  try {
    await a.done(a.note());
    const prior = (await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json;
    await a.sql("UPDATE workspace_states SET library_json=? WHERE user_id=?", JSON.stringify([
      {id: 'library-entry', title: 'Example', description: 'Saved at Done', asset_id: 'clip-1'}
    ]), a.teacher.id);
    const metadata = {library: [{id: 'library-entry',title: 'Example',description: 'Caption',asset_id: 'clip-1'}],
      session: {focus: 'a1'}, assignments: [{id: 'a1'}], submissions: [
        {id: 's1', feedback: [{id: 'forged', note: 'Overwrite'}]}
      ]};
    const saved = await saveWorkspaceMetadata(a.env, a.teacher, {state: metadata, revision: 1});
    assert.equal(saved.revision, 2);
    assert.equal((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json, prior);
    await hasCode(() => saveWorkspaceMetadata(a.env, a.teacher, {state: metadata, revision: 1}), 'STALE_WORKSPACE');
    await hasCode(() => saveWorkspaceMetadata(a.env, a.outsider, {state: metadata, revision: 0}), 'FORBIDDEN');
    await hasCode(() => saveWorkspaceMetadata(a.env, a.teacher, {state: {...metadata, library: [
      {id:'bad', title:'Bad', asset_id:'source-1'}]}, revision: 2}), 'MEDIA_UNAVAILABLE');
  } finally {await a.close();}
});

test('later Done keeps Ready status and snapshots library captions independent of later edits', async () => {
  const a = await fixture();
  try {
    await a.sql('UPDATE workspace_states SET library_json=? WHERE user_id=?', JSON.stringify([
      {id: 'l1', title: 'Teacher clip', description: 'Caption at Done', asset_id: 'clip-1'}
    ]), a.teacher.id);
    const doc = {feedback: [{
      id: 'f1', start: 4, end: 4, note: '', clips: [
        {id: 'c1', asset_id: 'clip-1', library_id: 'l1', title: 'Feedback'}
      ]
    }]};
    await a.done(doc);
    const recorded = JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json);
    assert.equal(recorded.feedback[0].clips[0].subtitle, 'Caption at Done');
    await a.sql('UPDATE workspace_states SET library_json=? WHERE user_id=?', JSON.stringify([
      {id: 'l1', title: 'Teacher clip', description: 'Changed later', asset_id: 'clip-1'}
    ]), a.teacher.id);
    const ready = await a.done({...doc, status: 'Ready'}, {request: 'again', revision: 1});
    assert.equal(ready.edit_revision, 2);
    await a.done({feedback: doc.feedback}, {request: 'again-again', revision: 2});
    const saved = JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json);
    assert.equal(saved.status, 'Ready');
    assert.equal(saved.feedback[0].clips[0].subtitle, 'Caption at Done');
    const publication = await a.publish('captions', 3);
    assert.equal(publication.status, 'published');
    const pub = await a.first('SELECT frozen_snapshot_json FROM review_publications WHERE id=?', 'captions');
    assert.equal(JSON.parse(pub.frozen_snapshot_json).feedback[0].clips[0].subtitle, 'Caption at Done');
  } finally {await a.close();}
});
test('teacher inbox Done saves without student lock and publishes through the same state machine', async () => {
  const a = await fixture();
  try {
    await a.sql('INSERT INTO uploads(id,owner_id,kind,assignment_id,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      'inbox-1',a.teacher.id,'assignment_inbox','a1','source-1','media/source-1','multipart','teacher.webm','video/webm',20,'{}',Date.now());
    await a.sql('INSERT INTO assignment_inbox_reviews(id,assignment_id,teacher_id,filename,asset_id,render_key,created_at) VALUES(?,?,?,?,?,?,?)',
      'inbox-1','a1',a.teacher.id,'teacher.webm','source-1','initial',Date.now());
    const ack = await a.done(a.note(), {request:'inbox-done', reviewId:'inbox-1', source:'source-1', kind:'inbox'});
    assert.equal(ack.edit_revision, 1);
    assert.equal((await a.first('SELECT review_edit_revision FROM assignment_inbox_reviews WHERE id=?', 'inbox-1')).review_edit_revision, 1);
    const result = await createReviewPublication(a.env, a.teacher, {publication_id:'inbox-pub',
      submission_id:'inbox-1', asset_id:'source-1', kind:'inbox', edit_revision:1});
    assert.equal(result.status, 'published');
    assert.equal((await a.first('SELECT published FROM assignment_inbox_reviews WHERE id=?', 'inbox-1')).published, 1);
  } finally {await a.close();}
});

test('workflow-bound clips ignore caller asset IDs and never grant uncommitted media', async () => {
  const a = await fixture();
  try {
    const review = a.clip();
    review.feedback[0].clips[0].asset_id = 'clip-2';
    await a.done(review);
    const persisted = JSON.parse((await a.first('SELECT review_json FROM submissions WHERE id=?', 's1')).review_json);
    assert.equal(persisted.feedback[0].clips[0].asset_id, undefined);
    const bindings = await projectReviewMedia(a.env, 'student', 's1');
    assert.equal(bindings[0].asset_id, null);
    assert.equal(bindings[0].state, 'pending');
  } finally {await a.close();}
});

test('local first Done marks in progress without writing the review document',async()=>{
  const a=await fixture();
  try {
    const result=await markReviewStarted(a.env,a.teacher,{submission_id:'s1',asset_id:'source-1'});
    assert.equal(result.started,true);
    const source=await a.first('SELECT in_progress_locked,review_edit_revision,review_json FROM submissions WHERE id=?','s1');
    assert.equal(source.in_progress_locked,1);
    assert.equal(source.review_edit_revision,0);
    assert.equal(source.review_json,'{}');
    await markReviewStarted(a.env,a.teacher,{submission_id:'s1',asset_id:'source-1'});
    await hasCode(()=>markReviewStarted(a.env,a.outsider,{submission_id:'s1',asset_id:'source-1'}),'FORBIDDEN');
  }finally{await a.close();}
});
test('destructive Save overwrites all timestamps, notes and clips despite stale client revision',async()=>{
  const a=await fixture();
  try {
    const original=await saveReviewDone(a.env,a.teacher,{
      submission_id:'s1',asset_id:'source-1',client_request_id:'save-original',
      expected_edit_revision:0,overwrite:true,review_updated_at_ms:1700000001000,review:a.note('old')});
    assert.equal(original.review_updated_at_ms,1700000001000);
    const replacement=await saveReviewDone(a.env,a.teacher,{
      submission_id:'s1',asset_id:'source-1',client_request_id:'save-newer',
      expected_edit_revision:0,overwrite:true,review_updated_at_ms:1700000005000,
      review:{status:'In progress',feedback:[{id:'different',start:5,end:5,note:'new text',clips:[]}]}});
    assert.equal(replacement.edit_revision,2);
    const row=await a.first('SELECT review_json,review_edit_revision,review_updated_at_ms FROM submissions WHERE id=?','s1');
    const parsed=JSON.parse(row.review_json);
    assert.deepEqual(parsed.feedback.map(x=>x.id),['different'],'prior timestamps are removed, not merged');
    assert.equal(parsed.feedback[0].note,'new text');
    assert.equal(row.review_updated_at_ms,1700000005000);
    assert.equal(row.review_edit_revision,2);
    assert.equal((await a.list('SELECT * FROM review_media_bindings WHERE review_id=?','s1')).length,0);
    await hasCode(()=>saveReviewDone(a.env,a.outsider,{
      submission_id:'s1',asset_id:'source-1',client_request_id:'save-outsider',
      overwrite:true,review_updated_at_ms:1700000006000,review:a.note()}),'FORBIDDEN');
  }finally{await a.close();}
});
