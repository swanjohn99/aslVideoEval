import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {
  finalizeStudentSubmission, commitStudentDraftMedia, registerStudentDraftWorkflow,
  startStudentTimedAttempt, reserveStudentDraftWorkflow, discardStudentDraftWorkflow,
  resetStudentTimedAttempt, projectFinalSubmissionTiles, teacherCanPlayFinalMedia
} from '../cloudflare/student-submissions.js';

// D1-compatible, atomic SQLite harness: verifies actual SQL/CAS fences without
// editing the production migration ownership of foundation PR 1.
function fixture({timed = false, maxAttempts = 3} = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec([
    'PRAGMA foreign_keys=ON;',
    'CREATE TABLE users(id TEXT PRIMARY KEY,display_name TEXT);',
    'CREATE TABLE classes(id TEXT PRIMARY KEY,owner_id TEXT,starts_at INTEGER,ends_at INTEGER);',
    'CREATE TABLE class_memberships(class_id TEXT,user_id TEXT);',
    'CREATE TABLE units(id TEXT PRIMARY KEY,class_id TEXT,starts_at INTEGER);',
    'CREATE TABLE assignments(id TEXT PRIMARY KEY,unit_id TEXT,title TEXT,extra_time_seconds INTEGER,video_asset_id TEXT,max_attempts INTEGER,has_submissions INTEGER DEFAULT 0,release_at INTEGER,closes_at INTEGER,archived_at INTEGER);',
    'CREATE TABLE assets(id TEXT PRIMARY KEY,metadata_json TEXT,object_key TEXT);',
    'CREATE TABLE media_destination_heads(destination_key TEXT PRIMARY KEY,generation INTEGER,latest_workflow_id TEXT,committed_workflow_id TEXT,committed_asset_id TEXT,updated_at INTEGER);',
    'CREATE TABLE media_workflows(id TEXT PRIMARY KEY,owner_id TEXT,client_request_id TEXT,assignment_id TEXT,kind TEXT,destination_key TEXT,generation INTEGER,status TEXT,request_json TEXT,request_fingerprint TEXT,expected_asset_id TEXT,expires_at INTEGER,created_at INTEGER,current_upload_id TEXT,asset_id TEXT,updated_at INTEGER,protocol_version INTEGER DEFAULT 2,content_manifest_json TEXT,UNIQUE(owner_id,client_request_id));',
    'CREATE TABLE media_workflow_grants(workflow_id TEXT,grantee_id TEXT,relationship TEXT,created_at INTEGER DEFAULT 0);',
    'CREATE TABLE uploads(id TEXT PRIMARY KEY,asset_id TEXT,state TEXT,recording_source TEXT,evaluation_manifest_json TEXT,evaluation_attempt_id TEXT,assignment_id TEXT,owner_id TEXT,kind TEXT);',
    "CREATE TABLE evaluation_attempts(id TEXT PRIMARY KEY,request_id TEXT,assignment_id TEXT,participant_id TEXT,status TEXT NOT NULL DEFAULT 'started',started_at INTEGER,submitted_at INTEGER,attempt_count INTEGER,teacher_asset_id TEXT,teacher_duration INTEGER,extra_time_seconds INTEGER,UNIQUE(assignment_id,participant_id));",
    "CREATE TABLE submission_intents(id TEXT PRIMARY KEY,assignment_id TEXT,student_id TEXT,client_request_id TEXT,workflow_id TEXT,workflow_generation INTEGER,timed_attempt_id TEXT,selected_asset_id TEXT,source TEXT CHECK(source IN ('manual','last_attempt','legacy')),status TEXT CHECK(status IN ('pending_media','ready','media_failed')),failure_code TEXT,submitted_at INTEGER,created_at INTEGER,updated_at INTEGER,UNIQUE(assignment_id,student_id),UNIQUE(student_id,client_request_id));",
    "CREATE TABLE timed_attempt_takes(id TEXT PRIMARY KEY,evaluation_attempt_id TEXT,attempt_number INTEGER,teacher_asset_id TEXT,workflow_id TEXT,workflow_generation INTEGER,recording_asset_id TEXT,status TEXT CHECK(status IN ('recording','completed','abandoned','submitted')),started_at INTEGER,completed_at INTEGER,timer_deadline_at INTEGER,UNIQUE(evaluation_attempt_id,attempt_number));",
    "CREATE TABLE lifecycle_operations(actor_id TEXT,client_request_id TEXT,operation TEXT,target_kind TEXT,target_id TEXT,canonical_request_sha256 TEXT,acknowledgement_json TEXT,created_at INTEGER,PRIMARY KEY(actor_id,client_request_id));",
    "CREATE TABLE review_publications(id TEXT PRIMARY KEY,review_kind TEXT,review_id TEXT,status TEXT,updated_at INTEGER,cancelled_at INTEGER);",
    "CREATE TABLE review_media_bindings(id TEXT PRIMARY KEY,review_kind TEXT,review_id TEXT);",
    // The isolated D1-compatible service harness also requires the generic
    // event journal and monotonic lock schema used by production migrations.
    'CREATE TABLE media_replacement_locks(destination_key TEXT PRIMARY KEY,locked_at INTEGER NOT NULL,trigger_kind TEXT NOT NULL,triggered_by TEXT);',
    "CREATE TABLE media_lifecycle_events(id INTEGER PRIMARY KEY,event_type TEXT NOT NULL CHECK(event_type IN ('UPLOAD_STARTED','UPLOAD_COMPLETED','REPLACEMENT_STARTED','REPLACEMENT_COMPLETED','REPLACEMENT_NOT_ALLOWED')),destination_key TEXT NOT NULL,workflow_id TEXT,generation INTEGER,actor_id TEXT,asset_id TEXT,superseded_asset_id TEXT,occurred_at INTEGER NOT NULL,trigger_kind TEXT,UNIQUE(workflow_id,event_type));",
    "CREATE UNIQUE INDEX media_lifecycle_one_start ON media_lifecycle_events(workflow_id) WHERE event_type IN ('UPLOAD_STARTED','REPLACEMENT_STARTED');",
    "CREATE UNIQUE INDEX media_lifecycle_one_completion ON media_lifecycle_events(workflow_id) WHERE event_type IN ('UPLOAD_COMPLETED','REPLACEMENT_COMPLETED');",
    "CREATE UNIQUE INDEX media_lifecycle_one_lock ON media_lifecycle_events(destination_key) WHERE event_type='REPLACEMENT_NOT_ALLOWED';",
    "CREATE TRIGGER media_replacement_locks_log_first_event AFTER INSERT ON media_replacement_locks BEGIN INSERT OR IGNORE INTO media_lifecycle_events(event_type,destination_key,actor_id,occurred_at,trigger_kind) VALUES ('REPLACEMENT_NOT_ALLOWED',NEW.destination_key,NEW.triggered_by,NEW.locked_at,NEW.trigger_kind); END;",
    "CREATE TABLE submissions(id TEXT PRIMARY KEY,assignment_id TEXT,participant_id TEXT,asset_id TEXT,render_key TEXT,created_at INTEGER,recording_source TEXT,timed_playback_json TEXT,published INTEGER DEFAULT 0,in_progress_locked INTEGER DEFAULT 0,submission_locked INTEGER DEFAULT 0,evaluated_asset_id TEXT,UNIQUE(assignment_id,participant_id));",
    'CREATE TABLE object_deletions(object_key TEXT PRIMARY KEY,created_at INTEGER NOT NULL);',
    'CREATE TABLE workspace_states(user_id TEXT PRIMARY KEY,revision INTEGER DEFAULT 0);'
  ].join('\n'));
  const sql = (statement, ...args) => sqlite.prepare(statement).run(...args);
  const get = (statement, ...args) => sqlite.prepare(statement).get(...args);
  let queue = Promise.resolve();
  const env = {DB: {
    prepare(statement) {
      return {bind(...params) {
        return {
          first: async () => get(statement, ...params) || null,
          all: async () => ({results: sqlite.prepare(statement).all(...params)}),
          run: async () => {
            const result = sql(statement, ...params);
            return {meta: {changes: result.changes}};
          }
        };
      }};
    },
    async batch(statements) {
      // D1 serializes atomic batches; queue transactions in the test harness too.
      const previous = queue;
      let release;
      queue = new Promise(resolve => { release = resolve; });
      await previous;
      try {
        sqlite.exec('BEGIN IMMEDIATE');
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      } finally {
        release();
      }
    }
  }};
  const teacher = {id:'teacher'}, student = {id:'student'}, outsider = {id:'outsider'};
  sql("INSERT INTO users VALUES ('teacher','Teacher'),('student','Student'),('outsider','Outsider')");
  sql("INSERT INTO classes(id,owner_id) VALUES('class','teacher')");
  sql("INSERT INTO class_memberships VALUES('class','student')");
  sql("INSERT INTO units(id,class_id) VALUES('unit','class')");
  sql('INSERT INTO assignments(id,unit_id,title,extra_time_seconds,video_asset_id,max_attempts,release_at) VALUES(?,?,?,?,?,?,?)',
    'assignment','unit','ASL submission',timed ? 10 : null,timed ? 'prompt' : null,maxAttempts,Date.now()-1000);
  sql("INSERT INTO workspace_states VALUES('teacher',0)");
  sql("INSERT INTO workspace_states VALUES('student',0)");
  if (timed) sql("INSERT INTO assets(id,metadata_json) VALUES('prompt',?)",JSON.stringify({duration:60}));
  let serial = 0;
  function workflow({attemptId = null, takeId = null, id, makeHead = true, status = 'uploading'} = {}) {
    const number = ++serial;
    const workflowId = id || 'workflow-' + number;
    const assetId = 'asset-' + number;
    const uploadId = 'upload-' + number;
    const key = 'submission:assignment:student';
    const generation = number;
    const manifest = attemptId ? JSON.stringify({version:2,format:'separate',teacher_asset_id:'prompt',
      teacher_duration:60,extra_time_seconds:10,teacher_start_offset_seconds:0}) : null;
    sql('INSERT INTO uploads(id,asset_id,state,recording_source,evaluation_manifest_json,evaluation_attempt_id,assignment_id,owner_id,kind) VALUES(?,?,?,?,?,?,?,?,?)',
      uploadId,assetId,'pending','recorded',manifest,attemptId,'assignment',student.id,'submission');
    sql('INSERT INTO media_workflows(id,owner_id,assignment_id,kind,destination_key,generation,status,request_json,current_upload_id,asset_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      workflowId,student.id,'assignment','submission',key,generation,status,JSON.stringify({evaluation_attempt_id:attemptId,timed_take_id:takeId}),uploadId,null,Date.now());
    if (makeHead) {
      sql('INSERT INTO media_destination_heads(destination_key,generation,latest_workflow_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(destination_key) DO UPDATE SET generation=excluded.generation,latest_workflow_id=excluded.latest_workflow_id,updated_at=excluded.updated_at',
        key,generation,workflowId,Date.now());
    }
    sql("INSERT INTO media_workflow_grants(workflow_id,grantee_id,relationship) VALUES(?,?,'teacher')",workflowId,'teacher');
    function bytesReady() {
      sql("INSERT OR IGNORE INTO assets(id,metadata_json,object_key) VALUES(?,?,?)",assetId,JSON.stringify({duration:3}),'objects/'+assetId);
      sql("UPDATE uploads SET state='complete' WHERE id=?",uploadId);
      sql("UPDATE media_workflows SET status='ready',asset_id=? WHERE id=?",assetId,workflowId);
    }
    return {id:workflowId,assetId,uploadId,bytesReady,generation};
  }
  const start = request_id => startStudentTimedAttempt(env,student,{protocol_version:2,client_request_id:request_id,assignment_id:'assignment'});
  const submit = (w, request_id = 'submit-1') => finalizeStudentSubmission(env,student,
    {protocol_version:2,client_request_id:request_id,assignment_id:'assignment',workflow_id:w?.id,workflow_generation:w?.generation});
  const finish = w => commitStudentDraftMedia(env,student,{workflow_id:w.id});
  const tiles = view => projectFinalSubmissionTiles(env,view === 'participating' ? student : teacher,view);
  const rows = table => sqlite.prepare('SELECT * FROM '+table).all();
  return {sqlite,env,teacher,student,outsider,workflow,start,submit,finish,tiles,rows,get,sql};
}

test('Submit before byte completion makes one pending tile, then attaches the same intent ID', async () => {
  const f = fixture();
  try {
    const w = f.workflow();
    const intent = await f.submit(w);
    assert.equal(intent.ready,false);
    assert.equal((await f.tiles('teaching')).length,1);
    assert.equal((await f.tiles('teaching'))[0].asset_id,null);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w.assetId),false);
    w.bytesReady();
    assert.equal((await f.finish(w)).attached,true);
    const tile = (await f.tiles('teaching'))[0];
    assert.equal(tile.id,intent.intent_id);
    assert.equal(tile.asset_id,w.assetId);
    assert.equal(f.rows('submissions')[0].id,intent.intent_id);
    assert.equal(f.get("SELECT has_submissions FROM assignments WHERE id='assignment'").has_submissions,1);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w.assetId),true);
  } finally {f.sqlite.close();}
});

