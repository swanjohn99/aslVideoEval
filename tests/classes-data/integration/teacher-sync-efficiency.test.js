import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {loadWorkspaceMetadata} from '../../../cloudflare/review-lifecycle.js';
import {createD1MetricsCollector,instrumentD1} from '../../../cloudflare/d1-metrics.js';
import {encodeClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {createTeacherStudioStore} from '../../../web/classes-data/teacher-studio-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';
import {createStudentStudioStore} from '../../../web/classes-data/student-studio-store.js';
import {readTeacherRevisionScope} from '../../../web/classes-data/teacher-revision-sync.js';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../../web/classes-data/workspace-store.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const teacher={id:'teacher-eff',email:'prof@example.edu',display_name:'Prof Sync',studio_view:'teaching',onboarding_pending:0};

const m0127=await readFile(new URL('../../../migrations-personal/0127_class_blobs.sql',import.meta.url),'utf8');
const m0128=await readFile(new URL('../../../migrations-personal/0128_class_blob_invitations.sql',import.meta.url),'utf8');
const m0129=await readFile(new URL('../../../migrations-personal/0129_class_blob_assets.sql',import.meta.url),'utf8');
const m0130=await readFile(new URL('../../../migrations-personal/0130_response_and_comment_blobs.sql',import.meta.url),'utf8');
const m0137=await readFile(new URL('../../../migrations-personal/0137_student_thread_reviews.sql',import.meta.url),'utf8');
const m0131=await readFile(new URL('../../../migrations-personal/0131_assignment_activity_index.sql',import.meta.url),'utf8');
const m0133=await readFile(new URL('../../../migrations-personal/0133_class_assignment_activity.sql',import.meta.url),'utf8');
const m0134=await readFile(new URL('../../../migrations-personal/0134_media_workflows_asset_index.sql',import.meta.url),'utf8');
const m0138=await readFile(new URL('../../../migrations-personal/0138_atomic_class_asset_sets.sql',import.meta.url),'utf8');
const m0139=await readFile(new URL('../../../migrations-personal/0139_student_class_asset_revisions.sql',import.meta.url),'utf8');
const m0135=await readFile(new URL('../../../migrations-personal/0135_teacher_sync_efficiency.sql',import.meta.url),'utf8');

const m0136=await readFile(new URL('../../../migrations-personal/0136_d1_read_efficiency_followup.sql',import.meta.url),'utf8');

const m0140=await readFile(new URL('../../../migrations-personal/0140_student_visible_feedback_revision.sql',import.meta.url),'utf8');
const m0141=await readFile(new URL('../../../migrations-personal/0141_selective_inactive_sync_triggers.sql',import.meta.url),'utf8');
const m0142=await readFile(new URL('../../../migrations-personal/0142_repair_asset_revision_upserts.sql',import.meta.url),'utf8');
const mAccess=await readFile(new URL('../../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql',import.meta.url),'utf8');

function setupSqliteEnv(t){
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
  db.exec(m0134);
  db.exec(m0135);
  db.exec(m0136);
  db.exec(m0138);
  db.exec(m0139);
  db.exec(m0140);
  db.exec(m0141);
  db.exec(m0142);
  db.exec(mAccess);
  db.exec('ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;');
  db.exec('ALTER TABLE class_blobs ADD COLUMN ends_at INTEGER;');
  const queries=[];
  const makeStmt=(sql,params=[])=>({
    bind:(...next)=>makeStmt(sql,next),
    all:async()=>{
      queries.push(sql);
      const results=db.prepare(sql).all(...params);
      return {results,meta:{rows_read:Math.max(1,results.length),rows_written:0,duration:0.4}};
    },
    first:async()=>{
      queries.push(sql);
      return db.prepare(sql).get(...params)??null;
    },
    run:async()=>{
      queries.push(sql);
      const res=db.prepare(sql).run(...params);
      return {meta:{changes:res.changes,rows_read:1,rows_written:Number(res.changes||0),duration:0.3}};
    },
    _sql:sql,_params:params
  });
  const d1={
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
    }
  };
  return {db,queries,env:{APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',DB:d1}};
}

const call=(path,options,envObj)=>handleClasses(
  new Request(new URL(prefix+path,origin),options),
  envObj,
  teacher,
  new URL(prefix+path,origin).pathname
);

async function makeCourse(id,title,{active=true}={}){
  return {
    id,
    title,
    publication_state:'published',
    starts_at:Date.now()-86400_000,
    ends_at:active?Date.now()+86400_000:Date.now()-1000,
    revision:0,
    timezone:'America/Los_Angeles',
    deadline_time:'17:00',
    tags:[],
    favorite:false,
    units:[]
  };
}

async function saveClassViaRoute(envObj,course,{baseRevision=0,saveId='s1'}={}){
  const encoded=await encodeClass(course,Date.now());
  const parts=[encoded.teacher_bytes];
  if(encoded.student_bytes)parts.push(encoded.student_bytes);
  const res=await call('/teacher/classes/'+encodeURIComponent(course.id),{
    method:'POST',
    headers:{
      'Origin':origin,
      'Content-Type':'application/octet-stream',
      'X-Base-Revision':String(baseRevision),
      'X-Save-Id':saveId,
      'X-Class-Active':String(encoded.active),
      'X-Teacher-Byte-Length':String(encoded.teacher_bytes.byteLength),
      'X-Student-Byte-Length':String(encoded.student_bytes?encoded.student_bytes.byteLength:0)
    },
    body:new Blob(parts)
  },envObj);
  assert.equal(res.status,200);
  return res.json();
}

test('P0/P1/P2 server: incremental activity counts, incremental member_count, asset revision skipping, active/inactive separation, and zero-write workspace metadata GET',async t=>{
  const {db,queries,env}=setupSqliteEnv(t);

  // Create one active class and one inactive (ended) class.
  const activeCourse=await makeCourse('cls-active','ASL 101',{active:true});
  const inactiveCourse=await makeCourse('cls-inactive','ASL 100 Archive',{active:false});
  await saveClassViaRoute(env,activeCourse,{saveId:'save-a1'});
  await saveClassViaRoute(env,inactiveCourse,{saveId:'save-i1'});

  // Enroll 2 students in active class and 1 in inactive class -> triggers maintain class_blobs.member_count.
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)")
    .run('m1','cls-active','s1@example.edu','s1',100);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)")
    .run('m2','cls-active','s2@example.edu','s2',101);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)")
    .run('m3','cls-inactive','s1@example.edu','s1',102);

  // Student responses -> triggers maintain assignment_activity_counts incrementally.
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a-cls-active','s1','cls-active','v1',100,NULL,100)
  `).run();
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a-cls-active','s2','cls-active','v1',101,105,105)
  `).run();
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a-cls-inactive','s1','cls-inactive','v1',50,60,60)
  `).run();

  // P1: Revisions query reads member_count from class_blobs without touching class_blob_memberships.
  queries.length=0;
  const revAll=await (await call('/teacher/classes/revisions',{},env)).json();
  assert.equal(revAll.classes.length,2);
  assert.equal(revAll.classes.find(c=>c.class_id==='cls-active').member_count,2);
  assert.equal(revAll.classes.find(c=>c.class_id==='cls-inactive').member_count,1);
  assert.ok(revAll.inactive_classes_revision>=1);
  assert.ok(!queries.some(q=>q.includes('class_blob_memberships')),'revisions should not scan class_blob_memberships');

  // Remove 1 student -> member_count decrements automatically.
  db.prepare("DELETE FROM class_blob_memberships WHERE id='m2'").run();
  const revAfterRemove=await (await call('/teacher/classes/revisions?active=1',{},env)).json();
  assert.deepEqual(revAfterRemove.classes.map(c=>c.class_id),['cls-active']);
  assert.equal(revAfterRemove.classes[0].member_count,1);

  // P2: Active-only vs inactive-only separation on /teacher/classes/revisions.
  const revInactive=await (await call('/teacher/classes/revisions?active=0',{},env)).json();
  assert.deepEqual(revInactive.classes.map(c=>c.class_id),['cls-inactive']);

  // P0: Activity reads assignment_activity_counts (NOT assignment_response_blobs) and supports ?active=1.
  queries.length=0;
  const actAll=await (await call('/teacher/activity',{},env)).json();
  assert.deepEqual(actAll.classes,{
    'cls-active':{'a-cls-active':{students_started:2,students_submitted:1}},
    'cls-inactive':{'a-cls-inactive':{students_started:1,students_submitted:1}}
  });
  assert.ok(queries.some(q=>q.includes('class_assignment_activity')));
  assert.ok(!queries.some(q=>q.includes('assignment_response_blobs')),'activity should not scan assignment_response_blobs');

  // Update submitted_at on s1 -> incremental trigger increments students_submitted.
  db.prepare("UPDATE assignment_response_blobs SET submitted_at=200 WHERE assignment_id='a-cls-active' AND student_id='s1'").run();
  const actActive=await (await call('/teacher/activity?active=1',{},env)).json();
  assert.deepEqual(actActive.classes,{
    'cls-active':{'a-cls-active':{students_started:2,students_submitted:2}}
  });

  // P0: Asset metadata revision checking skips querying assets when known_revision matches.
  db.prepare("INSERT INTO assets(id,owner_id,kind,filename,mime,size) VALUES('asset-1',?,'reference','lesson.mp4','video/mp4',500)").run(teacher.id);
  const firstAssets=await (await call('/teacher/assets',{},env)).json();
  assert.equal(firstAssets.unchanged,false);
  assert.equal(firstAssets.assets_revision,1);
  assert.equal(firstAssets.assets.length,1);

  queries.length=0;
  const unchangedAssets=await (await call('/teacher/assets?known_revision=1',{},env)).json();
  assert.deepEqual(unchangedAssets,{assets_revision:1,unchanged:true});
  assert.ok(!queries.some(q=>q.includes('FROM assets')),'unchanged known_revision must skip assets table query');

  // Adding a second asset bumps assets_revision to 2 -> known_revision=1 now downloads updated assets.
  db.prepare("INSERT INTO assets(id,owner_id,kind,filename,mime,size) VALUES('asset-2',?,'reference','lesson2.mp4','video/mp4',600)").run(teacher.id);
  const updatedAssets=await (await call('/teacher/assets?known_revision=1',{},env)).json();
  assert.equal(updatedAssets.unchanged,false);
  assert.equal(updatedAssets.assets_revision,2);
  assert.equal(updatedAssets.assets.length,2);

  // GET workspace-metadata does not write to workspace_states and skips assets when includeAssets=false.
  queries.length=0;
  const meta=await loadWorkspaceMetadata(env,teacher,{includeAssets:false});
  assert.equal(meta.revision,0);
  assert.deepEqual(meta.assets,[]);
  assert.ok(!queries.some(q=>/INSERT\s+OR\s+IGNORE/i.test(q)),'GET workspace-metadata must not write');
  assert.ok(!queries.some(q=>q.includes('FROM assets')),'includeAssets=false must skip assets query');
});

test('P0/P1/P2 client: Teacher Studio skips asset fetch when assets_revision matches, preserves inactive classes on activeOnly sync, and shares sync results with Classes',async()=>{
  const storage=createMemoryClassStorage();
  const ns=teacherClassNamespace({accountId:'t-share',origin:'https://example.test'});
  const cActive=await makeCourse('c-act','Active Class',{active:true});
  const cInactive=await makeCourse('c-inact','Archived Class',{active:false});

  let assetCalls=0;
  let revisionCalls=[];
  let assetsRev=1;
  let inactiveRev=1;

  const transport={
    async readRevisions({active}={}){
      revisionCalls.push(active??'all');
      const all=[
        {class_id:'c-act',active:1,revision:1,student_revision:1,updated_at:100,member_count:3},
        {class_id:'c-inact',active:0,revision:1,student_revision:1,updated_at:90,member_count:5}
      ];
      const list=active===1?all.filter(c=>c.active===1):active===0?all.filter(c=>c.active===0):all;
      list.assets_revision=assetsRev;
      list.inactive_classes_revision=inactiveRev;
      return list;
    },
    async readClass(id){
      const course=id==='c-act'?cActive:cInactive;
      return {class_id:id,active:id==='c-act'?1:0,revision:1,student_revision:1,course};
    },
    async readAssets(){
      assetCalls+=1;
      return {assets_revision:assetsRev,unchanged:false,assets:[{id:'v1',filename:'v1.mp4'}]};
    },
    async readActivity({activeOnly=false}={}){
      if(activeOnly)return {'c-act':{'a-c-act':{students_started:2,students_submitted:1}}};
      return {
        'c-act':{'a-c-act':{students_started:2,students_submitted:1}},
        'c-inact':{'a-c-inact':{students_started:4,students_submitted:4}}
      };
    }
  };

  const studio=createTeacherStudioStore({accountId:'t-share',origin:'https://example.test',namespace:ns,storage,transport});
  // Cold sync fetches revisions + assets once.
  const first=await studio.sync();
  assert.equal(assetCalls,1);
  assert.equal(first.courses.length,2);
  assert.equal(first.memberCounts.get('c-act'),3);
  assert.equal(first.activityByClass['c-inact']['a-c-inact'].students_submitted,4);

  // Warm activeOnly sync when assets_revision and inactive_classes_revision are unchanged:
  // - 0 calls to readAssets
  // - only active=1 requested (no active=0 fetch)
  // - archived class & its cached activity are preserved!
  revisionCalls=[];
  const second=await studio.sync({activeOnly:true});
  assert.equal(assetCalls,1,'unchanged assets_revision must skip readAssets');
  assert.deepEqual(revisionCalls,[1],'unchanged inactive_classes_revision must only fetch active=1');
  assert.equal(second.courses.length,2,'cached inactive class must be preserved');
  assert.equal(second.activityByClass['c-inact']['a-c-inact'].students_submitted,4);

  // Bump both assets_revision and inactive_classes_revision -> activeOnly sync fetches active=0 and readAssets!
  assetsRev=2;
  inactiveRev=2;
  revisionCalls=[];
  await studio.sync({activeOnly:true});
  assert.equal(assetCalls,2,'changed assets_revision must re-fetch assets');
  assert.deepEqual(revisionCalls,[1,0],'changed inactive_classes_revision must also fetch active=0');

  // Shared IndexedDB: Classes hydrates member_count and assignmentActivity persisted by Teacher Studio!
  const sharedStore=createClassStore(ns,{storage});
  const adapter=createClassesAdapter({
    namespace:ns,
    store:sharedStore,
    transport,
    gate:{acquire:async()=>true,release(){},snapshot:()=>({active:true})}
  });
  revisionCalls=[];
  const loaded=await adapter.load();
  assert.deepEqual(revisionCalls,[1],'Classes must reuse the cached archive revision from Studio');
  assert.equal(loaded.classStates['c-inact'].memberCount,5);
  assert.equal(loaded.classStates['c-act'].memberCount,3);
  assert.equal(loaded.assignmentActivity['c-act']['a-c-act'].students_started,2);

  adapter.close();
  studio.close();
});

test('P2 instrumentation: instrumentD1 tracks meta.rows_read, attaches headers, and logs high-read queries',async()=>{
  const collector=createD1MetricsCollector({route:'/api/classes-data/teacher/activity',method:'GET',highReadThreshold:50});
  const fakeDb={
    prepare:sql=>({
      bind:()=>({
        all:async()=>({results:[{id:1}],meta:{rows_read:60,rows_written:0,duration:1.25}}),
        run:async()=>({meta:{rows_read:2,rows_written:1,duration:0.5}})
      })
    }),
    batch:async()=>[{meta:{rows_read:5,rows_written:1,duration:0.4}}]
  };
  const db=instrumentD1(fakeDb,collector);
  const firstRow=await db.prepare('SELECT * FROM test WHERE id=? LIMIT 1').bind(1).first();
  assert.deepEqual(firstRow,{id:1});
  await db.batch([db.prepare('UPDATE test SET x=1')]);

  const snap=collector.snapshot();
  assert.equal(snap.queries,2);
  assert.equal(snap.rows_read,65);
  assert.equal(snap.rows_written,1);

  const res=collector.attachHeaders(Response.json({ok:true}));
  assert.equal(res.headers.get('X-D1-Queries'),'2');
  assert.equal(res.headers.get('X-D1-Rows-Read'),'65');
  assert.equal(res.headers.get('X-D1-Rows-Written'),'1');
  assert.equal(res.headers.get('X-D1-Unmeasured-Queries'),'0');
  assert.match(res.headers.get('Server-Timing')||'',/d1;dur=.*r=65/);

  const logs=[];
  assert.equal(collector.logIfExpensive(msg=>logs.push(JSON.parse(msg))),true);
  assert.equal(logs[0].event,'d1.high_rows_read');
  assert.equal(logs[0].rows_read,65);
});

test('P1 cooldown: Studio app applies 30-60s focus/visibility cooldown and activeOnly passive refreshes',async()=>{
  const appJs=await readFile(new URL('../../../web/app.js',import.meta.url),'utf8');
  assert.match(appJs,/const FOCUS_SYNC_COOLDOWN_MS = 45_000;/);
  assert.match(appJs,/refreshCloudWorkspace\(\{reason: 'focus'\}\)/);
  assert.match(appJs,/refreshCloudWorkspace\(\{reason: 'visibility'\}\)/);
  assert.match(appJs,/refreshLmsNavigation\(\{activeOnly:\s*isPassive,localOnly,maxAgeMs:/);
});

test('0136: student response index, revision triggers and unchanged request skip historical enumeration',async t=>{
  const {db,queries,env}=setupSqliteEnv(t);
  const plan=db.prepare('EXPLAIN QUERY PLAN SELECT assignment_id FROM assignment_response_blobs WHERE student_id=? ORDER BY assignment_id').all('s1');
  assert.ok(plan.some(row=>row.detail.includes('idx_assignment_response_blobs_student_assignment')));
  await saveClassViaRoute(env,await makeCourse('c-response','Response class'));
  db.prepare(`INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,updated_at)
    VALUES('a1','s1','c-response','v1',100,100)`).run();
  const student={...teacher,id:'s1',studio_view:'participating'};
  const response=async path=>{
    const url=new URL(prefix+path,origin);
    const res=await handleClasses(new Request(url),env,student,url.pathname);
    assert.equal(res.status,200);
    return res.json();
  };
  const initial=await response('/student/responses/revisions?known_revision=-1');
  assert.equal(initial.responses.length,1);
  assert.equal(initial.sync_revision,1);
  queries.length=0;
  assert.deepEqual(await response('/student/responses/revisions?known_revision=1'),{sync_revision:1,unchanged:true});
  assert.ok(!queries.some(q=>q.includes('FROM assignment_response_blobs')));
  db.prepare("UPDATE assignment_response_blobs SET teacher_revision=1,updated_at=200 WHERE assignment_id='a1' AND student_id='s1'").run();
  queries.length=0;
  assert.deepEqual(await response('/student/responses/revisions?known_revision=1'),{sync_revision:1,unchanged:true});
  assert.ok(!queries.some(q=>q.includes('FROM assignment_response_blobs')));
  db.prepare("UPDATE assignment_response_blobs SET locked=1 WHERE assignment_id='a1' AND student_id='s1'").run();
  const locked=await response('/student/responses/revisions?known_revision=1');
  assert.equal(locked.sync_revision,2);
  assert.equal(locked.responses[0].locked,true);
  db.prepare("UPDATE assignment_response_blobs SET published_feedback_revision=1,published_at=200 WHERE assignment_id='a1' AND student_id='s1'").run();
  const updated=await response('/student/responses/revisions?known_revision=2');
  assert.equal(updated.sync_revision,3);
  assert.equal(updated.responses[0].published_feedback_revision,1);
  assert.equal(updated.responses[0].teacher_revision,1);
  db.prepare("DELETE FROM assignment_response_blobs WHERE assignment_id='a1' AND student_id='s1'").run();
  const removed=await response('/student/responses/revisions?known_revision=3');
  assert.equal(removed.sync_revision,4);
  assert.deepEqual(removed.responses,[]);
});

test('0139: class assets invalidate independently of content and unrelated teacher assets',async t=>{
  const {db,env}=setupSqliteEnv(t);
  const course=await makeCourse('asset-class','Asset class');
  await saveClassViaRoute(env,course);
  await saveClassViaRoute(env,await makeCourse('other-class','Other class'));
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m','asset-class','s@example.edu','s1',100)").run();
  db.prepare("INSERT INTO assets(id,owner_id) VALUES('v1',?),('other',?),('mine','s1')").run(teacher.id,teacher.id);
  const student={...teacher,id:'s1',studio_view:'participating'};
  const read=async(path='/student/classes/revisions?asset_revisions=1')=>{
    const url=new URL(prefix+path,origin);
    const res=await handleClasses(new Request(url),env,student,url.pathname);
    assert.equal(res.status,200);
    return res.json();
  };
  const key=async()=>{const r=await read();return [r.own_assets_revision,r.classes.map(c=>[c.class_id,c.assets_revision])];};
  const first=await key();
  db.prepare("INSERT INTO media_references(source_type,source_id,asset_id) VALUES('class','other-class','other')").run();
  db.prepare("UPDATE assets SET filename='other.mp4' WHERE id='other'").run();
  assert.deepEqual(await key(),first);
  await saveClassViaRoute(env,{...course,title:'Renamed'},{baseRevision:1,saveId:'rename'});
  assert.deepEqual(await key(),first);
  db.prepare("INSERT INTO media_references(source_type,source_id,asset_id) VALUES('class','asset-class','v1')").run();
  const linked=await key();
  assert.notDeepEqual(linked,first);
  const snapshot=await read('/student/assets?asset_revisions=1');
  assert.deepEqual([snapshot.own_assets_revision,snapshot.class_asset_revisions],linked);
  assert.deepEqual(snapshot.assets.map(a=>a.id),['mine','v1']);
  db.prepare("UPDATE assets SET archive_expires_at=123 WHERE id='v1'").run();
  const archived=await key();
  assert.notDeepEqual(archived,linked);
  db.prepare("UPDATE assets SET metadata_json=json_set(metadata_json,'$.irrelevant',1) WHERE id='v1'").run();
  assert.deepEqual(await key(),archived);
  db.prepare("INSERT INTO media_workflows(id,asset_id,status) VALUES('w','v1','uploading')").run();
  const blocked=await key();
  assert.notDeepEqual(blocked,archived);
  assert.deepEqual((await read('/student/assets?asset_revisions=1')).assets.map(a=>a.id),['mine']);
  db.prepare("UPDATE media_workflows SET status='committed' WHERE id='w'").run();
  const committed=await key();
  assert.notDeepEqual(committed,blocked);
  db.prepare("DELETE FROM media_references WHERE source_type='class' AND source_id='asset-class' AND asset_id='v1'").run();
  const unlinked=await key();
  assert.notDeepEqual(unlinked,committed);
  db.prepare("UPDATE assets SET filename='mine-new.mp4' WHERE id='mine'").run();
  const ownChanged=await key();
  assert.notEqual(ownChanged[0],unlinked[0]);
  assert.deepEqual(ownChanged[1],unlinked[1]);
  db.prepare("DELETE FROM class_blob_memberships WHERE id='m'").run();
  const unenrolled=await key();
  assert.deepEqual(unenrolled[1],[]);
  const emptySnapshot=await read('/student/assets?asset_revisions=1');
  assert.deepEqual([emptySnapshot.own_assets_revision,emptySnapshot.class_asset_revisions],unenrolled);
  assert.deepEqual(emptySnapshot.assets.map(a=>a.id),['mine']);
});

test('student response sync acknowledges only successful downloads and preserves queued work on unchanged checks',async()=>{
  const storage=createMemoryClassStorage();
  const meta={assignment_id:'a1',class_id:'c1',student_revision:1,teacher_revision:0,assignment_version:'v1',started_at:100};
  let downloads=0,fail=true,seen=[];
  const store=createStudentResponseStore({accountId:'s1',storage,transport:{
    async readRevisions(_classId,{knownRevision}={}){
      seen.push(knownRevision);
      const list=knownRevision===5?[]:[meta];
      list.sync_revision=5;
      if(knownRevision===5)list.unchanged=true;
      return list;
    },
    async readResponse(){downloads++;return fail?null:meta;}
  }});
  await store.sync();
  assert.equal((await storage.readAll()).meta.response_sync_revision,undefined);
  fail=false;
  await store.sync();
  assert.equal((await storage.readAll()).meta.response_sync_revision,5);
  await store.sync();
  assert.deepEqual(seen,[undefined,undefined,5]);
  assert.equal(downloads,2);
  store.close();
});

test('student asset cache retries after failed download and notices owner revision changes',async()=>{
  const storage=createMemoryClassStorage();
  let key=1,calls=0,fail=false;
  const store=createStudentStudioStore({accountId:'s1',storage,transport:{
    async readRevisions(){const list=[];list.own_assets_revision=key;return list;},
    async readAssets(){calls++;if(fail)throw Error('offline');return {assets:[{id:'owners:'+key}],revisionKey:JSON.stringify(['class-assets-v1',key,[]])};}
  }});
  await store.sync();
  await store.sync();
  assert.equal(calls,1);
  key=2;fail=true;
  assert.deepEqual((await store.sync()).assets,[{id:'owners:1'}]);
  fail=false;
  assert.deepEqual((await store.sync()).assets,[{id:'owners:2'}]);
  assert.equal(calls,3);
  store.close();
});

test('teacher asset cache retains the previous revision after a failed refresh and retries',async()=>{
  const storage=createMemoryClassStorage();
  let rev=1,calls=0,fail=false;
  const store=createTeacherStudioStore({accountId:'t-retry',storage,transport:{
    async readRevisions(){const list=[];list.assets_revision=rev;list.inactive_classes_revision=0;return list;},
    async readAssets(){calls++;if(fail)throw Error('offline');return {assets_revision:rev,assets:[{id:'v'+rev}]};}
  }});
  await store.sync();
  assert.equal((await storage.readAll()).meta.assets_revision,1);
  rev=2;fail=true;
  assert.deepEqual((await store.sync()).assets,[{id:'v1'}]);
  assert.equal((await storage.readAll()).meta.assets_revision,1);
  fail=false;
  assert.deepEqual((await store.sync()).assets,[{id:'v2'}]);
  assert.equal((await storage.readAll()).meta.assets_revision,2);
  assert.equal(calls,3);
  store.close();
});

test('archive helper preserves counters across active/inactive merge and leaves newer archive revision for retry',async()=>{
  const transport={async readRevisions({active}={}){
    const list=[{class_id:active===0?'archive':'active'}];
    list.assets_revision=active===0?9:8;
    list.inactive_classes_revision=active===0?4:3;
    return list;
  }};
  const {revisions,preserveInactive}=await readTeacherRevisionScope(transport,{activeOnly:true,cachedInactiveRevision:2});
  assert.equal(preserveInactive,false);
  assert.deepEqual(revisions.map(x=>x.class_id),['active','archive']);
  assert.equal(revisions.assets_revision,8);
  assert.equal(revisions.inactive_classes_revision,3);
});

test('conditional teacher workspace metadata returns only an unchanged acknowledgement',async t=>{
  const {db,env}=setupSqliteEnv(t);
  db.prepare("INSERT INTO workspace_states(user_id,revision,library_json,session_json) VALUES(?,7,'[]','{}')").run(teacher.id);
  assert.deepEqual(await loadWorkspaceMetadata(env,teacher,{includeAssets:false,knownRevision:7}),{revision:7,unchanged:true});
  const changed=await loadWorkspaceMetadata(env,teacher,{includeAssets:false,knownRevision:6});
  assert.equal(changed.revision,7);
  assert.deepEqual(changed.state.library,[]);
});

test('D1 first instrumentation bounds a plain SELECT and preserves native first for complex limits',async()=>{
  const executed=[];
  const collector=createD1MetricsCollector();
  const raw={prepare(sql){return {
    bind(){return this;},
    async all(){executed.push(['all',sql]);return {results:[{id:1}],meta:{rows_read:1}};},
    async first(){executed.push(['first',sql]);return {id:1};}
  };}};
  const db=instrumentD1(raw,collector);
  await db.prepare('SELECT id FROM test WHERE flag=?').bind(1).first();
  await db.prepare('SELECT id FROM test LIMIT 50').first();
  assert.deepEqual(executed,[['all','SELECT id FROM test WHERE flag=? LIMIT 1'],['first','SELECT id FROM test LIMIT 50']]);
  assert.equal(collector.snapshot().unmeasured_queries,1);
  assert.equal(collector.snapshot().rows_read,1);
});

test('student passive permission refreshes propagate the reason to shared class sync',async()=>{
  const app=await readFile(new URL('../../../web/app.js',import.meta.url),'utf8');
  assert.match(app,/refreshResponsePermissions\(\{reason:'focus'\}\)/);
  assert.match(app,/refreshResponsePermissions\(\{reason:'visibility'\}\)/);
  assert.match(app,/await refreshCloudWorkspace\(\{reason\}\)/);
  assert.match(app,/lastPolicyAssignment===id&&Date\.now\(\)-lastPolicyRefreshAt<FOCUS_SYNC_COOLDOWN_MS/);
});

test('selective sync triggers preserve asset visibility and skip no-op archived activity updates',async t=>{
  const {db}=setupSqliteEnv(t);
  const owner='sync-owner';
  const revision=()=>db.prepare('SELECT assets_revision FROM teacher_sync_revisions WHERE teacher_id=?').get(owner)?.assets_revision||0;
  db.prepare("INSERT INTO assets(id,owner_id) VALUES('sync-asset',?)").run(owner);
  assert.equal(revision(),1);
  db.exec("UPDATE assets SET filename=filename WHERE id='sync-asset'");
  assert.equal(revision(),1);
  db.exec("UPDATE assets SET filename='changed.mp4' WHERE id='sync-asset'");
  assert.equal(revision(),2);
  db.prepare("INSERT INTO media_workflows(id,owner_id,status) VALUES('sync-w',?,'ready')").run(owner);
  db.exec("UPDATE media_workflows SET status='uploading' WHERE id='sync-w'");
  assert.equal(revision(),2);
  db.exec("UPDATE media_workflows SET asset_id='sync-asset' WHERE id='sync-w'");
  assert.equal(revision(),3);
  db.exec("UPDATE media_workflows SET status='ready' WHERE id='sync-w'");
  assert.equal(revision(),3);
  db.exec("UPDATE media_workflows SET status='committed' WHERE id='sync-w'");
  assert.equal(revision(),4);
  db.exec("UPDATE media_workflows SET asset_id=NULL WHERE id='sync-w'");
  assert.equal(revision(),4);
  db.exec("UPDATE assets SET owner_id='new-owner' WHERE id='sync-asset'");
  assert.equal(revision(),5);
  assert.equal(db.prepare("SELECT assets_revision FROM teacher_sync_revisions WHERE teacher_id='new-owner'").get().assets_revision,1);
  db.prepare("INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at) VALUES('sync-archive',?,0,1,1,'first',X'01',X'01',0,100)").run(owner);
  const archived=()=>db.prepare('SELECT inactive_classes_revision FROM teacher_sync_revisions WHERE teacher_id=?').get(owner).inactive_classes_revision;
  db.exec("INSERT INTO class_assignment_activity(class_id,activity_json,updated_at) VALUES('sync-archive','{}',100)");
  const base=archived();
  db.exec("UPDATE class_assignment_activity SET updated_at=200 WHERE class_id='sync-archive'");
  db.exec("UPDATE class_blobs SET member_count=member_count WHERE class_id='sync-archive'");
  assert.equal(archived(),base);
  db.exec("UPDATE class_assignment_activity SET activity_json='{\"a\":[1,1]}' WHERE class_id='sync-archive'");
  assert.equal(archived(),base+1);
  db.exec("UPDATE class_blobs SET member_count=member_count+1 WHERE class_id='sync-archive'");
  assert.equal(archived(),base+2);
});

test('0142 repairs all asset revision upserts without resetting existing counters', t=>{
  const {db}=setupSqliteEnv(t);
  const revisions=owner=>{
    const row=db.prepare('SELECT assets_revision,own_assets_revision,inactive_classes_revision FROM teacher_sync_revisions WHERE teacher_id=?').get(owner);
    return row ? [row.assets_revision,row.own_assets_revision,row.inactive_classes_revision] : null;
  };
  db.exec("INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision,inactive_classes_revision) VALUES('old-owner',7,4,3)");
  // Reapply the repair as an upgrade, preserving existing counter values.
  db.exec(m0142);
  assert.deepEqual(revisions('old-owner'),[7,4,3]);
  db.exec("INSERT INTO assets(id,owner_id) VALUES('v','old-owner')");
  assert.deepEqual(revisions('old-owner'),[8,5,3]);
  db.exec("UPDATE assets SET filename=filename WHERE id='v'");
  assert.deepEqual(revisions('old-owner'),[8,5,3]);
  db.exec("UPDATE assets SET filename='changed.mp4' WHERE id='v'");
  assert.deepEqual(revisions('old-owner'),[9,6,3]);
  db.exec("INSERT INTO media_workflows(id,owner_id,asset_id,status) VALUES('w','old-owner','v','ready')");
  assert.deepEqual(revisions('old-owner'),[10,7,3]);
  db.exec("INSERT INTO media_workflows(id,owner_id,asset_id,status) VALUES('w2','old-owner','v','ready')");
  assert.deepEqual(revisions('old-owner'),[10,7,3]);
  db.exec("DELETE FROM media_workflows WHERE id='w2'");
  assert.deepEqual(revisions('old-owner'),[10,7,3]);
  db.exec("DELETE FROM media_workflows WHERE id='w'");
  assert.deepEqual(revisions('old-owner'),[11,8,3]);
  db.exec("INSERT INTO media_workflows(id,owner_id,asset_id,status) VALUES('w','old-owner','v','committed')");
  db.exec("UPDATE media_workflows SET status='ready' WHERE id='w'");
  assert.deepEqual(revisions('old-owner'),[12,9,3]);
  db.exec("UPDATE media_workflows SET status='committed' WHERE id='w'");
  assert.deepEqual(revisions('old-owner'),[13,10,3]);
  db.exec("UPDATE assets SET owner_id='new-owner' WHERE id='v'");
  assert.deepEqual(revisions('old-owner'),[14,11,3]);
  assert.deepEqual(revisions('new-owner'),[1,1,0]);
  db.exec("DELETE FROM assets WHERE id='v'");
  assert.deepEqual(revisions('new-owner'),[2,2,0]);
});
