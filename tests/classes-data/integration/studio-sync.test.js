import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {
  authorizeLessonReader,
  loadLessonCommentRevisions,
  loadLessonComments
} from '../../../cloudflare/response-comment-blobs.js';
import {createD1MetricsCollector,instrumentD1} from '../../../cloudflare/d1-metrics.js';
import {createCommentController} from '../../../web/classes-data/comment-controller.js';
import {createMemoryClassStorage,classSyncChannelName} from '../../../web/classes-data/workspace-store.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';
import {createStudentStudioStore} from '../../../web/classes-data/student-studio-store.js';
import {createTeacherStudioStore} from '../../../web/classes-data/teacher-studio-store.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const teacher={id:'teacher-sync',email:'t@example.edu',display_name:'Prof Sync',studio_view:'teaching',onboarding_pending:0};
const studentA={id:'student-a',email:'a@example.edu',display_name:'Alice',studio_view:'participating',onboarding_pending:0};
const studentB={id:'student-b',email:'b@example.edu',display_name:'Bob',studio_view:'participating',onboarding_pending:0};

const loadSql=name=>readFile(new URL('../../../migrations-personal/'+name,import.meta.url),'utf8');
const m0127=await loadSql('0127_class_blobs.sql');
const m0128=await loadSql('0128_class_blob_invitations.sql');
const m0129=await loadSql('0129_class_blob_assets.sql');
const m0130=await loadSql('0130_response_and_comment_blobs.sql');
const m0137=await loadSql('0137_student_thread_reviews.sql');
const m0131=await loadSql('0131_assignment_activity_index.sql');
const m0133=await loadSql('0133_class_assignment_activity.sql');
const m0134=await loadSql('0134_media_workflows_asset_index.sql');
const m0135=await loadSql('0135_teacher_sync_efficiency.sql');
const m0136=await loadSql('0136_d1_read_efficiency_followup.sql');
const m0138=await loadSql('0138_atomic_class_asset_sets.sql');
const m0139=await loadSql('0139_student_class_asset_revisions.sql');
const m0140=await loadSql('0140_student_visible_feedback_revision.sql');
const m0141Sel=await loadSql('0141_selective_inactive_sync_triggers.sql');
const m0141Att=await loadSql('0141_studio_comment_attachments.sql');
const m0142=await loadSql('0142_repair_asset_revision_upserts.sql');
const mAccess=await loadSql('9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql');

async function gzipJsonBytes(value){
  const stream=new Blob([new TextEncoder().encode(JSON.stringify(value))]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function makeCourseDoc(id='c1',{items=null,publicationState='published'}={}){
  return {
    id,
    title:'ASL Studio Sync',
    publication_state:publicationState,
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
        items:items||[
          {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null},
          {id:'l-priv',type:'lesson',title:'Private Lesson',publication_state:'published',starts_at:1000,ends_at:null,comments_private:true},
          {id:'a1',type:'assignment',title:'Assignment 1',publication_state:'published',starts_at:1000,ends_at:null,closes_at:null,submission_student_ids:[]}
        ]
      }
    ]
  };
}

