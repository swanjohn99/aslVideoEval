import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {
  defaultAccommodation,
  isDefaultAccommodation,
  validateAccommodation,
  resolveEffectiveAssessment,
  formatDurationBrief,
  summarizeAccommodation
} from '../../shared/classes-data/accommodations.js';
import {
  loadEnrolledStudentClass,
  loadTeacherAssignmentAccommodations,
  saveTeacherAssignmentAccommodation
} from '../../cloudflare/class-blobs.js';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {
  loadStudentAssignmentAttempts,
  startStudentAssignmentAttempt,
  saveStudentResponse,
  saveStudentLessonComments
} from '../../cloudflare/response-comment-blobs.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const teacher={id:'teacher-1',email:'t@example.edu',display_name:'Prof Rivera',studio_view:'teaching',onboarding_pending:0};
const studentA={id:'student-a',email:'a@example.edu',display_name:'Alice',studio_view:'participating',onboarding_pending:0};
const studentB={id:'student-b',email:'b@example.edu',display_name:'Bob',studio_view:'participating',onboarding_pending:0};
const studentC={id:'student-c',email:'c@example.edu',display_name:'',studio_view:'participating',onboarding_pending:0};

const m0127=await readFile(new URL('../../migrations-personal/0127_class_blobs.sql',import.meta.url),'utf8');
const m0128=await readFile(new URL('../../migrations-personal/0128_class_blob_invitations.sql',import.meta.url),'utf8');
const m0129=await readFile(new URL('../../migrations-personal/0129_class_blob_assets.sql',import.meta.url),'utf8');
const m0130=await readFile(new URL('../../migrations-personal/0130_response_and_comment_blobs.sql',import.meta.url),'utf8');
const m0131=await readFile(new URL('../../migrations-personal/0131_assignment_activity_index.sql',import.meta.url),'utf8');
const m0133=await readFile(new URL('../../migrations-personal/0133_class_assignment_activity.sql',import.meta.url),'utf8');
const m0135=await readFile(new URL('../../migrations-personal/0135_teacher_sync_efficiency.sql',import.meta.url),'utf8');
const m0136=await readFile(new URL('../../migrations-personal/0136_d1_read_efficiency_followup.sql',import.meta.url),'utf8');
const m0137=await readFile(new URL('../../migrations-personal/0137_student_thread_reviews.sql',import.meta.url),'utf8');
const m0140=await readFile(new URL('../../migrations-personal/0140_student_visible_feedback_revision.sql',import.meta.url),'utf8');
const m0141=await readFile(new URL('../../migrations-personal/0141_studio_comment_attachments.sql',import.meta.url),'utf8');
const mAccess=await readFile(new URL('../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql',import.meta.url),'utf8');
const mAcc=await readFile(new URL('../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_accommodations.sql',import.meta.url),'utf8');

async function gzipJson(value){
  const stream=new Blob([new TextEncoder().encode(JSON.stringify(value))]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipJson(bytes){
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
}

function makeCourse(overrides={}){
  return {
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
          {
            id:'a-sub',type:'assignment',title:'Timed Video Assignment',publication_state:'published',
            starts_at:1000,ends_at:null,closes_at:null,definition_revision:'v1',
            comments:[{id:'q-note-1',comment_kind:'question',status:'published',timestamp:5,body:'Check in'}],
            assessment:{
              type:'submission',response_mode:'video',
              continuous_recording:true,timed_recording:true,time_limit_seconds:60,max_attempts:2
            }
          },
          {
            id:'a-plain',type:'assignment',title:'Default Submission',publication_state:'published',
            starts_at:1000,ends_at:null,closes_at:null,definition_revision:'v1'
          },
          {
            id:'a-quiz',type:'assignment',title:'Video Quiz',publication_state:'published',
            starts_at:1000,ends_at:null,closes_at:null,definition_revision:'qv1',
            assessment:{type:'quiz',written_response_enabled:false,questions:[]}
          },
          {
            id:'a-linked',type:'assignment',title:'Linked Assignment',publication_state:'published',
            starts_at:1000,ends_at:null,closes_at:null,definition_revision:'lv1',
            library_id:'lib-1',source:{mode:'link'},
            assessment:{
              type:'submission',response_mode:'video',
              continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:2
            }
          },
          {
            id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',
            starts_at:1000,ends_at:null
          }
        ]
      }
    ],
    ...overrides
  };
}