test('committing bytes first stays private until Submit, then attaches immediately', async () => {
  const f = fixture();
  try {
    const w = f.workflow(); w.bytesReady();
    await f.finish(w);
    assert.deepEqual(await f.tiles('teaching'),[]);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w.assetId),false);
    const intent = await f.submit(w);
    assert.equal(intent.ready,true);
    assert.equal(f.rows('submissions').length,1);
  } finally {f.sqlite.close();}
});

test('duplicate and simultaneous Submit requests result in one active intent and one submission', async () => {
  const f = fixture();
  try {
    const w = f.workflow(); w.bytesReady(); await f.finish(w);
    const [a,b] = await Promise.all([f.submit(w),f.submit(w)]);
    assert.equal(a.intent_id,b.intent_id);
    assert.equal(f.rows('submission_intents').length,1);
    assert.equal(f.rows('submissions').length,1);
    assert.equal((await f.submit(w)).submission_id,a.intent_id);
    assert.equal((await f.tiles('participating')).length,1);
  } finally {f.sqlite.close();}
});

test('selected workflow cannot be discarded, and a non-current workflow cannot attach', async () => {
  const f = fixture();
  try {
    const winner = f.workflow();
    const intent = await f.submit(winner);
    assert.equal(intent.ready,false);
    await assert.rejects(() => discardStudentDraftWorkflow(f.env,f.student,winner.id),{code:'SUBMISSION_FINALIZED'});
    const loser = f.workflow({makeHead:false});
    await assert.rejects(() => registerStudentDraftWorkflow(f.env,f.student,{workflow_id:loser.id}),{code:'STALE_DESTINATION'});
    loser.bytesReady();
    await assert.rejects(() => f.finish(loser),{code:'STALE_DESTINATION'});
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',winner.uploadId).state,'pending');
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',loser.uploadId).state,'complete');
  } finally {f.sqlite.close();}
});


