import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const teacher={id:'teacher-1',email:'t@example.edu',display_name:'Prof Rivera',studio_view:'teaching',onboarding_pending:0};
const studentA={id:'student-a',email:'a@example.edu',display_name:'Alice',studio_view:'participating',onboarding_pending:0};
const studentB={id:'student-b',email:'b@example.edu',display_name:'Bob',studio_view:'participating',onboarding_pending:0};

const m0127=await readFile(new URL('../../../migrations-personal/0127_class_blobs.sql',import.meta.url),'utf8');
const m0128=await readFile(new URL('../../../migrations-personal/0128_class_blob_invitations.sql',import.meta.url),'utf8');
const m0129=await readFile(new URL('../../../migrations-personal/0129_class_blob_assets.sql',import.meta.url),'utf8');
const m0130=await readFile(new URL('../../../migrations-personal/0130_response_and_comment_blobs.sql',import.meta.url),'utf8');
const m0137=await readFile(new URL('../../../migrations-personal/0137_student_thread_reviews.sql',import.meta.url),'utf8');
const m0131=await readFile(new URL('../../../migrations-personal/0131_assignment_activity_index.sql',import.meta.url),'utf8');
const m0133=await readFile(new URL('../../../migrations-personal/0133_class_assignment_activity.sql',import.meta.url),'utf8');

const m0136=await readFile(new URL('../../../migrations-personal/0136_d1_read_efficiency_followup.sql',import.meta.url),'utf8');
const m0141=await readFile(new URL('../../../migrations-personal/0141_studio_comment_attachments.sql',import.meta.url),'utf8');
const m0140=await readFile(new URL('../../../migrations-personal/0140_student_visible_feedback_revision.sql',import.meta.url),'utf8');
const mAccess=await readFile(new URL('../../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql',import.meta.url),'utf8');

async function gzipJsonBytes(value){
  const stream=new Blob([new TextEncoder().encode(JSON.stringify(value))]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const defaultPublishedClassBytes=await gzipJsonBytes({
  id:'c1',
  title:'ASL 101',
  publication_state:'published',
  starts_at:1000,
  ends_at:null,
  timezone:'UTC',
  deadline_time:'23:59',
  units:[
    {
      id:'u1',
      title:'Unit 1',
      publication_state:'published',
      starts_at:1000,
      ends_at:null,
      items:[
        {id:'a1',type:'assignment',title:'Assignment 1',publication_state:'published',starts_at:1000,ends_at:null,closes_at:null},
        {id:'quiz-1',type:'assignment',title:'Quiz 1',publication_state:'published',starts_at:1000,ends_at:null,closes_at:null},
        {id:'q1',type:'assignment',title:'Offline Quiz',publication_state:'published',starts_at:1000,ends_at:null,closes_at:null},
        {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null},
        {id:'assign-1',definition_revision:'ver-1',type:'assignment',title:'Private assignment',publication_state:'published',starts_at:1000,ends_at:null}
      ]
    }
  ]
});

function setupEnv(t,{classBytes=defaultPublishedClassBytes,beforeRun=null}={}){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(m0127);
  db.exec(m0128);
  db.exec(m0129);
  db.exec(m0130);
  db.exec(m0137);
  db.exec(m0131);
  db.exec(m0133);
  db.exec('CREATE TABLE assets(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL)');
  db.exec('CREATE TABLE rich_text_attachments(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,filename TEXT,size INTEGER,ready INTEGER)');
  db.exec(m0136);
  db.exec(m0140);
  db.exec(m0141);
  db.exec(mAccess);
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL
    );
  `);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(teacher.id,teacher.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentA.id,studentA.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentB.id,studentB.display_name);

  // Seed one published class in class_blobs and enroll studentA & studentB.
  db.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES('c1','teacher-1',1,1,1,'s1',?,?,0,1000)
  `).run(classBytes,classBytes);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','a@example.edu','student-a',1000)").run();
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m2','c1','b@example.edu','student-b',1000)").run();

  const queries=[];
  const makeStatement=(sql,params=[])=>({
    bind:(...next)=>makeStatement(sql,next),
    all:async()=>{queries.push(sql);return {results:db.prepare(sql).all(...params)};},
    first:async()=>{queries.push(sql);return db.prepare(sql).get(...params)??null;},
    run:async()=>{queries.push(sql);beforeRun?.(sql,db);const r=db.prepare(sql).run(...params);return {meta:{changes:r.changes}};}
  });
  const env={
    APP_ORIGIN:origin,
    CLASSES_DATA_ENABLED:'1',
    DB:{
      prepare:sql=>makeStatement(sql),
      batch:async stmts=>Promise.all(stmts.map(s=>s.run()))
    }
  };
  const call=(path,{method='GET',body=null,user=studentA}={})=>{
    const full=new URL(prefix+path,origin);
    const headers=body?{'Content-Type':'application/json','Origin':origin}:{};
    return handleClasses(new Request(full,{method,headers,body:body?JSON.stringify(body):undefined}),env,user,full.pathname);
  };
  return {db,env,call,queries};
}