async function setupDb(t,{course=makeCourse(),active=1,includeAccommodationTables=true,beforeExec=null}={}){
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
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE assets (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, metadata_json TEXT);
    CREATE TABLE rich_text_attachments (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, filename TEXT, size INTEGER, ready INTEGER);
    CREATE TABLE library_blobs (
      entry_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      library_type TEXT NOT NULL,
      revision INTEGER NOT NULL,
      last_save_id TEXT,
      data BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE library_rollout_queue (
      owner_id TEXT PRIMARY KEY,
      last_attempt_at INTEGER NOT NULL DEFAULT 0,
      completed_at INTEGER
    );
    CREATE TABLE media_workflows (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      asset_id TEXT,
      status TEXT NOT NULL
    );
  `);
  db.exec(m0135);
  db.exec('ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;');
  db.exec(m0136);
  db.exec(m0140);
  db.exec(m0141);
  db.exec(mAccess);
  if(includeAccommodationTables)db.exec(mAcc);

  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(teacher.id,teacher.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentA.id,studentA.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentB.id,studentB.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentC.id,null);

  const bytes=await gzipJson(course);
  db.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES('c1','teacher-1',?,1,1,'s1',?,?,0,1000)
  `).run(active,bytes,bytes);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','a@example.edu','student-a',1000)").run();
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m2','c1','b@example.edu','student-b',1000)").run();
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m3','c1','c@example.edu','student-c',1000)").run();

  const libBytes=await gzipJson({id:'lib-1',title:'Linked Source'});
  db.prepare("INSERT INTO library_blobs(entry_id,owner_id,library_type,revision,last_save_id,data,updated_at) VALUES('lib-1','teacher-1','assignment',1,'ls1',?,1000)").run(libBytes);

  const makeStatement=(sql,params=[])=>({
    bind:(...next)=>makeStatement(sql,next),
    all:async()=>{beforeExec?.('all',sql,params,db);return {results:db.prepare(sql).all(...params)};},
    first:async()=>{beforeExec?.('first',sql,params,db);return db.prepare(sql).get(...params)??null;},
    run:async()=>{beforeExec?.('run',sql,params,db);const r=db.prepare(sql).run(...params);return {meta:{changes:r.changes}};},
    _sql:sql,_params:params
  });
  const d1={
    prepare:sql=>makeStatement(sql),
    batch:async stmts=>{
      const out=[];
      for(const s of stmts){
        if(/^\s*SELECT/i.test(s._sql))out.push(await s.all());
        else out.push(await s.run());
      }
      return out;
    }
  };
  const env={APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',DB:d1};
  const call=(path,{method='GET',body=null,rawBody=null,headers={},user=teacher,customOrigin=origin}={})=>{
    const full=new URL(prefix+path,origin);
    const reqHeaders={...headers};
    if(customOrigin!==null&&(method!=='GET'))reqHeaders.Origin=customOrigin;
    if(body!==null&&!reqHeaders['Content-Type'])reqHeaders['Content-Type']='application/json';
    const payload=rawBody!==null?rawBody:(body!==null?JSON.stringify(body):undefined);
    return handleClasses(new Request(full,{method,headers:reqHeaders,body:payload}),env,user,full.pathname);
  };
  return {db,d1,env,call};
}

// ---------------------------------------------------------------------------
// 1. shared/classes-data/accommodations.js
// ---------------------------------------------------------------------------
test('accommodations shared contracts: defaults, validation, resolution, formatting, and summaries',()=>{
  const def=defaultAccommodation();
  assert.deepEqual(def,{
    max_attempts_mode:'inherit',
    max_attempts:null,
    time_limit_mode:'inherit',
    time_limit_seconds:null,
    continuous_recording_mode:'inherit'
  });

  // isDefaultAccommodation
  assert.equal(isDefaultAccommodation(null),true);
  assert.equal(isDefaultAccommodation(undefined),true);
  assert.equal(isDefaultAccommodation('nope'),true);
  assert.equal(isDefaultAccommodation({}),true);
  assert.equal(isDefaultAccommodation(def),true);
  assert.equal(isDefaultAccommodation({...def,max_attempts_mode:'unlimited'}),false);
  assert.equal(isDefaultAccommodation({...def,time_limit_mode:'unlimited'}),false);
  assert.equal(isDefaultAccommodation({...def,continuous_recording_mode:'allowed'}),false);

  // validateAccommodation
  assert.deepEqual(validateAccommodation(null),def);
  assert.deepEqual(validateAccommodation(undefined),def);
  assert.deepEqual(validateAccommodation({}),def);
  assert.throws(()=>validateAccommodation('bad'));
  assert.throws(()=>validateAccommodation({max_attempts_mode:'invalid'}));
  assert.throws(()=>validateAccommodation({time_limit_mode:'invalid'}));
  assert.throws(()=>validateAccommodation({continuous_recording_mode:'invalid'}));

  assert.deepEqual(validateAccommodation({
    max_attempts_mode:'limit',max_attempts:3,
    time_limit_mode:'limit',time_limit_seconds:90,
    continuous_recording_mode:'allowed'
  }),{
    max_attempts_mode:'limit',max_attempts:3,
    time_limit_mode:'limit',time_limit_seconds:90,
    continuous_recording_mode:'allowed'
  });

  assert.throws(()=>validateAccommodation({max_attempts_mode:'limit',max_attempts:0}));
  assert.throws(()=>validateAccommodation({max_attempts_mode:'limit',max_attempts:101}));
  assert.throws(()=>validateAccommodation({max_attempts_mode:'inherit',max_attempts:2}),/max_attempts must be null/);
  assert.throws(()=>validateAccommodation({max_attempts_mode:'unlimited',max_attempts:1}),/max_attempts must be null/);

  assert.throws(()=>validateAccommodation({time_limit_mode:'limit',time_limit_seconds:0}));
  assert.throws(()=>validateAccommodation({time_limit_mode:'limit',time_limit_seconds:3601}));
  assert.throws(()=>validateAccommodation({time_limit_mode:'inherit',time_limit_seconds:30}),/time_limit_seconds must be null/);
  assert.throws(()=>validateAccommodation({time_limit_mode:'unlimited',time_limit_seconds:30}),/time_limit_seconds must be null/);

  // resolveEffectiveAssessment
  const quiz={type:'quiz',written_response_enabled:false,questions:[{id:'q1'}]};
  const resolvedQuiz=resolveEffectiveAssessment(quiz,{max_attempts_mode:'unlimited'});
  assert.deepEqual(resolvedQuiz,quiz);
  assert.notEqual(resolvedQuiz,quiz);

  const fallbackSub=resolveEffectiveAssessment(null,null);
  assert.equal(fallbackSub.type,'submission');
  assert.equal(fallbackSub.continuous_recording,false);
  assert.equal(fallbackSub.timed_recording,false);
  assert.equal(fallbackSub.time_limit_seconds,null);
  assert.equal(fallbackSub.max_attempts,null);

  const baseSub={
    type:'submission',response_mode:'',
    continuous_recording:true,timed_recording:true,time_limit_seconds:60,max_attempts:2
  };
  assert.deepEqual(resolveEffectiveAssessment(baseSub,{
    continuous_recording_mode:'allowed',
    time_limit_mode:'unlimited',
    max_attempts_mode:'unlimited'
  }),{
    type:'submission',response_mode:'choice',
    continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null
  });

  assert.deepEqual(resolveEffectiveAssessment({
    type:'submission',response_mode:'video',
    continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null
  },{
    continuous_recording_mode:'required',
    time_limit_mode:'limit',time_limit_seconds:120,
    max_attempts_mode:'limit',max_attempts:5
  }),{
    type:'submission',response_mode:'video',
    continuous_recording:true,timed_recording:true,time_limit_seconds:120,max_attempts:5
  });

  // formatDurationBrief
  assert.equal(formatDurationBrief(NaN),'');
  assert.equal(formatDurationBrief(0),'');
  assert.equal(formatDurationBrief(-10),'');
  assert.equal(formatDurationBrief(45),'45s');
  assert.equal(formatDurationBrief(120),'2 min');
  assert.equal(formatDurationBrief(95),'1m 35s');

  // summarizeAccommodation
  assert.equal(summarizeAccommodation(null),'Class default');
  assert.equal(summarizeAccommodation(def),'Class default');
  assert.equal(summarizeAccommodation({
    time_limit_mode:'limit',time_limit_seconds:90,
    max_attempts_mode:'limit',max_attempts:1,
    continuous_recording_mode:'required'
  }),'Time limit: 1m 30s · 1 attempt · Continuous recording');
  assert.equal(summarizeAccommodation({
    time_limit_mode:'unlimited',time_limit_seconds:null,
    max_attempts_mode:'limit',max_attempts:3,
    continuous_recording_mode:'allowed'
  }),'No time limit · 3 attempts · Pause allowed');
  assert.equal(summarizeAccommodation({
    time_limit_mode:'inherit',time_limit_seconds:null,
    max_attempts_mode:'unlimited',max_attempts:null,
    continuous_recording_mode:'inherit'
  }),'Unlimited attempts');
  assert.equal(summarizeAccommodation({max_attempts_mode:'unknown'}),'Class default');
});

// ---------------------------------------------------------------------------
// 2. cloudflare/class-blobs.js accommodations & student projection
// ---------------------------------------------------------------------------
test('class-blobs: loadTeacherAssignmentAccommodations, saveTeacherAssignmentAccommodation, and loadEnrolledStudentClass projection',async t=>{
  const {db,d1}=await setupDb(t);

  // Validation errors on invalid IDs
  await assert.rejects(()=>loadTeacherAssignmentAccommodations(d1,'','c1','a-sub'),TypeError);
  await assert.rejects(()=>saveTeacherAssignmentAccommodation(d1,'',{classId:'c1',assignmentId:'a-sub',userId:'student-a',body:{}}),TypeError);

  // Unknown class returns null
  assert.equal(await loadTeacherAssignmentAccommodations(d1,'teacher-1','missing','a-sub'),null);
  assert.equal(await saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'missing',assignmentId:'a-sub',userId:'student-a',body:{}}),null);

  // Unknown assignment throws 404
  await assert.rejects(
    ()=>loadTeacherAssignmentAccommodations(d1,'teacher-1','c1','nope'),
    err=>err.status===404&&err.code==='NOT_FOUND'
  );
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'nope',userId:'student-a',body:{}}),
    err=>err.status===404&&err.code==='NOT_FOUND'
  );

  // Quiz assignment: load works with editable=false, save rejects 400
  const quizList=await loadTeacherAssignmentAccommodations(d1,'teacher-1','c1','a-quiz');
  assert.equal(quizList.is_quiz,true);
  assert.equal(quizList.editable,false);
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'a-quiz',userId:'student-a',body:{max_attempts_mode:'unlimited'}}),
    err=>err.status===400
  );

  // Plain assignment without assessment field falls back to defaultAssessment('submission')
  const plainList=await loadTeacherAssignmentAccommodations(d1,'teacher-1','c1','a-plain');
  assert.equal(plainList.editable,true);
  assert.equal(plainList.defaults.type,'submission');

  // Unenrolled student rejected with 404
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'a-sub',userId:'ghost',body:{max_attempts_mode:'unlimited'}}),
    err=>err.status===404
  );

  // Invalid accommodation body rejected with 400
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'a-sub',userId:'student-a',body:{max_attempts_mode:'limit',max_attempts:0}}),
    err=>err.status===400
  );

  // Save accommodation for studentA (INSERT) then update (ON CONFLICT DO UPDATE)
  const saved1=await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-sub',userId:'student-a',
    body:{max_attempts_mode:'limit',max_attempts:4,time_limit_mode:'limit',time_limit_seconds:180,continuous_recording_mode:'allowed'}
  },2000);
  const memberA1=saved1.members.find(m=>m.user_id==='student-a');
  assert.equal(memberA1.effective_assessment.max_attempts,4);
  assert.equal(memberA1.effective_assessment.time_limit_seconds,180);
  assert.equal(memberA1.effective_assessment.continuous_recording,false);

  const saved2=await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-sub',userId:'student-a',
    body:{max_attempts_mode:'unlimited',max_attempts:null,time_limit_mode:'unlimited',time_limit_seconds:null,continuous_recording_mode:'allowed'}
  },2100);
  const memberA2=saved2.members.find(m=>m.user_id==='student-a');
  assert.equal(memberA2.effective_assessment.max_attempts,null);
  assert.equal(memberA2.effective_assessment.timed_recording,false);

  // Also seed a quiz accommodation row directly and a denied assignment to cover applyStudentAccommodations branches
  db.prepare(`
    INSERT INTO class_blob_assignment_accommodations(class_id,assignment_id,user_id,max_attempts_mode,max_attempts,time_limit_mode,time_limit_seconds,continuous_recording_mode,updated_at)
    VALUES('c1','a-quiz','student-a','unlimited',NULL,'inherit',NULL,'inherit',2100)
  `).run();
  db.prepare("INSERT INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES('c1','a-linked',2100)").run();

  // loadEnrolledStudentClass applies accommodations AND filters denied assignments
  const studentAClass=await loadEnrolledStudentClass(d1,'student-a','c1');
  const decodedA=await gunzipJson(studentAClass.data);
  const itemsA=decodedA.units[0].items;
  assert.equal(itemsA.some(i=>i.id==='a-linked'),false);
  const subA=itemsA.find(i=>i.id==='a-sub');
  assert.equal(subA.assessment.max_attempts,null);
  assert.equal(subA.assessment.timed_recording,false);
  assert.equal(subA.assessment.continuous_recording,false);
  assert.equal(itemsA.find(i=>i.id==='a-quiz').assessment.type,'quiz');
  assert.equal(itemsA.find(i=>i.id==='l1').type,'lesson');

  // Student B has no accommodations -> loads with empty accommodation results (covers line 82 branch)
  const studentBClass=await loadEnrolledStudentClass(d1,'student-b','c1');
  assert.ok(studentBClass);

  // Reset studentA accommodation back to default -> deletes row
  const reset=await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-sub',userId:'student-a',
    body:{max_attempts_mode:'inherit',time_limit_mode:'inherit',continuous_recording_mode:'inherit'}
  },2200);
  assert.equal(reset.members.find(m=>m.user_id==='student-a').effective_assessment.max_attempts,2);

  // Ended class (active=0) -> save throws READ_ONLY 403, load returns editable=false
  db.prepare("UPDATE class_blobs SET active=0, teacher_revision=teacher_revision+1, last_save_id='ended' WHERE class_id='c1'").run();
  const endedList=await loadTeacherAssignmentAccommodations(d1,'teacher-1','c1','a-sub');
  assert.equal(endedList.editable,false);
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'a-sub',userId:'student-a',body:{max_attempts_mode:'unlimited'}}),
    err=>err.status===403&&err.code==='READ_ONLY'
  );

  // Corrupt teacher_data -> caught and treated as assignment not found (404)
  db.prepare("UPDATE class_blobs SET active=1, teacher_revision=teacher_revision+1, last_save_id='corrupt', teacher_data=? WHERE class_id='c1'").run(new Uint8Array([1,2,3]));
  await assert.rejects(()=>loadTeacherAssignmentAccommodations(d1,'teacher-1','c1','a-sub'),err=>err.status===404);
  await assert.rejects(
    ()=>saveTeacherAssignmentAccommodation(d1,'teacher-1',{classId:'c1',assignmentId:'a-sub',userId:'student-a',body:{}}),
    err=>err.status===404
  );
});