test('re-record replaces one visible submission until Done, then fails atomically', async () => {
  const f=fixture();
  try {
    const first=f.workflow();
    first.bytesReady();
    await f.finish(first);
    const initial=await f.submit(first,'save-1');
    assert.equal(initial.ready,true);
    assert.equal((await f.tiles('teaching')).length,1);
    const second=f.workflow();
    second.bytesReady();
    await f.finish(second); // Uploading an unselected take never exposes it to the teacher.
    assert.equal((await f.tiles('teaching'))[0].asset_id,first.assetId);
    const replaced=await f.submit(second,'save-2');
    assert.equal(replaced.intent_id,initial.intent_id);
    assert.equal(replaced.ready,true);
    assert.equal(f.rows('submissions').length,1);
    assert.equal(f.rows('submissions')[0].asset_id,second.assetId);
    assert.equal(f.rows('submission_intents').length,1);
    assert.equal((await f.tiles('teaching'))[0].asset_id,second.assetId);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,first.assetId),false);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,second.assetId),true);
    await assert.rejects(f.submit(first,'save-1'),{code:'STALE_DESTINATION'});
    f.sql('UPDATE submissions SET in_progress_locked=1 WHERE id=?',replaced.intent_id);
    const third=f.workflow();
    await assert.rejects(f.submit(third,'save-3'),{code:'SUBMISSION_LOCKED'});
    assert.equal(f.rows('submissions')[0].asset_id,second.assetId);
    assert.equal(f.rows('submission_intents')[0].client_request_id,'save-2');
  } finally {f.sqlite.close();}
});