test('assignment_response_blobs: start, independent written + video submit, idempotency, conflict, teacher lock/publish, and post-removal read access',async t=>{
  const {db,call,queries}=setupEnv(t);

  // 1. One-time idempotent start signal
  const startRes=await call('/student/responses/a1/start',{
    method:'POST',
    user:studentA,
    body:{class_id:'c1',assignment_version:'ver-1'}
  });
  assert.equal(startRes.status,200);
  const started=await startRes.json();
  assert.equal(started.response.assignment_id,'a1');
  assert.equal(started.response.student_revision,0);
  assert.equal(started.response.submitted_at,null);

  // 2. Submit written response independently
  const wRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-1',
      expected_student_revision:0,
      client_request_id:'req-w1',
      patch:{written:{text:'Hello in ASL!'}}
    }
  });
  assert.equal(wRes.status,200);
  const wBody=await wRes.json();
  assert.equal(wBody.student_revision,1);
  assert.equal(wBody.submitted_data.written.text,'Hello in ASL!');
  assert.equal(wBody.submitted_data.video,undefined);

  // 3. Idempotent retry with same client_request_id does not increment revision
  const replayRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-1',
      expected_student_revision:0,
      client_request_id:'req-w1',
      patch:{written:{text:'Hello in ASL!'}}
    }
  });
  assert.equal(replayRes.status,200);
  const replayBody=await replayRes.json();
  assert.equal(replayBody.replayed,true);
  assert.equal(replayBody.student_revision,1);

  // 4. Stale revision returns 409 REVISION_CONFLICT
  const conflictRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-1',
      expected_student_revision:0,
      client_request_id:'req-stale',
      patch:{written:{text:'Stale edit'}}
    }
  });
  assert.equal(conflictRes.status,409);
  const conflictBody=await conflictRes.json();
  assert.equal(conflictBody.error.code,'REVISION_CONFLICT');
  assert.equal(conflictBody.error.student_revision,1);

  // 5. Submit video independently — preserves existing written response!
  const vRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-1',
      expected_student_revision:1,
      client_request_id:'req-v1',
      patch:{video:{asset_id:'asset_vid_1',recording_source:'camera'}}
    }
  });
  assert.equal(vRes.status,200);
  const vBody=await vRes.json();
  assert.equal(vBody.student_revision,2);
  assert.equal(vBody.submitted_data.written.text,'Hello in ASL!');
  assert.equal(vBody.submitted_data.video.asset_id,'asset_vid_1');
  assert.equal(vBody.submitted_data.video.recording_source,'camera');

  // 6. Version mismatch returns 409 VERSION_MISMATCH
  const verRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-2',
      expected_student_revision:2,
      client_request_id:'req-v2',
      patch:{written:{text:'Wrong version'}}
    }
  });
  assert.equal(verRes.status,409);
  assert.equal((await verRes.json()).error.code,'VERSION_MISMATCH');

  // 7. Teacher saves private draft feedback -> locks student submission; student NEVER sees private draft
  const draftFbRes=await call('/teacher/responses/a1/student-a/feedback',{
    method:'POST',
    user:teacher,
    body:{
      expected_teacher_revision:0,
      client_request_id:'fb-1',
      teacher_feedback:{written:'Nice signing',private_note:'Check handshape on Q2'},
      publish:false,
      lock:true
    }
  });
  assert.equal(draftFbRes.status,200);
  const draftFb=await draftFbRes.json();
  assert.equal(draftFb.locked,true);
  assert.equal(draftFb.published_at,null);

  // Student cannot overwrite once locked
  const lockedRes=await call('/student/responses/a1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'ver-1',
      expected_student_revision:2,
      client_request_id:'req-after-lock',
      patch:{written:{text:'Trying to overwrite'}}
    }
  });
  assert.equal(lockedRes.status,409);
  assert.equal((await lockedRes.json()).error.code,'SUBMISSION_LOCKED');

  // Student GET does not expose teacher_feedback_data
  const stuGet1=await (await call('/student/responses/a1',{user:studentA})).json();
  assert.equal(stuGet1.response.published_feedback_data,null);
  assert.equal('teacher_feedback_data' in stuGet1.response,false);

  // 8. Teacher publishes sanitized feedback
  const pubRes=await call('/teacher/responses/a1/student-a/feedback',{
    method:'POST',
    user:teacher,
    body:{
      expected_teacher_revision:1,
      client_request_id:'fb-2',
      teacher_feedback:{written:'Nice signing',private_note:'Check handshape on Q2'},
      published_feedback:{written:'Nice signing'},
      publish:true
    }
  });
  assert.equal(pubRes.status,200);
  assert.ok((await pubRes.json()).published_at);

  // 9. Remove studentA from class — studentA still retains read access to own submission & published feedback!
  db.prepare("DELETE FROM class_blob_memberships WHERE class_id='c1' AND user_id='student-a'").run();
  const afterRemovalGet=await call('/student/responses/a1',{user:studentA});
  assert.equal(afterRemovalGet.status,200);
  const afterRemoval=await afterRemovalGet.json();
  assert.equal(afterRemoval.response.submitted_data.written.text,'Hello in ASL!');
  assert.equal(afterRemoval.response.published_feedback_data.written,'Nice signing');
  assert.equal('teacher_feedback_data' in afterRemoval.response,false);

  // Revision check performs zero BLOB reads
  queries.length=0;
  const revRes=await call('/student/responses/revisions',{user:studentA});
  assert.equal(revRes.status,200);
  const revBody=await revRes.json();
  assert.equal(revBody.responses.length,1);
  assert.equal(revBody.responses[0].student_revision,2);
  assert.equal(revBody.responses[0].published_feedback_revision,2);
  assert.equal(revBody.responses[0].teacher_revision,2);
  assert.ok(!queries.some(sql=>/submitted_data|teacher_feedback_data|published_feedback_data/.test(sql)));
});