test('class-blobs: loadEnrolledStudentClass handles missing accommodation table, null results, and non-table DB errors',async t=>{
  // Missing accommodation table -> swallowed cleanly
  const {d1:noTableDb}=await setupDb(t,{includeAccommodationTables:false});
  const loaded=await loadEnrolledStudentClass(noTableDb,'student-a','c1');
  assert.ok(loaded);

  // Null results from accommodations query -> covers `results||[]` falsy branch on line 82
  const {d1:baseDb}=await setupDb(t);
  const nullResultsDb={
    prepare:sql=>{
      const stmt=baseDb.prepare(sql);
      if(!sql.includes('class_blob_assignment_accommodations'))return stmt;
      return {bind:(...args)=>({all:async()=>({results:null}),_args:args})};
    }
  };
  assert.ok(await loadEnrolledStudentClass(nullResultsDb,'student-a','c1'));

  // Unexpected DB error on accommodations table -> rethrown
  const errorDb={
    prepare:sql=>{
      const stmt=baseDb.prepare(sql);
      if(!sql.includes('class_blob_assignment_accommodations'))return stmt;
      return {bind:()=>({all:async()=>{throw new Error('D1_INTERNAL_ERROR');}})};
    }
  };
  await assert.rejects(()=>loadEnrolledStudentClass(errorDb,'student-a','c1'),/D1_INTERNAL_ERROR/);
});