test('guarded begin allows another take after Submit until teacher locks the review', async () => {
  const f = fixture();
  try {
    const manifest = {version:1,part_size:10485760,total_size:10,sha256_parts:['0'.repeat(64)]};
    const request = {protocol_version:2,assignment_id:'assignment',client_request_id:'begin-1',content_manifest:manifest,request:{filename:'one.mp4',mime:'video/mp4',size:10}};
    const a = await reserveStudentDraftWorkflow(f.env,f.student,request);
    const b = await reserveStudentDraftWorkflow(f.env,f.student,request);
    assert.equal(a.created,true);
    assert.equal(b.created,false);
    assert.equal(a.workflow.id,b.workflow.id);
    assert.equal(a.workflow.generation,1);
    assert.equal(f.get('SELECT count(*) AS n FROM media_workflow_grants').n,1);
    assert.equal(f.get("SELECT relationship FROM media_workflow_grants").relationship,'owner');
    assert.equal((await f.submit({id:a.workflow.id,generation:a.workflow.generation})).ready,false);
    const another=await reserveStudentDraftWorkflow(f.env,f.student,
      {protocol_version:2,assignment_id:'assignment',client_request_id:'begin-2',content_manifest:manifest,request:{filename:'two.mp4',mime:'video/mp4',size:10}});
    assert.equal(another.created,true);
    assert.equal(f.get('SELECT count(*) AS n FROM media_workflows').n,2);
  } finally {f.sqlite.close();}
});