test('assignment_response_blobs: quiz checkpoints lock once submitted and mark completed',async t=>{
  const {call}=setupEnv(t);

  const q1=await call('/student/responses/quiz-1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'qv1',
      expected_student_revision:0,
      client_request_id:'q-req-1',
      patch:{quiz:{answers:[{question_id:'q1',answer:'2'}],completed:false}}
    }
  });
  assert.equal(q1.status,200);
  const q1Body=await q1.json();
  assert.equal(q1Body.submitted_data.quiz.answers.length,1);
  assert.equal(q1Body.submitted_data.quiz.completed,false);

  // Attempting to alter a locked checkpoint is rejected
  const alterRes=await call('/student/responses/quiz-1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'qv1',
      expected_student_revision:1,
      client_request_id:'q-req-alter',
      patch:{quiz:{answers:[{question_id:'q1',answer:'0'}],completed:false}}
    }
  });
  assert.equal(alterRes.status,409);
  assert.equal((await alterRes.json()).error.code,'CHECKPOINT_LOCKED');

  // Final checkpoint completes quiz
  const q2=await call('/student/responses/quiz-1',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      assignment_version:'qv1',
      expected_student_revision:1,
      client_request_id:'q-req-2',
      patch:{quiz:{answers:[{question_id:'q2',answer:'Handshape A'}],completed:true}}
    }
  });
  assert.equal(q2.status,200);
  const q2Body=await q2.json();
  assert.equal(q2Body.submitted_data.quiz.answers.length,2);
  assert.equal(q2Body.submitted_data.quiz.completed,true);
});

test('lesson comment blobs: single-writer isolation, attached teacher replies, and lossless public <-> private toggling',async t=>{
  const {call}=setupEnv(t);

  // Teacher posts a class-wide comment
  const tPost=await call('/lessons/l1/teacher-comments',{
    method:'POST',
    user:teacher,
    body:{
      class_id:'c1',
      expected_revision:0,
      client_request_id:'tc-1',
      comments:[{id:'tc1',timestamp:12.5,body:'Watch my handshape here',asset_id:null,created_at:2000}]
    }
  });
  assert.equal(tPost.status,200);

  // Student A and Student B each write only to their own per-student blob (zero contention)
  const aPost=await call('/lessons/l1/student-comments',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',
      expected_student_revision:0,
      client_request_id:'sc-a1',
      comments:[{id:'sa1',timestamp:12.5,body:'Alice question',asset_id:null,created_at:2100}]
    }
  });
  assert.equal(aPost.status,200);

  const bPost=await call('/lessons/l1/student-comments',{
    method:'POST',
    user:studentB,
    body:{
      class_id:'c1',
      expected_student_revision:0,
      client_request_id:'sc-b1',
      comments:[{id:'sb1',timestamp:25,body:'Bob question',asset_id:null,created_at:2200}]
    }
  });
  assert.equal(bPost.status,200);

  // Teacher attaches a reply specifically to Alice's comment sa1
  const replyPost=await call('/lessons/l1/student-comments/student-a/replies',{
    method:'POST',
    user:teacher,
    body:{
      class_id:'c1',
      expected_teacher_revision:0,
      client_request_id:'tr-1',
      replies:[{id:'tr1',target_comment_id:'sa1',body:'Great catch Alice!',asset_id:null,created_at:2300}]
    }
  });
  assert.equal(replyPost.status,200);

  // Public lesson (default comments_private=0): Bob sees teacher broadcast + Alice + Alice's teacher reply + Bob
  const pubBob=await (await call('/lessons/l1/comments?class_id=c1',{user:studentB})).json();
  assert.equal(pubBob.comments_private,false);
  assert.equal(pubBob.teacher_comments.length,1);
  assert.equal(pubBob.student_threads.length,2);
  assert.equal(pubBob.student_threads.find(x=>x.student_id==='student-a').teacher_replies.length,1);

  // Toggle lesson to private (comments_private=1) with zero data migration
  const privToggle=await call('/lessons/l1/privacy',{
    method:'POST',
    user:teacher,
    body:{class_id:'c1',comments_private:true}
  });
  assert.equal(privToggle.status,200);

  // Private lesson: Bob sees teacher broadcast + ONLY Bob's own thread (Alice's comment & teacher reply to Alice are hidden!)
  const privBob=await (await call('/lessons/l1/comments?class_id=c1',{user:studentB})).json();
  assert.equal(privBob.comments_private,true);
  assert.equal(privBob.teacher_comments.length,1);
  assert.deepEqual(privBob.student_threads.map(x=>x.student_id),['student-b']);

  // Private lesson: Alice sees teacher broadcast + Alice's own thread + teacher reply to Alice
  const privAlice=await (await call('/lessons/l1/comments?class_id=c1',{user:studentA})).json();
  assert.deepEqual(privAlice.student_threads.map(x=>x.student_id),['student-a']);
  assert.equal(privAlice.student_threads[0].teacher_replies[0].target_comment_id,'sa1');

  // Private lesson: Teacher still sees all threads
  const privTeacher=await (await call('/lessons/l1/comments?class_id=c1',{user:teacher})).json();
  assert.equal(privTeacher.student_threads.length,2);
  const limited=await (await call('/lessons/l1/comments?class_id=c1&teacher=0&student_ids=student-a,student-b',{user:studentB})).json();
  assert.deepEqual(limited.student_threads.map(x=>x.student_id),['student-b']);
  assert.deepEqual(limited.teacher_comments,[]);
  const selected=await (await call('/lessons/l1/comments?class_id=c1&teacher=0&student_ids=student-a',{user:teacher})).json();
  assert.deepEqual(selected.student_threads.map(x=>x.student_id),['student-a']);
  assert.equal(selected.student_threads[0].teacher_replies[0].id,'tr1');

  // Toggle back to public: all comments and replies remain intact
  await call('/lessons/l1/privacy',{method:'POST',user:teacher,body:{class_id:'c1',comments_private:false}});
  const pubAgain=await (await call('/lessons/l1/comments?class_id=c1',{user:studentB})).json();
  assert.equal(pubAgain.comments_private,false);
  assert.equal(pubAgain.student_threads.length,2);
});