// ---------------------------------------------------------------------------
// 3. cloudflare/classes-data/routes.js routes & regressed lines
// ---------------------------------------------------------------------------
test('routes: teacher assignment access, accommodations, library, teacher responses, and student start/attempts routes',async t=>{
  let failSql=null;
  const {call}=await setupDb(t,{
    beforeExec:(_op,sql)=>{
      if(failSql&&sql.includes(failSql))throw new Error('DB_UNAVAILABLE');
    }
  });

  // Regressed lines 635, 637, 640, 660: /teacher/library/revisions and /teacher/library/:entryId
  const libRevs=await call('/teacher/library/revisions',{user:teacher});
  assert.equal(libRevs.status,200);
  assert.equal((await libRevs.json()).entries.length,1);
  const libEntry=await call('/teacher/library/lib-1',{user:teacher});
  assert.equal(libEntry.status,200);
  assert.equal(libEntry.headers.get('X-Library-Type'),'assignment');
  assert.equal(libEntry.headers.get('X-Library-Revision'),'1');
  failSql='library_blobs';
  assert.equal((await call('/teacher/library/revisions',{user:teacher})).status,503);
  failSql=null;

  // Regressed lines 956, 960: /teacher/responses/:assignmentId?class_id=c1
  const respList=await call('/teacher/responses/a-sub?class_id=c1',{user:teacher});
  assert.equal(respList.status,200);
  assert.deepEqual((await respList.json()).responses,[]);
  failSql='assignment_response_blobs';
  assert.equal((await call('/teacher/responses/a-sub?class_id=c1',{user:teacher})).status,503);
  failSql=null;

  // Teacher assignment access routes
  assert.equal((await call('/teacher/classes/%E0%A4%A/assignments/a-sub/access')).status,400);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'POST'})).status,405);
  assert.equal((await call('/teacher/classes/missing/assignments/a-sub/access')).status,404);
  const accGet=await call('/teacher/classes/c1/assignments/a-sub/access');
  assert.equal(accGet.status,200);
  failSql='class_blobs';
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access')).status,503);
  failSql=null;

  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'PUT',customOrigin:'https://evil.example',body:{}})).status,403);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'PUT',rawBody:'{bad',headers:{'Content-Type':'application/json'}})).status,400);
  assert.equal((await call('/teacher/classes/missing/assignments/a-sub/access',{method:'PUT',body:{action:'set_mode',mode:'selected',user_ids:[]}})).status,404);
  assert.equal((await call('/teacher/classes/c1/assignments/nope/access',{method:'PUT',body:{action:'set_mode',mode:'selected',user_ids:[]}})).status,404);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'PUT',body:{action:'unknown'}})).status,400);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'PUT',body:{action:'set_mode',mode:'selected',user_ids:['student-a']}})).status,200);
  failSql='class_blobs';
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/access',{method:'PUT',body:{action:'set_mode',mode:'all'}})).status,503);
  failSql=null;

  // Teacher accommodation list route
  assert.equal((await call('/teacher/classes/%E0%A4%A/assignments/a-sub/accommodations')).status,400);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations',{method:'POST'})).status,405);
  assert.equal((await call('/teacher/classes/missing/assignments/a-sub/accommodations')).status,404);
  assert.equal((await call('/teacher/classes/c1/assignments/nope/accommodations')).status,404);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations')).status,200);
  failSql='class_blobs';
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations')).status,503);
  failSql=null;

  // Teacher accommodation save route (includes regressed line 831)
  assert.equal((await call('/teacher/classes/%E0%A4%A/assignments/a-sub/accommodations/student-a',{method:'PUT',body:{}})).status,400);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{method:'GET'})).status,405);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{method:'PUT',customOrigin:'https://evil.example',body:{}})).status,403);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{method:'PUT',rawBody:'{bad',headers:{'Content-Type':'application/json'}})).status,400);
  assert.equal((await call('/teacher/classes/missing/assignments/a-sub/accommodations/student-a',{method:'PUT',body:{max_attempts_mode:'unlimited'}})).status,404);
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{method:'PUT',body:{max_attempts_mode:'limit',max_attempts:0}})).status,400);
  const saveAcc=await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{
    method:'PUT',
    body:{max_attempts_mode:'limit',max_attempts:3,time_limit_mode:'limit',time_limit_seconds:120,continuous_recording_mode:'allowed'}
  });
  assert.equal(saveAcc.status,200);
  failSql='class_blobs';
  assert.equal((await call('/teacher/classes/c1/assignments/a-sub/accommodations/student-a',{method:'PUT',body:{max_attempts_mode:'unlimited'}})).status,503);
  failSql=null;

  // Student start & attempts routes
  assert.equal((await call('/student/responses/a-sub/start',{method:'GET',user:studentA})).status,405);
  assert.equal((await call('/student/responses/%E0%A4%A/start',{method:'POST',user:studentA,body:{}})).status,400);
  assert.equal((await call('/student/responses/a-sub/start',{method:'POST',user:studentA,rawBody:'{bad',headers:{'Content-Type':'application/json'}})).status,400);
  assert.equal((await call('/student/responses/a-sub/start',{method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'v1'}})).status,200);

  assert.equal((await call('/student/assignments/%E0%A4%A/attempts?class_id=c1',{user:studentA})).status,400);
  assert.equal((await call('/student/assignments/a-sub/attempts',{user:studentA})).status,400);
  assert.equal((await call('/student/assignments/a-sub/attempts',{method:'DELETE',user:studentA})).status,405);
  const attemptsGet=await call('/student/assignments/a-sub/attempts?class_id=c1',{user:studentA});
  assert.equal(attemptsGet.status,200);
  assert.equal((await attemptsGet.json()).attempts_used,0);
  const attemptsPost=await call('/student/assignments/a-sub/attempts',{
    method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'v1'}
  });
  assert.equal(attemptsPost.status,201);
  assert.equal((await attemptsPost.json()).attempts_used,1);
  assert.equal((await call('/student/assignments/a-quiz/attempts',{
    method:'POST',user:studentA,body:{class_id:'c1',assignment_version:'qv1'}
  })).status,400);
});