function setupSqliteEnv(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys = ON;');
  for(const sql of [m0127,m0128,m0129,m0130,m0137,m0131,m0133]){
    db.exec(sql);
  }
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL
    );
    CREATE TABLE assets (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'reference',
      filename TEXT NOT NULL DEFAULT 'video.mp4',
      mime TEXT NOT NULL DEFAULT 'video/mp4',
      size INTEGER NOT NULL DEFAULT 100,
      metadata_json TEXT NOT NULL DEFAULT '{"duration":10,"width":640,"height":480}',
      archive_expires_at INTEGER,
      archive_deleted_at INTEGER
    );
    CREATE INDEX assets_owner ON assets(owner_id);
    CREATE TABLE rich_text_attachments (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      ready INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE media_workflows (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      asset_id TEXT,
      status TEXT NOT NULL
    );
    CREATE TABLE workspace_states (
      user_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 0,
      library_json TEXT NOT NULL DEFAULT '[]',
      session_json TEXT NOT NULL DEFAULT '{}',
      write_token TEXT NOT NULL DEFAULT ''
    );
  `);
  for(const sql of [m0134,m0135,m0136,m0138,m0139,m0140,m0141Sel,m0141Att,m0142,mAccess]){
    db.exec(sql);
  }
  db.exec('ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;');
  db.exec('ALTER TABLE class_blobs ADD COLUMN ends_at INTEGER;');
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(teacher.id,teacher.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentA.id,studentA.display_name);
  db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run(studentB.id,studentB.display_name);

  const queries=[];
  const makeStmt=(sql,params=[])=>({
    bind:(...next)=>makeStmt(sql,next),
    all:async()=>{
      queries.push(sql);
      const results=db.prepare(sql).all(...params);
      return {results,meta:{rows_read:Math.max(1,results.length),rows_written:0,duration:0.2}};
    },
    first:async()=>{
      queries.push(sql);
      return db.prepare(sql).get(...params)??null;
    },
    run:async()=>{
      queries.push(sql);
      const res=db.prepare(sql).run(...params);
      return {meta:{changes:res.changes,rows_read:1,rows_written:Number(res.changes||0),duration:0.2}};
    },
    _sql:sql,
    _params:params
  });
  const rawDb={
    prepare:sql=>makeStmt(sql),
    batch:async statements=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const out=[];
        for(const s of statements){
          queries.push(s._sql);
          const stmt=db.prepare(s._sql);
          if(/^\s*(?:SELECT|WITH)\b/i.test(s._sql)){
            const results=stmt.all(...s._params);
            out.push({results,meta:{rows_read:Math.max(1,results.length),rows_written:0,duration:0.2}});
          }else{
            const res=stmt.run(...s._params);
            out.push({meta:{changes:res.changes,rows_read:1,rows_written:Number(res.changes||0),duration:0.2}});
          }
        }
        db.exec('COMMIT');
        return out;
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    withSession(){return rawDb;}
  };
  const makeEnv=(vars={})=>({
    APP_ORIGIN:origin,
    CLASSES_DATA_ENABLED:'1',
    DB:rawDb,
    ...vars
  });
  const call=(path,{method='GET',body=null,user=studentA,headers={},vars={}}={})=>{
    const full=new URL(prefix+path,origin);
    const reqHeaders={...(body?{'Content-Type':'application/json','Origin':origin}:{}),...headers};
    return handleClasses(
      new Request(full,{method,headers:reqHeaders,body:body?JSON.stringify(body):undefined}),
      makeEnv(vars),
      user,
      full.pathname
    );
  };
  return {db,rawDb,queries,call,makeEnv};
}

test('authorizeLessonReader isolate cache avoids repeat BLOB reads across per-request instrumentD1 wrappers and enforces live access + item commentsPrivate',async t=>{
  const {db,rawDb,queries,call}=setupSqliteEnv(t);
  const bytesV1=await gzipJsonBytes(makeCourseDoc('c1'));
  db.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES('c1',?,1,1,1,'s1',?,?,0,1000)
  `).run(teacher.id,bytesV1,bytesV1);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','a@example.edu','student-a',1000)").run();
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m2','c1','b@example.edu','student-b',1000)").run();

  // Request 1 uses a fresh instrumentD1 + withSession wrapper: cold load reads student_data once.
  queries.length=0;
  const req1Db=instrumentD1(rawDb,createD1MetricsCollector({route:'/test'}));
  const rev1=await loadLessonCommentRevisions(req1Db,studentA.id,'l1','c1');
  assert.equal(rev1.lesson_id,'l1');
  const coldClassQueries=queries.filter(q=>/FROM class_blobs\b/i.test(q));
  assert.equal(coldClassQueries.length,1);
  assert.match(coldClassQueries[0],/student_data\s+END\s+AS\s+student_data/i);

  // Request 2 uses a brand-new instrumentD1 wrapper on the same rawDb: zero BLOB projection in SELECT.
  queries.length=0;
  const req2Db=instrumentD1(rawDb,createD1MetricsCollector({route:'/test'}));
  const rev2=await loadLessonCommentRevisions(req2Db,studentB.id,'l1','c1');
  assert.equal(rev2.lesson_id,'l1');
  const warmClassQueries=queries.filter(q=>/FROM class_blobs\b/i.test(q));
  assert.equal(warmClassQueries.length,1);
  assert.doesNotMatch(warmClassQueries[0].split(/\bFROM\b/i)[0],/student_data/);

  const makeComment=(id,itemId,authorId,authorRole,purpose,text)=>({
    id,
    owner:{scope:'class',classId:'c1',itemId},
    authorId,
    authorRole,
    purpose,
    content:{richText:[{type:'p',children:[{type:'text',text}]}],videos:[]},
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:100,
    updatedAt:100
  });

  // Item comments_private from class_blobs is enforced even with no lesson_teacher_comment_blobs row.
  assert.equal((await call('/lessons/l-priv/student-comments',{method:'POST',user:studentA,body:{class_id:'c1',expected_student_revision:0,client_request_id:'pa',comments:[makeComment('ca','l-priv',studentA.id,'student','discussion','Alice private')]}})).status,200);
  assert.equal((await call('/lessons/l-priv/student-comments',{method:'POST',user:studentB,body:{class_id:'c1',expected_student_revision:0,client_request_id:'pb',comments:[makeComment('cb','l-priv',studentB.id,'student','discussion','Bob private')]}})).status,200);
  const privRev=await loadLessonCommentRevisions(instrumentD1(rawDb,createD1MetricsCollector({route:'/test'})),studentA.id,'l-priv','c1');
  assert.equal(privRev.comments_private,true);
  assert.deepEqual(privRev.student_revisions.map(r=>r.student_id),[studentA.id]);
  const privComments=await loadLessonComments(instrumentD1(rawDb,createD1MetricsCollector({route:'/test'})),studentA.id,'l-priv','c1');
  assert.equal(privComments.comments_private,true);
  assert.deepEqual(privComments.student_threads.map(th=>th.student_id),[studentA.id]);

  // Bumping student_revision invalidates cached visibility and reads new student_data with lesson l2.
  const bytesV2=await gzipJsonBytes(makeCourseDoc('c1',{items:[
    {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null},
    {id:'l2',type:'lesson',title:'Lesson 2',publication_state:'published',starts_at:1000,ends_at:null}
  ]}));
  db.prepare("UPDATE class_blobs SET teacher_data=?,student_data=?,teacher_revision=2,student_revision=2,last_save_id='s2' WHERE class_id='c1'").run(bytesV2,bytesV2);
  queries.length=0;
  const revNew=await loadLessonCommentRevisions(instrumentD1(rawDb,createD1MetricsCollector({route:'/test'})),studentA.id,'l2','c1');
  assert.equal(revNew.lesson_id,'l2');
  assert.ok(queries.some(q=>/SELECT student_data FROM class_blobs/i.test(q)));

  // Live unenrollment / deletion / unpublish must still deny immediately despite warm cache.
  db.prepare("DELETE FROM class_blob_memberships WHERE user_id=?").run(studentA.id);
  await assert.rejects(authorizeLessonReader(rawDb,studentA.id,'c1','l2'),{status:403});

  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1b','c1','a@example.edu','student-a',2000)").run();
  await authorizeLessonReader(rawDb,studentA.id,'c1','l2');
  db.prepare("UPDATE class_blobs SET teacher_revision=3,last_save_id='s3',marked_for_deletion=1 WHERE class_id='c1'").run();
  await assert.rejects(authorizeLessonReader(rawDb,studentA.id,'c1','l2'),{status:403});
});