test('createStudentResponseStore: incremental revision sync, markStarted dedup, and offline quiz queue flush',async t=>{
  const {call}=setupEnv(t);
  let offline=false;
  let readCalls=0;

  const store=createStudentResponseStore({
    accountId:studentA.id,
    storage:createMemoryClassStorage(),
    transport:{
      async readRevisions(classId){
        if(offline)throw new TypeError('Offline');
        const query=classId?'?class_id='+encodeURIComponent(classId):'';
        return (await (await call('/student/responses/revisions'+query,{user:studentA})).json()).responses;
      },
      async readResponse(assignmentId){
        if(offline)throw new TypeError('Offline');
        readCalls++;
        return (await (await call('/student/responses/'+encodeURIComponent(assignmentId),{user:studentA})).json()).response;
      },
      async markStarted(payload){
        if(offline)throw new TypeError('Offline');
        return (await (await call('/student/responses/'+encodeURIComponent(payload.assignment_id)+'/start',{
          method:'POST',user:studentA,body:{class_id:payload.class_id,assignment_version:payload.assignment_version}
        })).json()).response;
      },
      async saveResponse(assignmentId,payload){
        if(offline)throw new TypeError('Offline');
        const res=await call('/student/responses/'+encodeURIComponent(assignmentId),{method:'POST',user:studentA,body:payload});
        const data=await res.json();
        if(!res.ok)throw Object.assign(new Error(data.error.message),data.error,{status:res.status});
        return data;
      }
    }
  });

  // Submit written response online
  await store.markStarted({assignment_id:'a1',class_id:'c1',assignment_version:'v1'});
  await store.submitWritten({assignment_id:'a1',class_id:'c1',assignment_version:'v1',text:'My essay'});

  // Syncing when already up-to-date should perform zero full response downloads
  readCalls=0;
  const sync1=await store.sync('c1');
  assert.equal(sync1.changed,false);
  assert.equal(readCalls,0);

  // Answer quiz checkpoint while offline -> stored locally immediately
  offline=true;
  const offRes=await store.submitQuizCheckpoint({
    assignment_id:'q1',
    class_id:'c1',
    assignment_version:'qv1',
    question_id:'qq1',
    answer:'1',
    completed:true
  });
  assert.equal(offRes.offline,true);
  assert.equal(offRes.record.pending_quiz.answers.length,1);

  // Reconnect and sync -> offline quiz checkpoint flushes to server!
  offline=false;
  const sync2=await store.sync('c1');
  assert.equal(sync2.changed,true);
  const remoteQuiz=await (await call('/student/responses/q1',{user:studentA})).json();
  assert.equal(remoteQuiz.response.submitted_data.quiz.answers[0].question_id,'qq1');
  assert.equal(remoteQuiz.response.submitted_data.quiz.completed,true);
});