// ---------------------------------------------------------------------------
// 4. cloudflare/response-comment-blobs.js limits, attempts, and comment enforcement
// ---------------------------------------------------------------------------
test('response-comment-blobs: attempts lifecycle, time/continuous/attempt limits, accommodations, and explicit attempt matching',async t=>{
  const {db,d1}=await setupDb(t);

  // Seed video assets with various durations and malformed metadata
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-ok','student-a',?)").run(JSON.stringify({duration:61}));
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-too-long','student-a',?)").run(JSON.stringify({duration:65}));
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-bad-meta','student-a','not-json')").run();
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-null-meta','student-a',NULL)").run();
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-ok-2','student-a',?)").run(JSON.stringify({duration:30}));
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('vid-ok-3','student-a',?)").run(JSON.stringify({duration:30}));

  // Invalid params
  await assert.rejects(()=>loadStudentAssignmentAttempts(d1,'','a-sub','c1'),err=>err.status===400);
  await assert.rejects(()=>startStudentAssignmentAttempt(d1,'','a-sub',{class_id:'c1',assignment_version:'v1'}),err=>err.status===400);

  // Ineligible student (restricted assignment without grant)
  db.prepare("INSERT INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES('c1','a-sub',1000)").run();
  await assert.rejects(()=>loadStudentAssignmentAttempts(d1,'student-b','a-sub','c1'),err=>err.status===403&&err.code==='NOT_ELIGIBLE');
  db.prepare("DELETE FROM class_blob_assignment_restrictions WHERE class_id='c1' AND assignment_id='a-sub'").run();

  // Assignment not found in course
  await assert.rejects(()=>loadStudentAssignmentAttempts(d1,'student-a','missing-assign','c1'),err=>err.status===404&&err.code==='ASSIGNMENT_NOT_FOUND');

  // Continuous recording required -> uploaded video rejected
  await assert.rejects(
    ()=>saveStudentResponse(d1,'student-a','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'r-up',
      patch:{video:{asset_id:'vid-ok',recording_source:'uploaded'}}
    },2000),
    err=>err.status===400&&err.code==='CONTINUOUS_RECORDING_REQUIRED'
  );

  // Time limit exceeded (> 60 + 2s tolerance) -> rejected
  await assert.rejects(
    ()=>saveStudentResponse(d1,'student-a','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'r-long',
      patch:{video:{asset_id:'vid-too-long',recording_source:'camera'}}
    },2000),
    err=>err.status===400&&err.code==='TIME_LIMIT_EXCEEDED'
  );

  // Start attempt 1 explicitly
  const att1=await startStudentAssignmentAttempt(d1,'student-a','a-sub',{class_id:'c1',assignment_version:'v1'},2000);
  assert.equal(att1.attempt.attempt_number,1);
  assert.equal(att1.attempt.status,'started');

  // Unknown explicit attempt_id -> 404 ATTEMPT_NOT_FOUND
  await assert.rejects(
    ()=>saveStudentResponse(d1,'student-a','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'r-bad-att',
      patch:{video:{asset_id:'vid-ok',recording_source:'camera',attempt_id:'no-such-attempt'}}
    },2050),
    err=>err.status===404&&err.code==='ATTEMPT_NOT_FOUND'
  );

  // Submit video referencing explicit attempt 1 (61s <= 60+2s tolerance -> allowed)
  const sub1=await saveStudentResponse(d1,'student-a','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'r-sub-1',
    patch:{video:{asset_id:'vid-ok',recording_source:'camera',attempt_id:att1.attempt.id}}
  },2100);
  assert.equal(sub1.student_revision,1);

  // Reusing submitted attempt 1 with a DIFFERENT asset_id -> 409 ATTEMPT_ALREADY_USED
  await assert.rejects(
    ()=>saveStudentResponse(d1,'student-a','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:1,client_request_id:'r-reuse-diff',
      patch:{video:{asset_id:'vid-ok-2',recording_source:'camera',attempt_id:att1.attempt.id}}
    },2150),
    err=>err.status===409&&err.code==='ATTEMPT_ALREADY_USED'
  );

  // Reusing submitted attempt 1 with SAME asset_id -> allowed
  const sameAsset=await saveStudentResponse(d1,'student-a','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:1,client_request_id:'r-reuse-same',
    patch:{video:{asset_id:'vid-ok',recording_source:'camera',attempt_id:att1.attempt.id}}
  },2160);
  assert.equal(sameAsset.student_revision,2);

  // Start attempt 2 and complete it implicitly (no attempt_id passed -> picks latest open 'started' attempt)
  const att2=await startStudentAssignmentAttempt(d1,'student-a','a-sub',{class_id:'c1',assignment_version:'v1'},2200);
  assert.equal(att2.attempt.attempt_number,2);
  const sub2=await saveStudentResponse(d1,'student-a','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:2,client_request_id:'r-sub-2',
    patch:{video:{asset_id:'vid-bad-meta',recording_source:'camera'}}
  },2250);
  assert.equal(sub2.student_revision,3);

  // Attempt limit (2) now reached -> starting attempt 3 or direct video submit both fail with 409 ATTEMPT_LIMIT_REACHED
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-a','a-sub',{class_id:'c1',assignment_version:'v1'},2300),
    err=>err.status===409&&err.code==='ATTEMPT_LIMIT_REACHED'
  );
  await assert.rejects(
    ()=>saveStudentResponse(d1,'student-a','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:3,client_request_id:'r-sub-3',
      patch:{video:{asset_id:'vid-null-meta',recording_source:'camera'}}
    },2310),
    err=>err.status===409&&err.code==='ATTEMPT_LIMIT_REACHED'
  );

  // Load attempts list verifies 2 submitted attempts
  const list=await loadStudentAssignmentAttempts(d1,'student-a','a-sub','c1');
  assert.equal(list.attempts_used,2);
  assert.equal(list.attempts[0].status,'submitted');
  assert.equal(list.attempts[1].status,'submitted');

  // Grant accommodation to studentA (3 attempts, 90s limit, pause/upload allowed) -> direct submit inserts attempt 3!
  await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-sub',userId:'student-a',
    body:{max_attempts_mode:'limit',max_attempts:3,time_limit_mode:'limit',time_limit_seconds:90,continuous_recording_mode:'allowed'}
  },2350);
  const sub3=await saveStudentResponse(d1,'student-a','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:3,client_request_id:'r-sub-3-acc',
    patch:{video:{asset_id:'vid-too-long',recording_source:'uploaded'}}
  },2400);
  assert.equal(sub3.student_revision,4);

  // Version mismatch & locked checks in verifyAttemptStartEligibility
  await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-sub',userId:'student-a',
    body:{max_attempts_mode:'unlimited',time_limit_mode:'inherit',continuous_recording_mode:'inherit'}
  },2450);
  db.prepare("UPDATE assignment_response_blobs SET assignment_version='v0' WHERE assignment_id='a-sub' AND student_id='student-a'").run();
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-a','a-sub',{class_id:'c1',assignment_version:'v1'},2500),
    err=>err.status===409&&err.code==='VERSION_MISMATCH'
  );
  db.prepare("UPDATE assignment_response_blobs SET assignment_version='v1', locked=1 WHERE assignment_id='a-sub' AND student_id='student-a'").run();
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-a','a-sub',{class_id:'c1',assignment_version:'v1'},2510),
    err=>err.status===409&&err.code==='SUBMISSION_LOCKED'
  );

  // Singular attempt limit message (max_attempts === 1)
  await saveTeacherAssignmentAccommodation(d1,'teacher-1',{
    classId:'c1',assignmentId:'a-plain',userId:'student-b',
    body:{max_attempts_mode:'limit',max_attempts:1,time_limit_mode:'inherit',continuous_recording_mode:'inherit'}
  },2600);
  await startStudentAssignmentAttempt(d1,'student-b','a-plain',{class_id:'c1',assignment_version:'v1'},2610);
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-b','a-plain',{class_id:'c1',assignment_version:'v1'},2620),
    err=>err.status===409&&/1 allowed recording attempt for/.test(err.message)
  );
});