test('registration strips teacher draft grants and never creates a reviewable submission', async () => {
  const f = fixture();
  try {
    const w = f.workflow();
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w.id});
    assert.equal(f.get('SELECT count(*) AS n FROM media_workflow_grants WHERE workflow_id=?',w.id).n,0);
    assert.deepEqual(await f.tiles('teaching'),[]);
  } finally {f.sqlite.close();}
});

test('retake uses same attempt state, preserves drafts, and increments teacher revision', async () => {
  const f = fixture({timed:true,maxAttempts:3});
  try {
    const firstAttempt = await f.start('start-one');
    assert.equal(firstAttempt.attempt_count,1);
    const w1 = f.workflow({attemptId:firstAttempt.id,takeId:firstAttempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w1.id});
    w1.bytesReady(); await f.finish(w1);
    const next = await f.start('start-two');
    assert.equal(next.attempt_count,2);
    assert.equal(next.id,firstAttempt.id);
    assert.notEqual(next.take_id,firstAttempt.take_id);
    assert.equal(f.get("SELECT revision FROM workspace_states WHERE user_id='teacher'").revision,1);
    assert.equal(f.get("SELECT revision FROM workspace_states WHERE user_id='student'").revision,0);
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',w1.uploadId).state,'attached');
    assert.deepEqual(await f.tiles('teaching'),[]);
    assert.equal((await f.start('start-two')).id,next.id);
  } finally {f.sqlite.close();}
});