test('GET /api/classes-data/studio/sync handles student & teacher ETag/304, X-Poll-Interval, comment invalidation, and inaccessible items',async t=>{
  const {db,rawDb,call}=setupSqliteEnv(t);
  const bytes=await gzipJsonBytes(makeCourseDoc('c1'));
  db.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES('c1',?,1,1,1,'s1',?,?,0,1000)
  `).run(teacher.id,bytes,bytes);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','a@example.edu','student-a',1000)").run();

  assert.equal((await call('/studio/sync')).status,400);
  assert.equal((await call('/studio/sync?role=student&class_id=c1')).status,400);

  // Student composite sync initial 200
  const collector=createD1MetricsCollector({route:'/api/classes-data/studio/sync'});
  const instrumentedEnv={APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',DB:instrumentD1(rawDb,collector)};
  const firstRes=await handleClasses(
    new Request(new URL(prefix+'/studio/sync?role=student&class_id=c1&item_id=l1',origin)),
    instrumentedEnv,
    studentA,
    prefix+'/studio/sync'
  );
  assert.equal(firstRes.status,200);
  assert.equal(firstRes.headers.get('X-Poll-Interval'),'30');
  const etag1=firstRes.headers.get('ETag');
  assert.match(etag1||'',/^"[0-9a-f]{64}"$/);
  const body1=await firstRes.json();
  assert.equal(body1.role,'student');
  assert.equal(body1.poll_interval,30);
  assert.equal(body1.classes.length,1);
  assert.equal(body1.responses_sync_revision,0);
  assert.equal(body1.comments.accessible,true);
  assert.equal(body1.comments.teacher_revision,0);

  // Matching If-None-Match returns 304 with null body (safe for D1 metrics header attachment)
  const notModRaw=await call('/studio/sync?role=student&class_id=c1&item_id=l1',{headers:{'If-None-Match':etag1}});
  const notMod=collector.attachHeaders(notModRaw);
  assert.equal(notMod.status,304);
  assert.equal(notMod.body,null);
  assert.equal(notMod.headers.get('ETag'),etag1);
  assert.equal(notMod.headers.get('X-Poll-Interval'),'30');

  // Student posts a comment -> ETag changes to 200
  assert.equal((await call('/lessons/l1/student-comments',{
    method:'POST',user:studentA,
    body:{class_id:'c1',expected_student_revision:0,client_request_id:'sc-etag',comments:[{id:'c1',owner:{scope:'class',classId:'c1',itemId:'l1'},authorId:studentA.id,authorRole:'student',purpose:'discussion',content:{richText:[{type:'p',children:[{type:'text',text:'Hello class'}]}],videos:[]},status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt:100,updatedAt:100}]}
  })).status,200);
  const afterStudentRes=await call('/studio/sync?role=student&class_id=c1&item_id=l1',{headers:{'If-None-Match':etag1}});
  assert.equal(afterStudentRes.status,200);
  const etag2=afterStudentRes.headers.get('ETag');
  assert.notEqual(etag2,etag1);
  const body2=await afterStudentRes.json();
  assert.equal(body2.comments.student_revisions[0].student_revision,1);

  // Env STUDIO_POLL_SECONDS configurations (0 disables, clamps 10..3600)
  for(const [input,expected] of [['0','0'],['60','60'],['5','10'],['9999','3600'],['invalid','30']]){
    const res=await call('/studio/sync?role=student',{headers:{'If-None-Match':etag2},vars:{STUDIO_POLL_SECONDS:input}});
    assert.equal(res.headers.get('X-Poll-Interval'),expected);
  }

  // Teacher composite sync + ETag/304
  const t1=await call('/studio/sync?role=teacher&active=1&class_id=c1&item_id=l1',{user:teacher});
  assert.equal(t1.status,200);
  const tEtag=t1.headers.get('ETag');
  const tBody=await t1.json();
  assert.equal(tBody.role,'teacher');
  assert.equal(tBody.classes.length,1);
  assert.equal(tBody.comments.accessible,true);
  assert.equal(tBody.comments.student_revisions[0].student_revision,1);
  const t304=await call('/studio/sync?role=teacher&active=1&class_id=c1&item_id=l1',{user:teacher,headers:{'If-None-Match':tEtag}});
  assert.equal(t304.status,304);

  // Inaccessible active item returns {accessible:false,status:403} instead of erroring
  const missingItemRes=await call('/studio/sync?role=student&class_id=c1&item_id=missing',{user:studentA});
  assert.equal(missingItemRes.status,200);
  assert.deepEqual((await missingItemRes.json()).comments,{accessible:false,status:403});
});

test('commentController.sync(manifest), studentResponseStore events, and store matchesSyncRevisions work end-to-end',async()=>{
  const requests=[];
  const path='/api/classes-data/lessons/l1/comments?class_id=c1';
  const serverState={
    lesson_id:'l1',class_id:'c1',comments_private:false,locked:false,
    teacher_revision:1,teacher_comments:[{id:'tc1',owner:{scope:'class',classId:'c1',itemId:'l1'},authorId:'teacher-sync',authorRole:'teacher',purpose:'instruction',content:{richText:[{type:'p',children:[{type:'text',text:'Initial'}]}],videos:[]},status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt:100,updatedAt:100}],
    student_threads:[{student_id:'student-a',student_name:'Alice',student_revision:1,teacher_revision:0,comments:[{id:'sc1',owner:{scope:'class',classId:'c1',itemId:'l1'},authorId:'student-a',authorRole:'student',purpose:'discussion',content:{richText:[{type:'p',children:[{type:'text',text:'Hi'}]}],videos:[]},status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt:100,updatedAt:100}],teacher_replies:[]}]
  };
  const controller=createCommentController({
    accountId:'student-a',
    isTeacher:false,
    storage:createMemoryClassStorage(),
    channelFactory:null,
    online:()=>true,
    request:async p=>{
      requests.push(p);
      if(p.includes('/revisions?'))throw new Error('Unexpected /revisions call when manifest is provided');
      const u=new URL(p,'http://local');
      const ids=u.searchParams.get('student_ids');
      if(ids===null)return structuredClone(serverState);
      return structuredClone({
        ...serverState,
        student_threads:serverState.student_threads.filter(t=>ids.split(',').filter(Boolean).includes(t.student_id))
      });
    }
  });

  // Cold load uses single GET
  const cold=await controller.sync(path);
  assert.equal(cold.changed,true);
  assert.equal(requests.length,1);

  // Warm sync with matching manifest skips /revisions and makes 0 HTTP requests
  requests.length=0;
  const manifest={
    lesson_id:'l1',class_id:'c1',comments_private:false,locked:false,teacher_revision:1,
    student_revisions:[{student_id:'student-a',student_revision:1,teacher_revision:0}]
  };
  const unchanged=await controller.sync(path,{manifest});
  assert.equal(unchanged.changed,false);
  assert.equal(requests.length,0);

  // Manifest with teacher edit fetches only teacher=1 without /revisions
  serverState.teacher_revision=2;
  serverState.teacher_comments=[{id:'tc1',body:'Updated without F5'}];
  const updated=await controller.sync(path,{manifest:{...manifest,teacher_revision:2}});
  assert.equal(updated.changed,true);
  assert.equal(updated.state.teacher_comments[0].body,'Updated without F5');
  assert.equal(requests.length,1);
  assert.match(requests[0],/teacher=1&student_ids=$/);

  // Lock-only manifest change updates locked state cleanly without extra fetches
  requests.length=0;
  const locked=await controller.sync(path,{manifest:{...manifest,teacher_revision:2,locked:true}});
  assert.equal(locked.changed,true);
  assert.equal(locked.state.locked,true);
  assert.equal(requests.length,0);
  controller.close();

  // studentResponseStore subscribe + BroadcastChannel + getKnownSyncRevision
  const events=[];
  const channels=new Map();
  const makeChannel=name=>{
    if(!channels.has(name))channels.set(name,new Set());
    const peer={onmessage:null,postMessage(data){for(const p of channels.get(name)){if(p!==peer)p.onmessage?.({data});}},close(){channels.get(name)?.delete(peer);}};
    channels.get(name).add(peer);
    return peer;
  };
  let remoteServer={assignment_id:'a1',class_id:'c1',assignment_version:'v1',started_at:100,submitted_at:null,student_revision:1,teacher_revision:0,published_feedback_revision:0,published_at:null,locked:false,submitted_data:{written:{text:'Draft'}},published_feedback_data:null};
  let syncRev=1;
  const storeA=createStudentResponseStore({
    accountId:'student-a',
    storage:createMemoryClassStorage(),
    channelFactory:makeChannel,
    transport:{
      async readRevisions(_c,{knownRevision}){
        const list=[{assignment_id:'a1',class_id:'c1',assignment_version:'v1',started_at:100,submitted_at:null,student_revision:remoteServer.student_revision,teacher_revision:remoteServer.teacher_revision,published_feedback_revision:remoteServer.published_feedback_revision,published_at:null,locked:remoteServer.locked,updated_at:100}];
        list.sync_revision=syncRev;
        return list;
      },
      async readResponse(){return structuredClone(remoteServer);},
      async markStarted(){return remoteServer;},
      async saveResponse(){return {...remoteServer,student_revision:2};}
    }
  });
  const peerEvents=[];
  const peerChannel=makeChannel(classSyncChannelName({environment:'student-responses',origin:'http://localhost',accountId:'student-a',fixture:'response-blobs',schema:3}));
  peerChannel.onmessage=e=>peerEvents.push(e.data);
  storeA.subscribe(e=>events.push(e));
  assert.equal(await storeA.getKnownSyncRevision(),null);
  const firstSync=await storeA.sync();
  assert.equal(firstSync.changed,true);
  assert.equal(await storeA.getKnownSyncRevision(),1);
  assert.equal(events.some(e=>e.reason==='sync'&&e.assignmentIds.includes('a1')),true);
  assert.equal(peerEvents.some(e=>e.type==='student-responses-changed'),true);
  storeA.close();
  peerChannel.close();

  // matchesSyncRevisions on student and teacher stores
  const studentMem=createMemoryClassStorage();
  const sStore=createStudentStudioStore({
    accountId:'student-a',
    storage:studentMem,
    channelFactory:null,
    transport:{
      async readRevisions(){const l=[{class_id:'c1',active:1,revision:3,assets_revision:2,updated_at:50}];l.own_assets_revision=4;return l;},
      async readClass(id){return {class_id:id,active:1,revision:3,course:{id,publication_state:'published',units:[]}};},
      async readAssets(){return {assets:[],revisionKey:JSON.stringify(['class-assets-v1',4,[['c1',2]]])};}
    }
  });
  await sStore.sync();
  assert.equal(await sStore.matchesSyncRevisions([{class_id:'c1',active:1,revision:3,assets_revision:2}],4),true);
  assert.equal(await sStore.matchesSyncRevisions([{class_id:'c1',active:1,revision:4,assets_revision:2}],4),false);
  sStore.close();

  const teacherMem=createMemoryClassStorage();
  const tStore=createTeacherStudioStore({
    accountId:'teacher-sync',
    storage:teacherMem,
    online:()=>true,
    transport:{
      async readRevisions(){const l=[{class_id:'c1',active:1,revision:2,student_revision:1,updated_at:50,member_count:3,activity:{l1:{review_counts:{remaining:1,reviewed:0,unknown:0}}}}];l.assets_revision=5;l.inactive_classes_revision=0;return l;},
      async readClass(id){return {class_id:id,active:1,revision:2,student_revision:1,course:{id,units:[]}};},
      async readAssets(){return {assets:[],assets_revision:5,unchanged:false};}
    }
  });
  await tStore.sync({activeOnly:true});
  assert.equal(await tStore.matchesSyncRevisions({
    classes:[{class_id:'c1',active:1,revision:2,student_revision:1,updated_at:50,member_count:3,activity:{l1:{review_counts:{remaining:1,reviewed:0,unknown:0}}}}],
    assets_revision:5,
    inactive_classes_revision:0,
    activeOnly:true
  }),true);
  assert.equal(await tStore.matchesSyncRevisions({
    classes:[{class_id:'c1',active:1,revision:2,student_revision:1,updated_at:50,member_count:3,activity:{l1:{review_counts:{remaining:0,reviewed:1,unknown:0}}}}],
    assets_revision:5,
    inactive_classes_revision:0,
    activeOnly:true
  }),false);
  tStore.close();
});