test('response-comment-blobs: linked sources, concurrent guard failure, comment attempt enforcement, and missing-table fallback',async t=>{
  // 1. Linked assignment start + source deletion / concurrent revision conflict
  let hookAction=null;
  const {db,d1}=await setupDb(t,{
    beforeExec:(op,sql,_params,sqlite)=>{
      if(op==='run'&&hookAction&&sql.includes('INSERT INTO class_blob_assignment_attempts')){
        if(hookAction==='delete-source'){
          sqlite.prepare("DELETE FROM library_blobs WHERE entry_id='lib-1'").run();
        }else if(hookAction==='bump-rev'){
          sqlite.prepare("UPDATE class_blobs SET teacher_revision=teacher_revision+1, last_save_id='bump' WHERE class_id='c1'").run();
        }
        hookAction=null;
      }
    }
  });

  // Happy path on linked assignment (exercises buildSourceGuard with liveSourceIds)
  const linkedAtt=await startStudentAssignmentAttempt(d1,'student-a','a-linked',{class_id:'c1',assignment_version:'lv1'},3000);
  assert.equal(linkedAtt.attempt.attempt_number,1);

  // Concurrent source deletion during insert -> ASSIGNMENT_SOURCE_DELETED (409)
  hookAction='delete-source';
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-b','a-linked',{class_id:'c1',assignment_version:'lv1'},3100),
    err=>err.status===409&&err.code==='ASSIGNMENT_SOURCE_DELETED'
  );

  // Concurrent class revision change without linked source -> participationConflict (409)
  hookAction='bump-rev';
  await assert.rejects(
    ()=>startStudentAssignmentAttempt(d1,'student-b','a-sub',{class_id:'c1',assignment_version:'v1'},3200),
    err=>err.status===409
  );

  // 2. saveStudentLessonComments enforces limits & commits attempt statements for assignments, skips lessons & prior asset_ids
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('c-vid-1','student-b',?)").run(JSON.stringify({duration:20}));
  db.prepare("INSERT INTO assets(id,owner_id,metadata_json) VALUES('c-vid-2','student-b',?)").run(JSON.stringify({duration:20}));

  // Lesson comment -> no assignment attempt recorded
  const lessonRes=await saveStudentLessonComments(d1,'student-b','l1',{
    class_id:'c1',expected_student_revision:0,client_request_id:'lc-1',
    comments:[{id:'cm-l1',body:'Lesson note',asset_id:'c-vid-1',created_at:3300}]
  },3300);
  assert.equal(lessonRes.student_revision,1);

  // Assignment comment with recorded video -> enforces continuous/time/attempt limits and commits attempt
  const c1=await saveStudentLessonComments(d1,'student-b','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'ac-1',
    comments:[{id:'cm-1',body:'Video 1',asset_id:'c-vid-1',recording_source:'recorded',created_at:3400}]
  },3400);
  assert.equal(c1.student_revision,1);
  assert.equal((await loadStudentAssignmentAttempts(d1,'student-b','a-sub','c1')).attempts_used,1);

  // Re-saving same asset_id in comments skips re-enforcing / does not consume another attempt
  const c2=await saveStudentLessonComments(d1,'student-b','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:1,client_request_id:'ac-2',
    comments:[
      {id:'cm-1',body:'Video 1 edited',asset_id:'c-vid-1',recording_source:'recorded',created_at:3400},
      {id:'cm-2',body:'Text only',asset_id:null,created_at:3410}
    ]
  },3410);
  assert.equal(c2.student_revision,2);
  assert.equal((await loadStudentAssignmentAttempts(d1,'student-b','a-sub','c1')).attempts_used,1);

  // Uploading video comment on continuous-only assignment -> rejected
  await assert.rejects(
    ()=>saveStudentLessonComments(d1,'student-b','a-sub',{
      class_id:'c1',assignment_version:'v1',expected_student_revision:2,client_request_id:'ac-3',
      comments:[
        {id:'cm-1',body:'Video 1 edited',asset_id:'c-vid-1',recording_source:'recorded',created_at:3400},
        {id:'cm-3',body:'Upload attempt',asset_id:'c-vid-2',recording_source:'uploaded',created_at:3420}
      ]
    },3420),
    err=>err.status===400&&err.code==='CONTINUOUS_RECORDING_REQUIRED'
  );

  // 3. Missing accommodation/attempts tables fallback + non-table DB errors rethrown
  const {d1:noTableDb}=await setupDb(t,{includeAccommodationTables:false});
  const noTableSave=await saveStudentResponse(noTableDb,'student-a','a-sub',{
    class_id:'c1',assignment_version:'v1',expected_student_revision:0,client_request_id:'nt-1',
    patch:{video:{asset_id:'missing-asset',recording_source:'camera'}}
  },3500);
  assert.equal(noTableSave.student_revision,1);

  // Quiz video save skips submission limit enforcement (effective.type !== 'submission')
  const quizSave=await saveStudentResponse(noTableDb,'student-a','a-quiz',{
    class_id:'c1',assignment_version:'qv1',expected_student_revision:0,client_request_id:'nt-q1',
    patch:{video:{asset_id:'any-asset',recording_source:'uploaded'}}
  },3510);
  assert.equal(quizSave.student_revision,1);

  // Also exercise findQuizQuestionInfo when matchedItem.comments is an array containing a question comment (branch line 611)
  const quizCourseWithComments=makeCourse();
  const quizItem=(quizCourseWithComments.units[0].items||quizCourseWithComments.units[0].content_items).find(i=>i.id==='a-quiz');
  quizItem.comments=[
    {id:'q-comment-1',comment_kind:'question',question:{prompt:'Comment prompt?',choices:['Yes','No']}}
  ];
  const {d1:quizCommentDb}=await setupDb(t,{course:quizCourseWithComments,includeAccommodationTables:false});
  const quizSave2=await saveStudentResponse(quizCommentDb,'student-a','a-quiz',{
    class_id:'c1',
    assignment_version:'qv1',
    expected_student_revision:0,
    client_request_id:'quiz-comment-q1',
    patch:{quiz:{answers:[{question_id:'q-comment-1',answer:'Yes',answered_at:3520}]}}
  },3520);
  assert.equal(quizSave2.student_revision,1);

  // Non-missing-table DB errors in loadStudentAccommodation & loadAttemptRows are rethrown
  const accErrDb={
    prepare:sql=>{
      const stmt=d1.prepare(sql);
      if(sql.includes('class_blob_assignment_accommodations')){
        return {bind:()=>({first:async()=>{throw new Error('ACC_DB_FAIL');}})};
      }
      return stmt;
    }
  };
  await assert.rejects(()=>loadStudentAssignmentAttempts(accErrDb,'student-a','a-sub','c1'),/ACC_DB_FAIL/);

  const attErrDb={
    prepare:sql=>{
      const stmt=d1.prepare(sql);
      if(sql.includes('class_blob_assignment_attempts')){
        return {bind:()=>({all:async()=>{throw new Error('ATT_DB_FAIL');}})};
      }
      return stmt;
    }
  };
  await assert.rejects(()=>loadStudentAssignmentAttempts(attErrDb,'student-a','a-sub','c1'),/ATT_DB_FAIL/);
});