test('last allowed timed take is automatically finalized on content-bound registration', async () => {
  const f = fixture({timed:true,maxAttempts:2});
  try {
    const firstAttempt = await f.start('one');
    const w1 = f.workflow({attemptId:firstAttempt.id,takeId:firstAttempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w1.id});
    w1.bytesReady(); await f.finish(w1);
    const secondAttempt = await f.start('two');
    const w2 = f.workflow({attemptId:secondAttempt.id,takeId:secondAttempt.take_id});
    const final = await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w2.id});
    assert.equal(final.ready,false);
    assert.equal((await f.tiles('teaching')).length,1);
    await assert.rejects(() => f.start('three'),{code:'SUBMISSION_FINALIZED'});
    w2.bytesReady();
    await f.finish(w2);
    const tile = (await f.tiles('teaching'))[0];
    assert.equal(tile.id,final.intent_id);
    assert.equal(tile.asset_id,w2.assetId);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w1.assetId),false);
    assert.equal(f.get('SELECT count(*) AS n FROM submissions').n,1);
  } finally {f.sqlite.close();}
});

test('early timed Submit forfeits unused attempts and protects chosen bytes', async () => {
  const f = fixture({timed:true,maxAttempts:5});
  try {
    const attempt = await f.start('one');
    const w = f.workflow({attemptId:attempt.id,takeId:attempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w.id});
    const final = await f.submit(w,'manual-submit');
    assert.equal(final.ready,false);
    await assert.rejects(() => f.start('two'),{code:'SUBMISSION_FINALIZED'});
    w.bytesReady(); await f.finish(w);
    assert.equal((await f.tiles('teaching'))[0].id,final.intent_id);
  } finally {f.sqlite.close();}
});

test('concurrent retake and Submit have one winner without deleting the recording', async () => {
  const f = fixture({timed:true,maxAttempts:3});
  try {
    const attempt = await f.start('one');
    const w = f.workflow({attemptId:attempt.id,takeId:attempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w.id});
    const settled = await Promise.allSettled([f.submit(w,'submit-race'),f.start('two')]);
    assert.equal(settled.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',w.uploadId).state,'pending');
    assert.equal(f.get('SELECT count(*) AS n FROM uploads').n,1);
    if (settled[0].status === 'fulfilled') {
      w.bytesReady(); await f.finish(w);
      assert.equal((await f.tiles('teaching'))[0].asset_id,w.assetId);
    } else {
      assert.deepEqual(await f.tiles('teaching'),[]);
    }
  } finally {f.sqlite.close();}
});

test('teacher reset invalidates intent and old recovery without deleting media', async () => {
  const f = fixture({timed:true,maxAttempts:2});
  try {
    const attempt = await f.start('one');
    const w = f.workflow({attemptId:attempt.id,takeId:attempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w.id});
    const accepted = await f.submit(w);
    await resetStudentTimedAttempt(f.env,f.teacher,{assignment_id:'assignment',attempt_id:attempt.id});
    assert.deepEqual(await f.tiles('teaching'),[]);
    assert.equal(f.get('SELECT count(*) AS n FROM submission_intents WHERE id=?',accepted.intent_id).n,0);
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',w.uploadId).state,'aborted');
    w.bytesReady();
    await assert.rejects(() => f.finish(w),{code:'STALE_DESTINATION'});
    assert.equal((await f.start('new-session')).attempt_count,1);
  } finally {f.sqlite.close();}
});

test('teacher reset cancels queued publication and rejects retry of previously committed final asset', async () => {
  const f = fixture({timed:true,maxAttempts:2});
  try {
    const attempt = await f.start('start-one');
    const w = f.workflow({attemptId:attempt.id,takeId:attempt.take_id});
    await registerStudentDraftWorkflow(f.env,f.student,{workflow_id:w.id});
    w.bytesReady();
    await f.finish(w);
    const final = await f.submit(w);
    assert.equal(final.ready,true);
    f.sql("INSERT INTO review_publications(id,review_kind,review_id,status,updated_at) VALUES(?,?,?,?,?)",
      'publication-1','submission',final.intent_id,'pending',Date.now());
    f.sql("INSERT INTO review_media_bindings VALUES(?,?,?)",'binding-1','submission',final.intent_id);
    await resetStudentTimedAttempt(f.env,f.teacher,{assignment_id:'assignment',attempt_id:attempt.id});
    assert.equal(f.get("SELECT status FROM review_publications WHERE id='publication-1'").status,'cancelled');
    assert.equal(f.get("SELECT count(*) AS n FROM review_media_bindings").n,0);
    assert.equal(f.get('SELECT status FROM media_workflows WHERE id=?',w.id).status,'superseded');
    assert.equal(f.get('SELECT state FROM uploads WHERE id=?',w.uploadId).state,'attached');
    assert.equal(f.get('SELECT count(*) AS n FROM assets WHERE id=?',w.assetId).n,1);
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w.assetId),false);
    await assert.rejects(() => f.finish(w),{code:'STALE_DESTINATION'});
    assert.equal((await f.start('fresh-attempt')).attempt_count,1);
  } finally {f.sqlite.close();}
});