test('unified comment blobs: universal draft/publish visibility, timestamped teacher replies, forcePrivate, and quiz key stripping',async t=>{
  const {call}=setupEnv(t);

  // Teacher posts a published quiz-question comment and a draft comment
  const tSave=await call('/lessons/assign-1/teacher-comments',{
    method:'POST',
    user:teacher,
    body:{
      class_id:'c1',
      expected_revision:0,
      client_request_id:'ut-1',
      comments:[
        {
          id:'tq-1',timestamp:10,comment_kind:'question',body:'Which sign is this?',status:'published',created_at:100,
          question:{prompt:'Which sign?',choices:['Hello','Thanks'],correct_choice:0}
        },
        {id:'td-1',timestamp:20,body:'Teacher private draft',status:'draft',created_at:101}
      ]
    }
  });
  assert.equal(tSave.status,200);

  // Student A posts a published video comment and a draft comment
  const saSave=await call('/lessons/assign-1/student-comments',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',assignment_version:'ver-1',
      expected_student_revision:0,
      client_request_id:'usa-1',
      comments:[
        {id:'sa-vid-1',timestamp:null,body:'My video',asset_id:'asset-sa-1',status:'published',created_at:200},
        {id:'sa-draft-1',timestamp:null,body:'Oops typo',status:'draft',created_at:201}
      ]
    }
  });
  assert.equal(saSave.status,200);

  // Student B posts a published video comment
  const sbSave=await call('/lessons/assign-1/student-comments',{
    method:'POST',
    user:studentB,
    body:{
      class_id:'c1',assignment_version:'ver-1',
      expected_student_revision:0,
      client_request_id:'usb-1',
      comments:[
        {id:'sb-vid-1',timestamp:null,body:'Student B video',asset_id:'asset-sb-1',status:'published',created_at:210}
      ]
    }
  });
  assert.equal(sbSave.status,200);

  // Teacher posts one published timestamped video reply and one draft reply on Student A's video
  const trSave=await call('/lessons/assign-1/student-comments/student-a/replies',{
    method:'POST',
    user:teacher,
    body:{
      class_id:'c1',
      expected_teacher_revision:0,
      client_request_id:'utr-1',
      replies:[
        {id:'tr-pub',target_comment_id:'sa-vid-1',timestamp:4.5,body:'Great handshape',asset_id:'asset-tr-1',status:'published',created_at:300},
        {id:'tr-draft',target_comment_id:'sa-vid-1',timestamp:9.0,body:'Draft feedback',status:'draft',created_at:301}
      ]
    }
  });
  assert.equal(trSave.status,200);
  const otherStudent=await (await call('/lessons/assign-1/comments?class_id=c1',{user:studentB})).json();
  assert.equal(otherStudent.locked,false);

  // Student A reads assignment thread (?private=1):
  // - sees only published teacher comment (with correct_choice stripped)
  // - sees both own published + own draft comment
  // - sees only published teacher reply (with timestamp 4.5 preserved)
  // - does NOT see Student B's thread
  const saView=await (await call('/lessons/assign-1/comments?class_id=c1&private=1',{user:studentA})).json();
  assert.equal(saView.comments_private,true);
  assert.equal(saView.locked,true);
  const withoutFlag=await (await call('/lessons/assign-1/comments?class_id=c1',{user:studentA})).json();
  assert.equal(withoutFlag.comments_private,true);
  assert.deepEqual(withoutFlag.student_threads.map(x=>x.student_id),['student-a']);
  const assignmentMeta=await (await call('/lessons/assign-1/comments/revisions?class_id=c1',{user:studentA})).json();
  assert.equal(assignmentMeta.comments_private,true);
  assert.equal(assignmentMeta.locked,true);
  assert.deepEqual(assignmentMeta.student_revisions.map(x=>x.student_id),['student-a']);
  assert.deepEqual(saView.teacher_comments.map(c=>c.id),['tq-1']);
  assert.equal('correct_choice' in saView.teacher_comments[0].question,false);
  assert.equal(saView.student_threads.length,1);
  assert.equal(saView.student_threads[0].student_id,'student-a');
  assert.deepEqual(saView.student_threads[0].comments.map(c=>c.id),['sa-vid-1','sa-draft-1']);
  assert.deepEqual(saView.student_threads[0].teacher_replies.map(r=>r.id),['tr-pub']);
  assert.equal(saView.student_threads[0].teacher_replies[0].timestamp,4.5);

  // Teacher reads assignment thread:
  // - sees both own published + draft teacher comments (with correct_choice intact)
  // - sees both students' threads, ONLY published student comments (student-a draft hidden!)
  // - sees both own published + draft teacher replies
  const tView=await (await call('/lessons/assign-1/comments?class_id=c1&private=1',{user:teacher})).json();
  assert.deepEqual(tView.teacher_comments.map(c=>c.id),['tq-1','td-1']);
  assert.equal(tView.teacher_comments[0].question.correct_choice,0);
  const tSaThread=tView.student_threads.find(x=>x.student_id==='student-a');
  assert.deepEqual(tSaThread.comments.map(c=>c.id),['sa-vid-1']);
  assert.deepEqual(tSaThread.teacher_replies.map(r=>r.id),['tr-pub','tr-draft']);

  // Student A cannot turn a submission back to Draft after feedback is saved.
  const unpubRes=await call('/lessons/assign-1/student-comments',{
    method:'POST',
    user:studentA,
    body:{
      class_id:'c1',assignment_version:'ver-1',
      expected_student_revision:1,
      client_request_id:'usa-2',
      comments:[
        {id:'sa-vid-1',timestamp:null,body:'My video',asset_id:'asset-sa-1',status:'draft',created_at:200},
        {id:'sa-draft-1',timestamp:null,body:'Oops typo',status:'draft',created_at:201}
      ]
    }
  });
  assert.equal(unpubRes.status,409);
  assert.equal((await unpubRes.json()).error.code,'SUBMISSION_LOCKED');
  const tViewAfter=await (await call('/lessons/assign-1/comments?class_id=c1&private=1',{user:teacher})).json();
  assert.deepEqual(tViewAfter.student_threads.find(x=>x.student_id==='student-a').comments.map(c=>c.id),['sa-vid-1']);
});