test('Submit requires exact generation and rejects missing generation', async () => {
  const f = fixture();
  try {
    const w = f.workflow();
    await assert.rejects(() => finalizeStudentSubmission(f.env,f.student,{
      protocol_version:2,client_request_id:'bad-generation',assignment_id:'assignment',
      workflow_id:w.id
    }),{code:'MEDIA_REFERENCE_INVALID'});
    await assert.rejects(() => finalizeStudentSubmission(f.env,f.student,{
      protocol_version:2,client_request_id:'stale-generation',assignment_id:'assignment',
      workflow_id:w.id,workflow_generation:w.generation+1
    }),{code:'STALE_DESTINATION'});
    assert.equal(f.get('SELECT count(*) AS n FROM submission_intents').n,0);
  } finally {f.sqlite.close();}
});

test('only assignment owner may reset or play another student draft', async () => {
  const f = fixture({timed:true});
  try {
    const attempt = await f.start('one');
    const w = f.workflow({attemptId:attempt.id,takeId:attempt.take_id});
    await assert.rejects(() => resetStudentTimedAttempt(f.env,f.outsider,
      {assignment_id:'assignment',attempt_id:attempt.id}),{code:'FORBIDDEN'});
    assert.equal(await teacherCanPlayFinalMedia(f.env,f.teacher,w.assetId),false);
  } finally {f.sqlite.close();}
});

test('closing time blocks new recording and final acceptance', async () => {
  const f=fixture();
  try{
    f.sql('UPDATE assignments SET closes_at=? WHERE id=?',Date.now()-1,'assignment');
    const w=f.workflow();
    await assert.rejects(()=>f.submit(w),{code:'ASSIGNMENT_CLOSED'});
    await assert.rejects(()=>reserveStudentDraftWorkflow(f.env,f.student,{
      protocol_version:2,client_request_id:'closed-recording',assignment_id:'assignment',
      request:{size:1,filename:'x.webm',mime:'video/webm'},content_manifest:{version:1,part_size:10485760,total_size:1,sha256_parts:['0'.repeat(64)]}
    }),{code:'ASSIGNMENT_CLOSED'});
  }finally{f.sqlite.close();}
});

test('an accepted final intent can finish its frozen upload after close', async () => {
  const f=fixture();
  try{
    const w=f.workflow();
    const accepted=await f.submit(w,'accepted-before-close');
    assert.equal(accepted.ready,false);
    f.sql('UPDATE assignments SET closes_at=? WHERE id=?',Date.now()-1,'assignment');
    w.bytesReady();
    const finished=await f.finish(w);
    assert.equal(finished.attached,true);
  }finally{f.sqlite.close();}
});