test('markAssignmentStarted and saveStudentResponse enforce publication, eligibility, participation window, and definition version',async t=>{
  const now=Date.now();
  const classBytes=await gzipJsonBytes({
    id:'c1',
    title:'ASL 101',
    publication_state:'published',
    starts_at:now-60_000,
    ends_at:null,
    timezone:'UTC',
    deadline_time:'23:59',
    units:[
      {
        id:'u1',
        title:'Published Unit',
        publication_state:'published',
        starts_at:now-60_000,
        ends_at:null,
        items:[
          {
            id:'a-eligible',type:'assignment',title:'Subset Only',publication_state:'published',
            starts_at:now-60_000,ends_at:null,closes_at:now+60_000,
            definition_revision:'rev-exact-1'
          },
          {
            id:'a-draft',type:'assignment',title:'Draft Assignment',publication_state:'draft',
            starts_at:null,ends_at:null,closes_at:null,definition_revision:'rev-draft'
          },
          {
            id:'a-future',type:'assignment',title:'Future Assignment',publication_state:'published',
            starts_at:now+3_600_000,ends_at:null,closes_at:null,definition_revision:'rev-future'
          },
          {
            id:'a-closed',type:'assignment',title:'Closed Assignment',publication_state:'published',
            starts_at:now-120_000,ends_at:null,closes_at:now-1_000,definition_revision:'rev-closed'
          }
        ]
      }
    ]
  });
  const {db,call}=setupEnv(t,{classBytes});
  db.prepare("INSERT INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES('c1','a-eligible',?)").run(now);
  db.prepare("INSERT INTO class_blob_assignment_grants(class_id,assignment_id,user_id,created_at) VALUES('c1','a-eligible',?,?)").run(studentA.id,now);

  // Draft or missing assignment -> 404 ASSIGNMENT_NOT_FOUND
  let res=await call('/student/responses/a-draft/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'rev-draft'}});
  assert.equal(res.status,404);
  assert.equal((await res.json()).error.code,'ASSIGNMENT_NOT_FOUND');

  // Ineligible student (studentB not granted access to restricted a-eligible) -> 403 NOT_ELIGIBLE
  res=await call('/student/responses/a-eligible/start',{method:'POST',user:studentB,body:{class_id:'c1',assignment_version:'rev-exact-1'}});
  assert.equal(res.status,403);
  assert.equal((await res.json()).error.code,'NOT_ELIGIBLE');

  // Not yet open -> 403 PARTICIPATION_NOT_OPEN
  res=await call('/student/responses/a-future/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'rev-future'}});
  assert.equal(res.status,403);
  assert.equal((await res.json()).error.code,'PARTICIPATION_NOT_OPEN');

  // Closed -> 403 PARTICIPATION_CLOSED
  res=await call('/student/responses/a-closed/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'rev-closed'}});
  assert.equal(res.status,403);
  assert.equal((await res.json()).error.code,'PARTICIPATION_CLOSED');

  // Stale definition revision -> 409 VERSION_MISMATCH
  res=await call('/student/responses/a-eligible/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'rev-old'}});
  assert.equal(res.status,409);
  const mismatch=await res.json();
  assert.equal(mismatch.error.code,'VERSION_MISMATCH');
  assert.equal(mismatch.error.server_assignment_version,'rev-exact-1');

  // Eligible student with matching version within window -> 200
  res=await call('/student/responses/a-eligible/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'rev-exact-1'}});
  assert.equal(res.status,200);
  assert.equal((await res.json()).response.assignment_id,'a-eligible');
});

test('createStudentResponseStore: persists offline start signals in pending_start and flushes on reconnect',async t=>{
  const {call}=setupEnv(t);
  let offline=true;

  const store=createStudentResponseStore({
    accountId:studentA.id,
    storage:createMemoryClassStorage(),
    transport:{
      async readRevisions(classId){
        if(offline)throw new TypeError('Offline');
        const query=classId?'?class_id='+encodeURIComponent(classId):'';
        return (await (await call('/student/responses/revisions'+query,{user:studentA})).json()).responses;
      },
      async readResponse(assignmentId){
        if(offline)throw new TypeError('Offline');
        return (await (await call('/student/responses/'+encodeURIComponent(assignmentId),{user:studentA})).json()).response;
      },
      async markStarted(payload){
        if(offline)throw new TypeError('Offline');
        const res=await call('/student/responses/'+encodeURIComponent(payload.assignment_id)+'/start',{
          method:'POST',user:studentA,body:{class_id:payload.class_id,assignment_version:payload.assignment_version}
        });
        const data=await res.json();
        if(!res.ok)throw Object.assign(new Error(data.error.message),data.error,{status:res.status});
        return data.response;
      },
      async saveResponse(assignmentId,payload){
        if(offline)throw new TypeError('Offline');
        const res=await call('/student/responses/'+encodeURIComponent(assignmentId),{method:'POST',user:studentA,body:payload});
        const data=await res.json();
        if(!res.ok)throw Object.assign(new Error(data.error.message),data.error,{status:res.status});
        return data;
      }
    }
  });

  // 1. Offline start returns null and persists pending_start locally
  const offStart=await store.markStarted({assignment_id:'a1',class_id:'c1',assignment_version:'v1'});
  assert.equal(offStart,null);
  const localBefore=await store.getResponse('a1');
  assert.equal(localBefore.pending_start.class_id,'c1');
  assert.equal(localBefore.pending_start.assignment_version,'v1');
  assert.ok(localBefore.pending_start.started_at>0);

  // Also queue an offline start for a non-existent assignment to verify permanent 4xx clears pending_start cleanly
  await store.markStarted({assignment_id:'missing-assign',class_id:'c1',assignment_version:'v1'});
  assert.ok((await store.getResponse('missing-assign')).pending_start);

  // 2. Reconnect and sync -> pending_start flushes to server and clears locally
  offline=false;
  const synced=await store.sync('c1');
  assert.equal(synced.changed,true);
  const localAfter=await store.getResponse('a1');
  assert.equal(localAfter.pending_start,null);
  assert.ok(localAfter.server.started_at>0);

  // Permanent 404 cleared missing-assign pending_start without throwing
  assert.equal((await store.getResponse('missing-assign')).pending_start,null);

  // Server has the durable start row
  const remote=(await (await call('/student/responses/a1',{user:studentA})).json()).response;
  assert.equal(remote.assignment_id,'a1');
  assert.ok(remote.started_at>0);
});


test('explicit thread review persists, protects ownership and revision, and reopens only for published changes',async t=>{
  const {call,db}=setupEnv(t);
  const studentPath='/lessons/l1/student-comments';
  const reviewPath=studentPath+'/student-a/review';
  const get=async()=> (await (await call('/lessons/l1/comments?class_id=c1',{user:teacher})).json()).student_threads[0];
  const save=(rev,comments)=>call(studentPath,{method:'POST',user:studentA,body:{class_id:'c1',expected_student_revision:rev,client_request_id:'s-'+rev,comments}});
  const review=(rev,done,user=teacher)=>call(reviewPath,{method:'POST',user,body:{class_id:'c1',expected_student_revision:rev,done}});
  const published={id:'p1',body:'Published response',created_at:100,status:'published'};
  const draft={id:'d1',body:'Draft response',created_at:200,status:'draft'};
  const summary=()=>JSON.parse(db.prepare("SELECT activity_json FROM class_comment_review_activity WHERE class_id='c1'").get().activity_json).l1;
  assert.equal((await save(0,[published])).status,200);
  assert.deepEqual(summary(),[1,0,0]);
  assert.equal((await review(1,true,studentA)).status,403);
  assert.equal((await review(0,true)).status,409);
  assert.equal((await review(1,true)).status,200);
  assert.ok((await get()).reviewed_at);
  assert.deepEqual(summary(),[0,1,0]);
  assert.equal((await save(1,[published,draft])).status,200);
  assert.ok((await get()).reviewed_at);
  assert.deepEqual(summary(),[0,1,0]);
  assert.equal((await save(2,[published,{...draft,status:'published'}])).status,200);
  assert.equal((await get()).reviewed_at,null);
  assert.deepEqual(summary(),[1,0,0]);
  assert.equal((await review(3,true)).status,200);
  assert.equal((await review(3,false)).status,200);
  assert.deepEqual(summary(),[1,0,0]);
  const studentView=await (await call('/lessons/l1/comments?class_id=c1',{user:studentA})).json();
  assert.equal(Object.hasOwn(studentView.student_threads[0],'reviewed_at'),false);
});

test('draft feedback does not invalidate a locked student response; publication does',async t=>{
  const {call,db,queries}=setupEnv(t);
  db.exec("INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,student_revision,updated_at) VALUES('a1','student-a','c1','ver-1',100,200,1,200)");
  const save=async (revision,id,body)=>{
    const result=await call('/teacher/responses/a1/student-a/feedback',{method:'POST',user:teacher,body:{expected_teacher_revision:revision,client_request_id:id,...body}});
    assert.equal(result.status,200);
    return result.json();
  };
  const list=async revision=>(await (await call('/student/responses/revisions?known_revision='+revision,{user:studentA})).json());
  const initial=await list(-1);
  assert.equal(initial.sync_revision,1);
  await save(0,'first-draft',{teacher_feedback:{written:'private'},lock:false});
  assert.equal((await list(1)).sync_revision,2);
  await save(1,'already-locked',{teacher_feedback:{written:'private edit'}});
  assert.deepEqual(await list(2),{sync_revision:2,unchanged:true});
  await save(2,'draft-locked',{teacher_feedback:{written:'private edit 2'}});
  queries.length=0;
  assert.deepEqual(await list(2),{sync_revision:2,unchanged:true});
  assert.ok(!queries.some(sql=>sql.includes('FROM assignment_response_blobs')));
  await save(3,'publish',{teacher_feedback:{written:'private'},published_feedback:{written:'visible'},publish:true});
  const published=await list(2);
  assert.equal(published.sync_revision,3);
  assert.equal(published.responses[0].published_feedback_revision,4);
  await save(4,'draft-after-publish',{teacher_feedback:{written:'new private'}});
  assert.deepEqual(await list(3),{sync_revision:3,unchanged:true});
  const visible=(await (await call('/student/responses/a1',{user:studentA})).json()).response;
  assert.equal(visible.published_feedback_data.written,'visible');
  assert.equal(visible.teacher_revision,4);
  assert.equal('teacher_feedback_data' in visible,false);
  await save(5,'republish',{published_feedback:{written:'revised'},publish:true});
  const revised=await list(3);
  assert.equal(revised.sync_revision,4);
  assert.equal(revised.responses[0].published_feedback_revision,6);
  await save(5,'republish',{published_feedback:{written:'revised'},publish:true});
  assert.deepEqual(await list(4),{sync_revision:4,unchanged:true});
});


test('student save consolidates initial reads; accepted replay precedes lock and deadline checks but requires enrollment',async t=>{
  const {call,db,queries}=setupEnv(t);
  const body={class_id:'c1',assignment_version:'v1',expected_student_revision:0,
    client_request_id:'once',patch:{written:{text:'Accepted'}}};
  const submit=()=>call('/student/responses/a1',{method:'POST',body});
  queries.length=0;
  assert.equal((await submit()).status,200);
  const reads=()=>queries.filter(sql=>/^\s*SELECT\b/i.test(sql));
  assert.equal(reads().length,1);
  assert.match(reads()[0],/LEFT JOIN assignment_response_blobs/);
  db.prepare("UPDATE assignment_response_blobs SET locked=1 WHERE assignment_id='a1' AND student_id='student-a'").run();
  const closed=await gzipJsonBytes({id:'c1',publication_state:'published',units:[]});
  db.prepare("UPDATE class_blobs SET teacher_data=?,student_data=?,teacher_revision=2,student_revision=2,last_save_id='s2' WHERE class_id='c1'").run(closed,closed);
  queries.length=0;
  const replay=await submit();
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).replayed,true);
  assert.equal(reads().length,1);
  db.prepare("DELETE FROM class_blob_memberships WHERE user_id='student-a'").run();
  assert.equal((await submit()).status,403);
});

test('student response save rejects cross-class replay and updates',async t=>{
  const {call,db}=setupEnv(t);
  const body={class_id:'c1',assignment_version:'v1',expected_student_revision:0,
    client_request_id:'once',patch:{written:{text:'Accepted'}}};
  assert.equal((await call('/student/responses/a1',{method:'POST',body})).status,200);
  db.prepare("INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at) VALUES('c2','teacher-1',1,1,1,'s1',?,?,0,1000)").run(defaultPublishedClassBytes,defaultPublishedClassBytes);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m3','c2','a@example.edu','student-a',1000)").run();
  for(const request of [{...body,class_id:'c2'},{...body,class_id:'c2',client_request_id:'new',expected_student_revision:1}]){
    const result=await call('/student/responses/a1',{method:'POST',body:request});
    assert.equal(result.status,403);
  }
  assert.equal(db.prepare("SELECT student_revision FROM assignment_response_blobs WHERE assignment_id='a1'").get().student_revision,1);
});

test('guarded student first insert rejects enrollment revoked after validation',async t=>{
  const {call,db}=setupEnv(t,{beforeRun(sql,db){
    if(/INSERT INTO assignment_response_blobs/.test(sql)){
      db.prepare("DELETE FROM class_blob_memberships WHERE user_id='student-a'").run();
    }
  }});
  const res=await call('/student/responses/a1',{method:'POST',body:{class_id:'c1',assignment_version:'v1',expected_student_revision:0,
    client_request_id:'new',patch:{written:{text:'No longer authorized'}}}});
  assert.equal(res.status,403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignment_response_blobs').get().n,0);
});

test('guarded student update rejects a class revision change after validation',async t=>{
  const {call,db}=setupEnv(t,{beforeRun(sql,db){
    if(/UPDATE assignment_response_blobs\s+SET submitted_data/.test(sql)){
      db.prepare("UPDATE class_blobs SET teacher_revision=2,last_save_id='s2' WHERE class_id='c1'").run();
    }
  }});
  const body={class_id:'c1',assignment_version:'v1',expected_student_revision:0,
    client_request_id:'first',patch:{written:{text:'First'}}};
  assert.equal((await call('/student/responses/a1',{method:'POST',body})).status,200);
  const res=await call('/student/responses/a1',{method:'POST',body:{...body,expected_student_revision:1,client_request_id:'next'}});
  assert.equal(res.status,409);
  assert.equal((await res.json()).error.code,'REVISION_CONFLICT');
  assert.equal(db.prepare("SELECT student_revision FROM assignment_response_blobs WHERE assignment_id='a1'").get().student_revision,1);
});

test('lesson authorization uses one class lookup and denies nonmembers and unknown items',async t=>{
  const {call,db,queries}=setupEnv(t);
  for(const user of [teacher,studentA]){
    queries.length=0;
    const res=await call('/lessons/l1/comments?class_id=c1',{user});
    assert.equal(res.status,200);
    assert.equal((await res.json()).teacher_id,teacher.id);
    assert.equal(queries.filter(sql=>/FROM class_blobs\b|JOIN class_blobs\b/.test(sql)).length,1);
  }
  const body={class_id:'c1',expected_student_revision:0,client_request_id:'invalid',comments:[{id:'c',body:'Comment'}]};
  assert.equal((await call('/lessons/unknown/student-comments',{method:'POST',body})).status,403);
  db.prepare("DELETE FROM class_blob_memberships WHERE user_id='student-a'").run();
  assert.equal((await call('/lessons/l1/comments?class_id=c1')).status,403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lesson_student_comment_blobs').get().n,0);
});

test('student comment saves fail closed on corrupt class data',async t=>{
  const {call,db}=setupEnv(t,{classBytes:new Uint8Array([1,2,3])});
  const body={class_id:'c1',expected_student_revision:0,client_request_id:'invalid',comments:[{id:'c',body:'Comment'}]};
  assert.equal((await call('/lessons/l1/student-comments',{method:'POST',body})).status,403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lesson_student_comment_blobs').get().n,0);
});

test('teacher evaluations are independent of ordinary replies and lock only on a saved assignment evaluation',async t=>{
  const course=JSON.parse(await new Response(new Blob([defaultPublishedClassBytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  course.units[0].items[0].definition_revision='ver-1';
  const {call,db}=setupEnv(t,{classBytes:await gzipJsonBytes(course)});
  const write=(path,body,user=teacher)=>call(path,{method:'POST',body:{class_id:'c1',...body},user});
  const video={id:'video-1',body:'Video response',asset_id:'student-video',status:'published'};
  assert.equal((await write('/lessons/a1/student-comments',{assignment_version:'ver-1',expected_student_revision:0,client_request_id:'ev-student',comments:[video]},studentA)).status,200);
  const base='/lessons/a1/student-comments/student-a';
  const entry={id:'ev1',start:3,end:3,note:'Watch again',private_note:'private',clips:[],status:'draft'};
  assert.equal((await write(base+'/evaluations',{expected_teacher_revision:0,client_request_id:'ev-empty',evaluation:{target_comment_id:video.id,feedback:[]}})).status,200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assignment_response_blobs WHERE locked=1").get().n,0);
  assert.equal((await write(base+'/evaluations',{expected_teacher_revision:1,client_request_id:'ev-save',evaluation:{target_comment_id:video.id,feedback:[entry]}})).status,200);
  let student=await (await call('/lessons/a1/comments?class_id=c1',{user:studentA})).json();
  assert.equal(student.locked,true);
  assert.deepEqual(student.student_threads[0].teacher_replies,[]);
  assert.deepEqual(student.student_threads[0].teacher_evaluations,[]);
  assert.equal((await write(base+'/evaluations',{expected_teacher_revision:2,client_request_id:'ev-publish',evaluation:{target_comment_id:video.id,feedback:[{...entry,status:'published'}]}})).status,200);
  assert.equal((await write(base+'/replies',{expected_teacher_revision:3,client_request_id:'ev-reply',replies:[{id:'ordinary',target_comment_id:video.id,body:'Ordinary reply'}]})).status,200);
  student=await (await call('/lessons/a1/comments?class_id=c1',{user:studentA})).json();
  const thread=student.student_threads[0];
  assert.deepEqual(thread.teacher_replies.map(r=>r.id),['ordinary']);
  assert.equal(thread.teacher_evaluations[0].feedback[0].note,'Watch again');
  assert.equal('private_note' in thread.teacher_evaluations[0].feedback[0],false);
  const teacherView=await (await call('/lessons/a1/comments?class_id=c1',{user:teacher})).json();
  assert.equal(teacherView.student_threads[0].teacher_evaluations[0].feedback[0].private_note,'private');
  assert.equal((await write('/lessons/a1/student-comments',{assignment_version:'ver-1',expected_student_revision:1,client_request_id:'ev-after-lock',comments:[]},studentA)).status,409);
});
