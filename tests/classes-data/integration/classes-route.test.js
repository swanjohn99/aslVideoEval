import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync} from 'node:zlib';
import {classesPage,handleClasses} from '../../../cloudflare/classes-data/routes.js';
import worker from '../../../cloudflare/personal-worker.js';
import {classInvitationRoute} from '../../../cloudflare/class-invitations.js';
import {loadStudentClassRevisions,saveTeacherClass} from '../../../cloudflare/class-blobs.js';
import {encodeClass,decodeClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {canonicalClassAssetIds,classAssetSetDigest} from '../../../shared/classes-data/asset-set.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const defaultTeacher={id:'teacher',email:'prof@example.edu',display_name:'Prof Rivera',studio_view:'teaching',onboarding_pending:0};
const env={APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',DB:{}};
const call=(path,options={},context=env,user=defaultTeacher)=>{
  const full=new URL(prefix+path,origin);
  return handleClasses(new Request(full,options),context,user,full.pathname);
};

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
const m0142=await readFile(new URL('../../../migrations-personal/0142_repair_asset_revision_upserts.sql',import.meta.url),'utf8');
const m0135=await readFile(new URL('../../../migrations-personal/0135_teacher_sync_efficiency.sql',import.meta.url),'utf8');
const mAccess=await readFile(new URL('../../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql',import.meta.url),'utf8');

function sqliteEnv(t){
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
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT,
      display_name TEXT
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
  `);
  db.exec(m0134);
  db.exec(m0135);
  db.exec(m0138);
  db.exec(m0139);
  db.exec(m0142);
  db.exec(mAccess);
  db.exec('ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;');
  db.exec('ALTER TABLE class_blobs ADD COLUMN ends_at INTEGER;');
  const queries=[];
  const makeStatement=(sql,params=[])=>({
    bind:(...next)=>makeStatement(sql,next),
    all:async()=>{queries.push(sql);return {results:db.prepare(sql).all(...params)};},
    first:async()=>{queries.push(sql);return db.prepare(sql).get(...params)??null;},
    run:async()=>{queries.push(sql);return db.prepare(sql).run(...params);},
    _sql:sql,_params:params
  });
  const d1={
    prepare:sql=>makeStatement(sql),
    batch:async statements=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const out=[];
        for(const s of statements){
          queries.push(s._sql);
          if(/^\s*SELECT/i.test(s._sql))out.push({results:db.prepare(s._sql).all(...s._params)});
          else out.push(db.prepare(s._sql).run(...s._params));
        }
        db.exec('COMMIT');
        return out;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
  };
  return {context:{...env,DB:d1},db,d1,queries};
}

const DAY_MS=86_400_000;
const PUB_START=Date.now()-DAY_MS;
const PUB_END=PUB_START+30*DAY_MS;

function makeClassItemComment(id,classId,itemId,{text='',assetId=null,instanceId=null}={}){
  return {
    id,
    owner:{scope:'class',classId,itemId},
    authorId:'teacher',
    authorRole:'teacher',
    purpose:'instruction',
    content:{
      richText:text?[{type:'p',children:[{type:'text',text}]}]:[],
      videos:assetId?[{instanceId:instanceId||`vi-${id}`,assetId,title:'Video'}]:[]
    },
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1000,
    updatedAt:1000
  };
}

function makeClassQuizAnnotation(id,classId,itemId,videoInstanceId,timestampMs,prompt,choices,correctChoice=0){
  const options=choices.map((text,i)=>({id:`${id}-opt-${i}`,text}));
  return {
    id,
    owner:{scope:'class',classId,itemId},
    authorId:'teacher',
    authorRole:'teacher',
    purpose:'quizQuestion',
    videoInstanceId,
    timestampMs,
    content:{richText:[{type:'p',children:[{type:'text',text:prompt}]}],videos:[]},
    status:'published',
    question:{format:'multiple_choice',options,correctOptionId:options[correctChoice]?.id??null},
    createdAt:1000,
    updatedAt:1000
  };
}

function baseClass(id='c1',overrides={}){
  return {
    id,
    title:'ASL 101',
    publication_state:'draft',
    starts_at:null,
    ends_at:null,
    revision:0,
    timezone:'UTC',
    deadline_time:'23:59',
    tags:['fall'],
    favorite:true,
    units:[],
    ...overrides
  };
}

test('Classes requires authentication, embeds signed-in identity, and rejects foreign origins and old workspace routes',async()=>{
  assert.equal((await call('/status',{},env,null)).status,401);
  assert.equal((await call('/status',{},env,{...defaultTeacher,onboarding_pending:1})).status,403);
  const r=await call('/status');
  assert.equal(r.status,200);
  const status=await r.json();
  assert.equal(status.account_id,'teacher');
  assert.equal(status.user.email,'prof@example.edu');
  for(const path of ['/bootstrap','/teacher/workspace','/teacher/workspace/revisions','/teacher/manifest'])
    assert.equal((await call(path)).status,404);
  assert.equal((await call('/status',{},{...env,APP_ORIGIN:'https://production.example'})).status,404);

  const production='https://lms.visiblyed.com';
  const prodEnv={...env,APP_ORIGIN:production};
  const prodRequest=new Request(production+prefix+'/status');
  assert.equal((await handleClasses(prodRequest,prodEnv,defaultTeacher,prefix+'/status')).status,200);
  assert.equal((await handleClasses(prodRequest,prodEnv,null,prefix+'/status')).status,401);
  assert.equal((await handleClasses(prodRequest,env,defaultTeacher,prefix+'/status')).status,404);
  assert.equal((await handleClasses(prodRequest,{...prodEnv,CLASSES_DATA_ENABLED:'0'},defaultTeacher,prefix+'/status')).status,503);
  assert.equal((await handleClasses(new Request(origin+prefix+'/status'),prodEnv,defaultTeacher,prefix+'/status')).status,404);
  assert.equal((await handleClasses(new Request(production+prefix+'/teacher/classes/c1',{method:'POST',headers:{Origin:origin}}),prodEnv,defaultTeacher,prefix+'/teacher/classes/c1')).status,403);

  const redirect=await worker.fetch(new Request(origin+'/classes2?view=participating'),env);
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),origin+'/classes?view=participating');

  const assets={fetch:async()=>new Response('<meta name="classes-account" content=""><meta name="classes-user" content="">',{headers:{'Content-Type':'text/html'}})};
  const unauthPage=await classesPage(new Request(origin+'/classes'),{...env,ASSETS:assets},async()=>null);
  assert.equal(unauthPage.status,302);
  assert.equal(unauthPage.headers.get('Location'),origin+'/login?next=%2Fclasses');

  const onboardingPage=await classesPage(new Request(origin+'/classes'),{...env,ASSETS:assets},async()=>({...defaultTeacher,onboarding_pending:1}));
  assert.equal(onboardingPage.status,302);
  assert.equal(onboardingPage.headers.get('Location'),origin+'/welcome');

  const prodPage=await classesPage(new Request(production+'/classes'),{...prodEnv,ASSETS:assets},async()=>defaultTeacher);
  assert.equal(prodPage.status,200);
  const page=await classesPage(new Request(origin+'/classes'),{...env,ASSETS:assets},async()=>defaultTeacher);
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/name="classes-account" content="teacher"/);
  assert.match(html,/name="classes-user" content="[^"]*prof@example\.edu/);
});

async function buildSaveRequest(course,{baseRevision,saveId,now,extraAssetIds=[],signed=true}={}){
  const {teacher_bytes,student_bytes,active,student_asset_ids}=await encodeClass(course,now);
  const rawAssets=[...student_asset_ids,...extraAssetIds];
  const allAssets=signed?canonicalClassAssetIds(student_bytes?rawAssets:[]):rawAssets;
  const signature=signed?await classAssetSetDigest(allAssets):null;
  const assetBytes=allAssets.length?new TextEncoder().encode(JSON.stringify(allAssets)):null;
  const studentLen=student_bytes?student_bytes.byteLength:0;
  const assetLen=assetBytes?assetBytes.byteLength:0;
  const body=new Uint8Array(teacher_bytes.byteLength+studentLen+assetLen);
  body.set(teacher_bytes,0);
  if(student_bytes)body.set(student_bytes,teacher_bytes.byteLength);
  if(assetBytes)body.set(assetBytes,teacher_bytes.byteLength+studentLen);
  return {
    method:'POST',
    headers:{
      Origin:origin,
      'Content-Type':'application/octet-stream',
      'X-Base-Revision':String(baseRevision),
      'X-Save-Id':saveId,
      'X-Class-Active':String(active),
      'X-Teacher-Byte-Length':String(teacher_bytes.byteLength),
      'X-Student-Byte-Length':String(studentLen),
      ...(assetLen?{'X-Student-Assets-Byte-Length':String(assetLen)}:{}),
      ...(signature?{'X-Student-Assets-Signature':signature}:{})
    },
    body
  };
}

test('per-class save and delete routes reject cross-origin, invalid headers, length mismatches, and invalid gzip before D1 without decompressing',async()=>{
  assert.equal((await call('/teacher/classes/c1',{method:'POST'})).status,403);
  assert.equal((await call('/teacher/classes/c1',{method:'DELETE'})).status,403);
  const validGzip=new Uint8Array([31,139,8,0]);
  const headers={
    Origin:origin,
    'Content-Type':'application/octet-stream',
    'X-Base-Revision':'0',
    'X-Save-Id':'s1',
    'X-Class-Active':'1',
    'X-Teacher-Byte-Length':String(validGzip.byteLength),
    'X-Student-Byte-Length':'0'
  };
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Base-Revision':'-1'},body:validGzip})).status,400);
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Class-Active':'2'},body:validGzip})).status,400);
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Teacher-Byte-Length':'0'},body:validGzip})).status,400);
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Teacher-Byte-Length':'2000000'},body:validGzip})).status,413);
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Student-Byte-Length':'2000000'},body:validGzip})).status,413);
  // Declared byte length mismatch
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Teacher-Byte-Length':'10'},body:validGzip})).status,400);
  // Invalid gzip header on teacher blob
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Teacher-Byte-Length':'3'},body:new Uint8Array([1,2,3])})).status,400);
  // Invalid gzip header on student blob
  const badStudentBody=new Uint8Array([...validGzip,1,2,3]);
  assert.equal((await call('/teacher/classes/c1',{method:'POST',headers:{...headers,'X-Student-Byte-Length':'3'},body:badStudentBody})).status,400);

  // Worker route must not decompress, re-compress, or project student data on save
  const routesSource=await readFile(new URL('../../../cloudflare/classes-data/routes.js',import.meta.url),'utf8');
  assert.equal(routesSource.includes('DecompressionStream'),false);
  assert.equal(routesSource.includes('CompressionStream'),false);
  assert.equal(routesSource.includes('projectStudentClass'),false);
});


test('existing class saves use one joined read and update student columns only when their bytes change',async t=>{
  const {context,db,d1,queries}=sqliteEnv(t);
  const path='/teacher/classes/save-efficient';
  const draft=baseClass('save-efficient');
  // Observe actual UPDATE OF semantics, not merely unchanged column values.
  db.exec(
    'CREATE TABLE student_column_updates(n INTEGER NOT NULL);'+
    'INSERT INTO student_column_updates VALUES(0);'+
    'CREATE TRIGGER audit_student_column_updates AFTER UPDATE OF student_data,student_revision ON class_blobs '+
    'BEGIN UPDATE student_column_updates SET n=n+1; END;'
  );
  const studentUpdates=()=>db.prepare('SELECT n FROM student_column_updates').get().n;
  const head=()=>db.prepare("SELECT teacher_revision,student_revision,student_data FROM class_blobs WHERE class_id='save-efficient'").get();
  const save=async(course,baseRevision,saveId)=>{
    const options=await buildSaveRequest(course,{baseRevision,saveId});
    queries.length=0;
    const response=await call(path,options,context);
    assert.equal(response.status,200);
    return response.json();
  };
  const assertSaveQueries=studentChanged=>{
    assert.equal(queries.length,2,queries.join('\n'));
    assert.match(queries[0],/LEFT JOIN class_assignment_activity/);
    assert.match(queries[0],/student_data IS NOT \?/);
    assert.match(queries[1],/UPDATE class_blobs/);
    assert.equal(/student_data\s*=/.test(queries[1]),studentChanged);
    assert.equal(/student_revision\s*=/.test(queries[1]),studentChanged);
  };

  await save(draft,0,'create');
  const editedDraft={...draft,title:'Draft renamed'};
  assert.equal((await save(editedDraft,1,'draft-edit')).student_revision,0);
  assertSaveQueries(false);
  assert.equal(studentUpdates(),0);
  assert.equal(head().student_data,null);

  const published={...editedDraft,publication_state:'published',starts_at:PUB_START,ends_at:PUB_END};
  assert.equal((await save(published,2,'publish')).student_revision,1);
  assertSaveQueries(true);
  assert.equal(studentUpdates(),1);
  const oldStudent=head().student_data;
  assert.ok(oldStudent?.length);

  const teacherOnly={...published,favorite:!published.favorite,tags:['new-tag']};
  const receipt=await save(teacherOnly,3,'teacher-only');
  assert.equal(receipt.student_revision,1);
  assertSaveQueries(false);
  assert.equal(studentUpdates(),1);
  assert.deepEqual(head().student_data,oldStudent);

  assert.deepEqual(await save(teacherOnly,3,'teacher-only'),receipt);
  assert.equal(queries.length,1);
  assert.equal(studentUpdates(),1);
  const stale=await call(path,await buildSaveRequest(teacherOnly,{baseRevision:3,saveId:'stale'}),context);
  assert.equal(stale.status,409);
  const otherOwner=await call(path,await buildSaveRequest(teacherOnly,{baseRevision:4,saveId:'other-owner'}),context,{...defaultTeacher,id:'other'});
  assert.equal(otherOwner.status,409);
  assert.equal(head().teacher_revision,4);

  const studentEdit={...teacherOnly,title:'Published title changed'};
  assert.equal((await save(studentEdit,4,'student-edit')).student_revision,2);
  assertSaveQueries(true);
  assert.equal(studentUpdates(),2);
  assert.notDeepEqual(head().student_data,oldStudent);

  const unpublished={...studentEdit,publication_state:'draft'};
  assert.equal((await save(unpublished,5,'unpublish')).student_revision,3);
  assertSaveQueries(true);
  assert.equal(head().student_data,null);
  assert.equal(studentUpdates(),3);
  assert.equal((await save({...unpublished,title:'Draft again'},6,'draft-again')).student_revision,3);
  assertSaveQueries(false);
  assert.equal(studentUpdates(),3);

  // No old student BLOB is returned; an unpublished class without
  // assignment activity also does not return the old teacher BLOB.
  let selected;
  const inspectDb={...d1,prepare:sql=>{
    const statement=d1.prepare(sql);
    if(!sql.includes('AS student_changed'))return statement;
    return {bind:(...params)=>{
      const bound=statement.bind(...params);
      return {...bound,first:async()=>{selected=await bound.first();return selected;}};
    }};
  }};
  const response=await call(path,await buildSaveRequest(unpublished,{baseRevision:7,saveId:'inspect-draft'}),{...context,DB:inspectDb});
  assert.equal(response.status,200);
  assert.ok(selected.teacher_data instanceof Uint8Array);
  assert.equal(selected.was_published,0);
  assert.equal(Object.hasOwn(selected,'student_data'),false);
});

test('per-class routes persist teacher_data and sanitized student_data, isolate student_revision from draft edits, and clean up deletions',async t=>{
  const {context,db,d1,queries}=sqliteEnv(t);

  // Initial empty revisions
  let rev=await call('/teacher/classes/revisions',{},context);
  assert.equal(rev.status,200);
  assert.deepEqual(await rev.json(),{classes:[],assets_revision:0,inactive_classes_revision:0,library_revision:0});
  assert.equal((await call('/teacher/classes/c1',{},context)).status,404);

  // 1. Save draft class -> student_data is NULL, student_revision is 0, student GET returns 404
  const draft=baseClass('c1');
  let save=await call('/teacher/classes/c1',await buildSaveRequest(draft,{baseRevision:0,saveId:'s1'}),context);
  assert.equal(save.status,200);
  assert.deepEqual(await save.json(),{class_id:'c1',revision:1,student_revision:0,active:1,save_id:'s1'});
  assert.equal((await call('/student/classes/c1',{},context)).status,404);

  // 2. Publish class with a published quiz (containing answer key) and a draft unit
  const quizItem={
    id:'a1',type:'assignment',title:'Quiz 1',publication_state:'published',
    starts_at:PUB_START,ends_at:PUB_END,
    group_id:'a1',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    quiz_mode:true,
    comments:[
      makeClassItemComment('c-q1-txt','c1','a1',{text:'Watch and answer'}),
      makeClassItemComment('c-q1-vid','c1','a1',{assetId:'vid-1',instanceId:'vi-q1'})
    ],
    annotations:[makeClassQuizAnnotation('q1','c1','a1','vi-q1',1000,'What sign?',['Hello','Bye'],0)],
    assessment:{
      type:'submission',response_mode:'written',
      continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null
    }
  };
  quizItem.definition_revision=await definitionRevision(quizItem);
  const published=baseClass('c1',{
    publication_state:'published',
    starts_at:PUB_START,
    ends_at:PUB_END,
    units:[
      {id:'u1',title:'Published Unit',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END,items:[
        quizItem,
        {id:'l-draft',type:'lesson',title:'Secret Draft Lesson',publication_state:'draft',starts_at:null,ends_at:null,comments:[makeClassItemComment('c-ld','c1','l-draft',{text:'draft'})]}
      ]},
      {id:'u-draft',title:'Secret Draft Unit',publication_state:'draft',starts_at:null,ends_at:null,items:[]}
    ]
  });
  // Seed one teacher-owned asset and one foreign asset owned by another teacher
  db.prepare(`INSERT INTO assets(id,owner_id,filename,mime,size) VALUES('vid-1','teacher','quiz.mp4','video/mp4',512)`).run();
  db.prepare(`INSERT INTO assets(id,owner_id,filename,mime,size) VALUES('foreign-vid','other-teacher','secret.mp4','video/mp4',512)`).run();

  save=await call('/teacher/classes/c1',await buildSaveRequest(published,{baseRevision:1,saveId:'s2',extraAssetIds:['foreign-vid']}),context);
  assert.equal(save.status,200);
  assert.deepEqual(await save.json(),{class_id:'c1',revision:2,student_revision:1,active:1,save_id:'s2'});

  // Unenrolled user cannot fetch student class, revisions, or assets
  const studentUser={id:'student-1',email:'s1@example.edu',display_name:'Student One',studio_view:'participating',onboarding_pending:0};
  assert.equal((await call('/student/classes/c1',{},context,studentUser)).status,404);
  assert.deepEqual((await (await call('/student/classes/revisions',{},context,studentUser)).json()).classes,[]);
  assert.deepEqual((await (await call('/student/assets',{},context,studentUser)).json()).assets,[]);

  // Enroll student-1 in class_blob_memberships
  db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','s1@example.edu','student-1',1000)`).run();

  // Student GET returns sanitized class: no draft unit, no draft lesson, no favorite/tags, no roster, no correct_choice!
  const studentRes=await call('/student/classes/c1',{},context,studentUser);
  assert.equal(studentRes.status,200);
  assert.equal(studentRes.headers.get('X-Student-Revision'),'1');
  const rawStudentJson=await new Response(new Blob([await studentRes.arrayBuffer()]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  assert.equal(rawStudentJson.id,'c1');
  assert.equal('favorite' in rawStudentJson,false);
  assert.equal('tags' in rawStudentJson,false);
  assert.deepEqual(rawStudentJson.units.map(u=>u.id),['u1']);
  assert.deepEqual(rawStudentJson.units[0].items.map(i=>i.id),['a1']);
  assert.equal('correctOptionId' in rawStudentJson.units[0].items[0].annotations[0].question,false);
  assert.deepEqual(rawStudentJson.units[0].items[0].annotations[0].question.options.map(o=>o.text),['Hello','Bye']);

  // Student revisions endpoint reads zero BLOBs
  queries.length=0;
  const studentRevRes=await call('/student/classes/revisions',{},context,studentUser);
  assert.equal(studentRevRes.status,200);
  const studentRevJson=await studentRevRes.json();
  assert.equal(studentRevJson.classes.length,1);
  assert.equal(studentRevJson.classes[0].class_id,'c1');
  assert.equal(studentRevJson.classes[0].revision,1);
  assert.ok(!queries.some(sql=>sql.includes('teacher_data')||/SELECT[^F]*student_data/i.test(sql)));

  // Student assets endpoint returns only teacher-owned published assets (foreign-vid is excluded)
  const studentAssetsRes=await call('/student/assets',{},context,studentUser);
  assert.equal(studentAssetsRes.status,200);
  const studentAssetsJson=await studentAssetsRes.json();
  assert.deepEqual(studentAssetsJson.assets.map(a=>a.id),['vid-1']);
  assert.equal(studentAssetsJson.assets[0].filename,'quiz.mp4');

  // Save a second draft class c2 to verify ?published=1 filters to student_data IS NOT NULL
  const draftC2=await call('/teacher/classes/c2',await buildSaveRequest(baseClass('c2',{title:'Draft Only Class'}),{baseRevision:0,saveId:'s-c2'}),context);
  assert.equal(draftC2.status,200);

  // Teacher Studio revisions (?published=1) returns only published classes with zero BLOB reads
  queries.length=0;
  const teacherPubRevRes=await call('/teacher/classes/revisions?published=1',{},context);
  assert.equal(teacherPubRevRes.status,200);
  const teacherPubRevJson=await teacherPubRevRes.json();
  assert.deepEqual(teacherPubRevJson.classes.map(c=>c.class_id),['c1']);
  assert.equal(teacherPubRevJson.classes[0].revision,2);
  assert.ok(!queries.some(sql=>sql.includes('teacher_data')||/SELECT[^F]*student_data/i.test(sql)));

  // Unfiltered teacher revisions still returns both published c1 and draft c2
  const teacherAllRevJson=await (await call('/teacher/classes/revisions',{},context)).json();
  assert.deepEqual(teacherAllRevJson.classes.map(c=>c.class_id),['c1','c2']);

  // Teacher Studio assets endpoint returns indexed published teacher-owned assets
  const teacherAssetsRes=await call('/teacher/assets',{},context);
  assert.equal(teacherAssetsRes.status,200);
  const teacherAssetsJson=await teacherAssetsRes.json();
  assert.deepEqual(teacherAssetsJson.assets.map(a=>a.id),['vid-1']);
  assert.equal(teacherAssetsJson.assets[0].filename,'quiz.mp4');

  // Clean up draft c2 so later assertions on total row count remain exact
  const delC2=await call('/teacher/classes/c2',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'1','X-Save-Id':'d-c2'}
  },context);
  assert.equal(delC2.status,200);

  // 3. Edit ONLY the draft unit + favorite -> teacher_revision bumps to 3, student_revision STAYS 1!
  const draftOnlyEdit=structuredClone(published);
  draftOnlyEdit.favorite=false;
  draftOnlyEdit.units[1].title='Edited Draft Unit';
  save=await call('/teacher/classes/c1',await buildSaveRequest(draftOnlyEdit,{baseRevision:2,saveId:'s3'}),context);
  assert.equal(save.status,200);
  assert.deepEqual(await save.json(),{class_id:'c1',revision:3,student_revision:1,active:1,save_id:'s3'});

  // 4. Retry latest save returns 200 idempotently; stale save returns 409
  const retry=await call('/teacher/classes/c1',await buildSaveRequest(draftOnlyEdit,{baseRevision:2,saveId:'s3'}),context);
  assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),{class_id:'c1',revision:3,student_revision:1,active:1,save_id:'s3'});

  const stale=await call('/teacher/classes/c1',await buildSaveRequest(draftOnlyEdit,{baseRevision:2,saveId:'s4'}),context);
  assert.equal(stale.status,409);

  // 5. Ending the class sets active=0 in place
  const ended=structuredClone(draftOnlyEdit);
  ended.starts_at=1000;
  ended.ends_at=2000;
  ended.units[0].starts_at=null;
  ended.units[0].ends_at=null;
  ended.units[0].items[0].starts_at=null;
  ended.units[0].items[0].ends_at=null;
  save=await call('/teacher/classes/c1',await buildSaveRequest(ended,{baseRevision:3,saveId:'s5'}),context);
  assert.equal(save.status,200);
  assert.deepEqual(await save.json(),{class_id:'c1',revision:4,student_revision:2,active:0,save_id:'s5'});

  // 6. Lightweight revisions checks read zero BLOBs for both teacher and student
  queries.length=0;
  rev=await call('/teacher/classes/revisions',{},context);
  assert.equal(rev.status,200);
  const revJson=await rev.json();
  assert.equal(revJson.classes.length,1);
  assert.equal(revJson.classes[0].revision,4);
  assert.equal(revJson.classes[0].student_revision,2);
  assert.equal(revJson.classes[0].active,0);
  assert.ok(!queries[0].includes('teacher_data')&&!queries[0].includes('student_data'));

  queries.length=0;
  const studentRevs=await loadStudentClassRevisions(d1,['c1','nonexistent']);
  assert.equal(studentRevs.length,1);
  assert.equal(studentRevs[0].revision,2);
  assert.ok(!queries[0].includes('teacher_data'));

  // Teacher GET decodes cleanly
  const gotTeacher=await call('/teacher/classes/c1',{},context);
  assert.equal(gotTeacher.status,200);
  assert.equal(gotTeacher.headers.get('X-Class-Revision'),'4');
  const decodedTeacher=await decodeClass(new Uint8Array(await gotTeacher.arrayBuffer()));
  assert.equal(decodedTeacher.units.length,2);

  // 7. Delete with stale revision returns 409; valid delete marks and cleans up row
  const staleDel=await call('/teacher/classes/c1',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'3','X-Save-Id':'d1'}
  },context);
  assert.equal(staleDel.status,409);

  const del=await call('/teacher/classes/c1',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'4','X-Save-Id':'d2'}
  },context);
  assert.equal(del.status,200);
  assert.deepEqual(await del.json(),{class_id:'c1',deleted:true,revision:5,save_id:'d2'});
  assert.equal(db.prepare('SELECT count(*) AS n FROM class_blobs').get().n,0);
  assert.equal((await call('/student/classes/c1',{},context)).status,404);

  // Idempotent retry of delete succeeds
  const delRetry=await call('/teacher/classes/c1',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'4','X-Save-Id':'d2'}
  },context);
  assert.equal(delRetry.status,200);
});

test('Classes generates unique stable invitation links, enrolls students, tracks member_count, and blocks removed students',async t=>{
  const {context,db,d1}=sqliteEnv(t);
  // Only the lifecycle policy is needed in addition to the blob schema.
  db.exec(`
    CREATE TABLE lifecycle_policy (singleton INTEGER PRIMARY KEY, active_protocol INTEGER, writes_available INTEGER);
    INSERT INTO lifecycle_policy(singleton, active_protocol, writes_available) VALUES(1, 2, 1);
  `);

  // Save two draft classes: each gets its own unique, stable 32-hex invitation code
  for(const [id,title] of [['c1','ASL 101'],['c2','ASL 102']]){
    const res=await call('/teacher/classes/'+id,await buildSaveRequest(baseClass(id,{title}),{baseRevision:0,saveId:'s-'+id}),context);
    assert.equal(res.status,200);
  }

  assert.equal((await call('/teacher/classes/c1/invitation',{},context)).status,404);
  assert.equal((await call('/teacher/classes/c2/invitation',{},context)).status,404);
  const code1=db.prepare('SELECT code FROM class_blob_invitations WHERE class_id=?').get('c1').code;
  const code2=db.prepare('SELECT code FROM class_blob_invitations WHERE class_id=?').get('c2').code;
  assert.match(code1,/^[0-9a-f]{32}$/);
  assert.notEqual(code1,code2);

  // Verify routes.js constructs invitation URLs from req.url, not a hardcoded worker ORIGIN
  const routesSource=await readFile(new URL('../../../cloudflare/classes-data/routes.js',import.meta.url),'utf8');
  assert.match(routesSource,/new URL\(invitePath,req\.url\)/);

  const inviteApi='/api/class-invitations/'+code1;
  const student1={id:'stu-1',email:'alice@example.edu',onboarding_pending:false};
  const student2={id:'stu-2',email:'bob@example.edu',onboarding_pending:false};
  const teacherUser={id:'teacher',email:'prof@example.edu',onboarding_pending:false};
  const inviteCall=(user,method='GET',body=null)=>classInvitationRoute(
    new Request('https://school.example'+inviteApi,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})}),
    {DB:d1},
    user,
    inviteApi
  );

  // Draft class: student sees draft and cannot enroll yet
  assert.deepEqual(await (await inviteCall(student1)).json(),{state:'draft',class_name:'ASL 101'});
  assert.deepEqual(await (await inviteCall(student1,'POST',{coupon:'123'})).json(),{state:'draft',class_name:'ASL 101'});
  assert.equal((await (await call('/teacher/classes/revisions',{},context)).json()).classes.find(c=>c.class_id==='c1').member_count,0);

  // Publish c1 -> same invitation link now allows enrollment
  const pub=await call('/teacher/classes/c1',await buildSaveRequest(baseClass('c1',{title:'ASL 101',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END}),{baseRevision:1,saveId:'pub-c1'}),context);
  assert.equal(pub.status,200);
  const inv1Res=await call('/teacher/classes/c1/invitation',{},context);
  assert.equal(inv1Res.status,200);
  assert.equal(inv1Res.headers.get('Referrer-Policy'),'no-referrer');
  const inv1=await inv1Res.json();
  assert.deepEqual(inv1,{url:origin+'/invite?code='+code1,path:'/invite?code='+code1});
  assert.deepEqual(await (await call('/teacher/classes/c1/invitation',{},context)).json(),inv1);
  assert.deepEqual(await (await inviteCall(student1)).json(),{state:'enroll',class_name:'ASL 101'});
  assert.deepEqual(await (await inviteCall(teacherUser)).json(),{state:'owner',class_name:'ASL 101'});
  assert.equal((await inviteCall(student1,'POST',{coupon:'wrong'})).status,400);

  // Concurrent redemptions enroll student1 exactly once
  const joined=await Promise.all([1,2,3].map(()=>inviteCall(student1,'POST',{coupon:'123'}).then(r=>r.json())));
  for(const res of joined)assert.deepEqual(res,{state:'member',class_name:'ASL 101',class_id:'c1'});
  assert.deepEqual(await (await inviteCall(student2,'POST',{coupon:'123'})).json(),{state:'member',class_name:'ASL 101',class_id:'c1'});

  // Revisions report updated member_count=2 for c1 and 0 for c2
  const revs=await (await call('/teacher/classes/revisions',{},context)).json();
  assert.equal(revs.classes.find(c=>c.class_id==='c1').member_count,2);
  assert.equal(revs.classes.find(c=>c.class_id==='c2').member_count,0);

  // Teacher reads student list
  const membersRes=await call('/teacher/classes/c1/members',{},context);
  assert.equal(membersRes.status,200);
  const {members}=await membersRes.json();
  assert.deepEqual(members.map(m=>m.email),['alice@example.edu','bob@example.edu']);

  // Remove student1 -> count drops to 1, student1 is blocked from rejoining, student2 remains
  assert.equal((await call('/teacher/classes/c1/members',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({membership_ids:[members[0].id]})},context)).status,403);
  const removedRes=await call('/teacher/classes/c1/members',{
    method:'DELETE',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({membership_ids:[members[0].id]})
  },context);
  assert.equal(removedRes.status,200);
  const removedJson=await removedRes.json();
  assert.equal(removedJson.removed,1);
  assert.deepEqual(removedJson.members.map(m=>m.email),['bob@example.edu']);
  assert.equal((await (await call('/teacher/classes/revisions',{},context)).json()).classes.find(c=>c.class_id==='c1').member_count,1);
  assert.deepEqual(await (await inviteCall(student1,'POST',{coupon:'123'})).json(),{state:'removed',class_name:'ASL 101'});

  // Deleting class c1 cascades and makes its invitation unavailable
  const delC1=await call('/teacher/classes/c1',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'2','X-Save-Id':'del-c1'}
  },context);
  assert.equal(delC1.status,200);
  assert.equal((await call('/teacher/classes/c1/invitation',{},context)).status,404);
  assert.equal((await inviteCall(student2)).status,404);
});

test('staging-only /api/auth/test-session is 404 on production and mints a real session cookie for Classes on staging',async t=>{
  const {db,d1}=sqliteEnv(t);
  db.exec(`
    DROP TABLE IF EXISTS users;
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      email_verified_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      studio_view TEXT NOT NULL DEFAULT 'teaching',
      default_schedule_timezone TEXT,
      default_submission_deadline_time TEXT,
      submission_defaults_pending INTEGER NOT NULL DEFAULT 0,
      onboarding_pending INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
  `);
  const secret='a'.repeat(40);
  const assets={fetch:async()=>new Response('<meta name="classes-account" content=""><meta name="classes-user" content="">',{headers:{'Content-Type':'text/html'}})};
  const stagingEnv={
    APP_ORIGIN:origin,
    CLASSES_DATA_ENABLED:'1',
    STAGING_TEST_AUTH_ENABLED:'1',
    STAGING_TEST_AUTH_SECRET:secret,
    STAGING_TEST_TEACHER_EMAIL:'test-teacher@example.edu',
    DB:d1,
    ASSETS:assets
  };

  // Production origin always gets 404 even if flag and secret were accidentally set
  const prodRes=await worker.fetch(new Request('https://clipresponse.com/api/auth/test-session',{
    method:'POST',
    headers:{Authorization:'Bearer '+secret}
  }),{...stagingEnv,APP_ORIGIN:'https://clipresponse.com'});
  assert.equal(prodRes.status,404);

  // Disabled, missing/short secret, or missing email on staging also gets 404
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer '+secret}}),{...stagingEnv,STAGING_TEST_AUTH_ENABLED:'0'})).status,404);
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer short'}}),{...stagingEnv,STAGING_TEST_AUTH_SECRET:'short'})).status,404);
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer '+secret}}),{...stagingEnv,STAGING_TEST_TEACHER_EMAIL:''})).status,404);

  // Method, secret, and user validation on staging
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'GET',headers:{Authorization:'Bearer '+secret}}),stagingEnv)).status,405);
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST'}),stagingEnv)).status,401);
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer '+'b'.repeat(40)}}),stagingEnv)).status,401);
  assert.equal((await worker.fetch(new Request(origin+'/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({user:'admin'})}),stagingEnv)).status,400);

  // Unauthenticated /classes redirects to /login and API returns 401
  assert.equal((await worker.fetch(new Request(origin+'/classes'),stagingEnv)).status,302);
  assert.equal((await worker.fetch(new Request(origin+'/api/classes-data/status'),stagingEnv)).status,401);

  // 1. Fresh DB: valid staging test-session creates the email user and mints a real session cookie
  const loginRes=await worker.fetch(new Request(origin+'/api/auth/test-session',{
    method:'POST',
    headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
    body:JSON.stringify({user:'teacher'})
  }),stagingEnv);
  assert.equal(loginRes.status,200);
  const loginJson=await loginRes.json();
  assert.equal(loginJson.user.email,'test-teacher@example.edu');
  const createdId=loginJson.user.id;
  const cookie=loginRes.headers.get('Set-Cookie');
  assert.match(cookie,/^still_session=[a-f0-9-]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=3600$/);
  const sessionHeader=cookie.split(';')[0];

  // Cookie authenticates both /classes HTML shell and /api/classes-data/status
  const pageRes=await worker.fetch(new Request(origin+'/classes',{headers:{Cookie:sessionHeader}}),stagingEnv);
  assert.equal(pageRes.status,200);
  assert.match(await pageRes.text(),new RegExp(`name="classes-account" content="${createdId}"`));

  const statusRes=await worker.fetch(new Request(origin+'/api/classes-data/status',{headers:{Cookie:sessionHeader}}),stagingEnv);
  assert.equal(statusRes.status,200);
  const statusJson=await statusRes.json();
  assert.equal(statusJson.account_id,createdId);
  assert.equal(statusJson.user.display_name,'Staging Test Teacher');

  const studentLogin = () => worker.fetch(new Request(origin+'/api/auth/test-session',{
    method:'POST', headers:{Authorization:'Bearer '+secret},
    body:JSON.stringify({user:'student',email:'test-teacher@example.edu'})
  }), stagingEnv);
  const student = await studentLogin();
  assert.equal(student.status,200);
  const studentId = (await student.json()).user.id;
  assert.notEqual(studentId,createdId);
  assert.equal((await (await studentLogin()).json()).user.id,studentId);
  const studentCookie = student.headers.get('Set-Cookie').split(';')[0];
  for (const [Cookie,id,view] of [[studentCookie,studentId,'participating'],[sessionHeader,createdId,'teaching']]) {
    const status = await worker.fetch(new Request(origin+'/api/classes-data/status',{headers:{Cookie}}),stagingEnv);
    const data = await status.json();
    assert.equal(data.account_id,id);
    assert.equal(data.user.studio_view,view);
  }

  // 2. Existing user (e.g. already signed in via Google): reuses the exact same user ID and display name
  db.prepare('UPDATE users SET display_name=?,onboarding_pending=1 WHERE id=?').run('Real Google Name',createdId);
  const repeatRes=await worker.fetch(new Request(origin+'/api/auth/test-session',{
    method:'POST',
    headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
    body:JSON.stringify({user:'teacher'})
  }),stagingEnv);
  assert.equal(repeatRes.status,200);
  const repeatJson=await repeatRes.json();
  assert.equal(repeatJson.user.id,createdId);
  assert.equal(repeatJson.user.display_name,'Real Google Name');
  assert.equal(db.prepare('SELECT onboarding_pending FROM users WHERE id=?').get(createdId).onboarding_pending,0);
});

test('teacher activity endpoint returns zero-BLOB started/submitted counts and save/delete enforce atomic assignment locks',async t=>{
  const {context,db,d1,queries}=sqliteEnv(t);

  const makeAssignment=async(id,overrides={})=>{
    const item={
      id,type:'assignment',title:'Assign '+id,publication_state:'published',
      starts_at:PUB_START,ends_at:PUB_END,
      group_id:id,version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
      comments:[
        makeClassItemComment(`c-${id}-txt`,'c1',id,{text:'Original instructions'}),
        makeClassItemComment(`c-${id}-vid`,'c1',id,{assetId:'vid-1',instanceId:`vi-${id}`})
      ],
      assessment:{type:'submission',response_mode:'written',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null},
      ...overrides
    };
    item.definition_revision=await definitionRevision(item);
    return item;
  };

  const a1=await makeAssignment('a1');
  const a2=await makeAssignment('a2');
  const published=baseClass('c1',{
    publication_state:'published',
    starts_at:PUB_START,
    ends_at:PUB_END,
    units:[
      {id:'u1',title:'Unit 1',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END,items:[a1,a2]},
      {id:'u2',title:'Unit 2',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END,items:[]}
    ]
  });

  // Save initial published class (rev 1)
  let res=await call('/teacher/classes/c1',await buildSaveRequest(published,{baseRevision:0,saveId:'s1'}),context);
  assert.equal(res.status,200);

  // Enroll student-1 and student-2
  db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','s1@example.edu','student-1',1000)`).run();
  db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m2','c1','s2@example.edu','student-2',1000)`).run();

  // Record student-1 started a1 (no submission) and student-2 started + submitted a1
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a1','student-1','c1',?,2000,NULL,2000)
  `).run(a1.definition_revision);
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a1','student-2','c1',?,2100,2200,2200)
  `).run(a1.definition_revision);

  // 1. /teacher/activity returns counts with zero BLOB reads
  queries.length=0;
  const allActRes=await call('/teacher/activity',{},context);
  assert.equal(allActRes.status,200);
  assert.deepEqual(await allActRes.json(),{
    classes:{c1:{a1:{students_started:2,students_submitted:1}}}
  });
  const classActRes=await call('/teacher/activity?class_id=c1',{},context);
  assert.equal(classActRes.status,200);
  assert.deepEqual(await classActRes.json(),{
    class_id:'c1',
    assignments:[{assignment_id:'a1',students_started:2,students_submitted:1}]
  });
  assert.ok(!queries.some(sql=>/submitted_data|teacher_feedback_data|published_feedback_data|teacher_data|student_data/.test(sql)));
  assert.equal((await call('/teacher/activity?class_id=unknown',{},context)).status,404);

  // 2. Deleting a started assignment or deleting the class is rejected with 409 ASSIGNMENT_LOCKED (1 query before reject)
  queries.length=0;
  const deletedA1=structuredClone(published);
  deletedA1.units[0].items=deletedA1.units[0].items.filter(i=>i.id!=='a1');
  res=await call('/teacher/classes/c1',await buildSaveRequest(deletedA1,{baseRevision:1,saveId:'s-del-a1'}),context);
  assert.equal(res.status,409);
  const delAssignBody=await res.json();
  assert.equal(delAssignBody.error.code,'ASSIGNMENT_LOCKED');
  assert.deepEqual(delAssignBody.error.locked_assignment_ids,['a1']);
  assert.equal(queries.length,1);
  assert.match(queries[0],/LEFT JOIN class_assignment_activity/);

  // 3. Deleting the class itself is rejected with 409 ASSIGNMENT_LOCKED
  const delClassRes=await call('/teacher/classes/c1',{
    method:'DELETE',
    headers:{Origin:origin,'X-Base-Revision':'1','X-Save-Id':'del-c1'}
  },context);
  assert.equal(delClassRes.status,409);
  const delBody=await delClassRes.json();
  assert.equal(delBody.error.code,'ASSIGNMENT_LOCKED');
  assert.deepEqual(delBody.error.locked_assignment_ids,['a1']);
  assert.ok(db.prepare('SELECT class_id FROM class_blobs WHERE class_id=?').get('c1'));

  // 4. Non-protected edits on started a1 (title, closes_at) and instruction edits on unlocked a2 succeed while preserving a1 submitted_at!
  const inPlaceEdit=structuredClone(published);
  inPlaceEdit.units[0].items[0].closes_at=999999;
  inPlaceEdit.units[0].items[0].title='Assign a1 (Updated)';
  inPlaceEdit.units[0].items[0].definition_revision=await definitionRevision(inPlaceEdit.units[0].items[0]);
  const updatedA1Rev=inPlaceEdit.units[0].items[0].definition_revision;
  inPlaceEdit.units[0].items[1].comments[0].content.richText[0].children[0].text='Updated unlocked a2';
  inPlaceEdit.units[0].items[1].definition_revision=await definitionRevision(inPlaceEdit.units[0].items[1]);
  res=await call('/teacher/classes/c1',await buildSaveRequest(inPlaceEdit,{baseRevision:1,saveId:'s2'}),context);
  assert.equal(res.status,200);
  assert.equal((await res.json()).revision,2);
  let responses=db.prepare('SELECT assignment_version,submitted_at FROM assignment_response_blobs WHERE assignment_id=? ORDER BY student_id').all('a1');
  assert.deepEqual(responses.map(r=>r.assignment_version),[updatedA1Rev,updatedA1Rev]);
  assert.deepEqual(responses.map(r=>r.submitted_at),[null,2200]);

  const movedUnit=structuredClone(inPlaceEdit);
  movedUnit.units[1].items.push(movedUnit.units[0].items.shift());
  res=await call('/teacher/classes/c1',await buildSaveRequest(movedUnit,{baseRevision:2,saveId:'s-move'}),context);
  assert.equal(res.status,200);
  assert.equal((await res.json()).revision,3);

  // 5. Atomic race guard: simulate a student starting a2 right before deleting a2 runs
  let raceInjected=false;
  const racingDb={
    prepare:sql=>{
      const stmt=d1.prepare(sql);
      const wrap=s=>({
        bind:(...params)=>wrap(s.bind(...params)),
        all:()=>s.all(),
        first:()=>s.first(),
        run:async()=>{
          if(!raceInjected&&sql.includes('UPDATE class_blobs')&&sql.includes('NOT EXISTS')){
            raceInjected=true;
            db.prepare(`
              INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
              VALUES('a2','student-1','c1',?,3000,NULL,3000)
            `).run(movedUnit.units[0].items[0].definition_revision);
          }
          return s.run();
        }
      });
      return wrap(stmt);
    },
    batch:stmts=>d1.batch(stmts)
  };
  const deleteA2=structuredClone(movedUnit);
  deleteA2.units[0].items=deleteA2.units[0].items.filter(i=>i.id!=='a2');
  const raceRes=await call('/teacher/classes/c1',await buildSaveRequest(deleteA2,{baseRevision:3,saveId:'s-race'}),{...context,DB:racingDb});
  assert.equal(raceInjected,true);
  assert.equal(raceRes.status,409);
  const raceBody=await raceRes.json();
  assert.equal(raceBody.error.code,'ASSIGNMENT_LOCKED');
  assert.deepEqual(raceBody.error.locked_assignment_ids,['a2']);
  // Revision remains 3 (update was atomically blocked!)
  assert.equal(db.prepare('SELECT teacher_revision FROM class_blobs WHERE class_id=?').get('c1').teacher_revision,3);

  const removeInstruction=structuredClone(movedUnit);
  const item=removeInstruction.units[1].items[0];
  item.comments=[];
  item.definition_revision=await definitionRevision(item);
  res=await call('/teacher/classes/c1',await buildSaveRequest(removeInstruction,{baseRevision:3,saveId:'s-delete-instruction'}),context);
  assert.equal(res.status,409);
  assert.equal((await res.json()).error.code,'ASSIGNMENT_LOCKED');
  responses=db.prepare('SELECT assignment_version,submitted_at FROM assignment_response_blobs WHERE assignment_id=? ORDER BY student_id').all('a1');
  assert.deepEqual(responses.map(r=>r.assignment_version),[updatedA1Rev,updatedA1Rev]);
  assert.deepEqual(responses.map(r=>r.submitted_at),[null,2200]);
});

test('class_assignment_activity pre-aggregates counts via triggers/backfill, serves revisions inline, and avoids scanning assignment_response_blobs',async t=>{
  const {db,d1,queries}=sqliteEnv(t);
  const context={...env,DB:d1};

  // Seed active published class (c-active), inactive published class (c-inactive), and draft class (c-draft)
  const activeCourse=baseClass('c-active',{title:'Active Class',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END});
  const inactiveCourse=baseClass('c-inactive',{title:'Archived Class',publication_state:'published',starts_at:1000,ends_at:2000});
  const draftCourse=baseClass('c-draft',{title:'Draft Class',publication_state:'draft'});

  assert.equal((await call('/teacher/classes/c-active',await buildSaveRequest(activeCourse,{baseRevision:0,saveId:'s-act',now:3000}),context)).status,200);
  assert.equal((await call('/teacher/classes/c-inactive',await buildSaveRequest(inactiveCourse,{baseRevision:0,saveId:'s-inact',now:3000}),context)).status,200);
  assert.equal((await call('/teacher/classes/c-draft',await buildSaveRequest(draftCourse,{baseRevision:0,saveId:'s-draft',now:3000}),context)).status,200);

  // 1. Trigger lifecycle: start, duplicate start (INSERT OR IGNORE), submit, resubmit, direct submit, unsubmit, delete
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a.1','s1','c-active','v1',1000,NULL,1000)
  `).run();
  // Duplicate start must not increment started count
  db.prepare(`
    INSERT OR IGNORE INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a.1','s1','c-active','v1',1001,NULL,1001)
  `).run();
  // First submit increments submitted count
  db.prepare(`
    UPDATE assignment_response_blobs SET submitted_at=1100, updated_at=1100 WHERE assignment_id='a.1' AND student_id='s1'
  `).run();
  // Resubmission must not double-count submitted
  db.prepare(`
    UPDATE assignment_response_blobs SET submitted_at=1200, updated_at=1200 WHERE assignment_id='a.1' AND student_id='s1'
  `).run();
  // Direct submit (INSERT with submitted_at IS NOT NULL) increments both
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a.1','s2','c-active','v1',1300,1300,1300)
  `).run();
  // Unsubmit decrements submitted only
  db.prepare(`
    UPDATE assignment_response_blobs SET submitted_at=NULL, updated_at=1400 WHERE assignment_id='a.1' AND student_id='s2'
  `).run();
  // Activity on inactive class and draft class
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a-old','s1','c-inactive','v1',500,600,600)
  `).run();
  db.prepare(`
    INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,updated_at)
    VALUES('a-draft','s1','c-draft','v1',700,NULL,700)
  `).run();

  // 2. /teacher/classes/revisions returns inline activity without touching assignment_response_blobs
  queries.length=0;
  const revRes=await call('/teacher/classes/revisions',{},context);
  assert.equal(revRes.status,200);
  const revBody=await revRes.json();
  const byId=Object.fromEntries(revBody.classes.map(c=>[c.class_id,c]));
  assert.deepEqual(byId['c-active'].activity,{'a.1':{students_started:2,students_submitted:1}});
  assert.deepEqual(byId['c-inactive'].activity,{'a-old':{students_started:1,students_submitted:1}});
  assert.deepEqual(byId['c-draft'].activity,{'a-draft':{students_started:1,students_submitted:0}});
  assert.ok(!queries.some(sql=>/assignment_response_blobs/.test(sql)),'revisions should not query assignment_response_blobs');

  // 3. /teacher/activity supports all, ?active=1, ?published=1, and ?class_id=... without touching assignment_response_blobs
  queries.length=0;
  const allAct=await (await call('/teacher/activity',{},context)).json();
  assert.deepEqual(allAct.classes,{
    'c-active':{'a.1':{students_started:2,students_submitted:1}},
    'c-draft':{'a-draft':{students_started:1,students_submitted:0}},
    'c-inactive':{'a-old':{students_started:1,students_submitted:1}}
  });
  const activeAct=await (await call('/teacher/activity?active=1',{},context)).json();
  assert.deepEqual(activeAct.classes,{
    'c-active':{'a.1':{students_started:2,students_submitted:1}},
    'c-draft':{'a-draft':{students_started:1,students_submitted:0}}
  });
  const publishedAct=await (await call('/teacher/activity?published=1',{},context)).json();
  assert.deepEqual(publishedAct.classes,{
    'c-active':{'a.1':{students_started:2,students_submitted:1}},
    'c-inactive':{'a-old':{students_started:1,students_submitted:1}}
  });
  const activePublishedAct=await (await call('/teacher/activity?active=1&published=1',{},context)).json();
  assert.deepEqual(activePublishedAct.classes,{
    'c-active':{'a.1':{students_started:2,students_submitted:1}}
  });
  const singleAct=await (await call('/teacher/activity?class_id=c-active',{},context)).json();
  assert.deepEqual(singleAct,{
    class_id:'c-active',
    assignments:[{assignment_id:'a.1',students_started:2,students_submitted:1}]
  });
  assert.ok(!queries.some(sql=>/assignment_response_blobs/.test(sql)),'activity routes should not query assignment_response_blobs');

  // 4. Delete trigger decrements and removes empty class_assignment_activity row
  db.prepare(`DELETE FROM assignment_response_blobs WHERE class_id='c-draft' AND assignment_id='a-draft' AND student_id='s1'`).run();
  assert.equal(db.prepare('SELECT class_id FROM class_assignment_activity WHERE class_id=?').get('c-draft'),undefined);

  // 5. Re-running migration backfill SQL produces identical counts from scratch
  db.exec('DELETE FROM class_assignment_activity;');
  db.exec(m0133);
  const afterBackfill=await (await call('/teacher/activity',{},context)).json();
  assert.deepEqual(afterBackfill.classes,{
    'c-active':{'a.1':{students_started:2,students_submitted:1}},
    'c-inactive':{'a-old':{students_started:1,students_submitted:1}}
  });
});

test('student and teacher asset metadata queries use indexed UNION plans without full scans on assets or media_workflows',async t=>{
  const {db,d1,queries}=sqliteEnv(t);
  const context={...env,DB:d1};
  const studentUser={id:'student-1',email:'s1@example.edu',display_name:'Student One',onboarding_pending:0};

  // Seed teacher assets (committed, uncommitted workflow, archived) + student-owned asset + unrelated user asset
  db.prepare(`INSERT INTO assets(id,owner_id,filename,archive_deleted_at) VALUES('v-class','teacher','class.mp4',NULL)`).run();
  db.prepare(`INSERT INTO assets(id,owner_id,filename,archive_deleted_at) VALUES('v-uncommitted','teacher','pending.mp4',NULL)`).run();
  db.prepare(`INSERT INTO assets(id,owner_id,filename,archive_deleted_at) VALUES('v-deleted','teacher','old.mp4',999)`).run();
  db.prepare(`INSERT INTO assets(id,owner_id,filename,archive_deleted_at) VALUES('v-student','student-1','mine.mp4',NULL)`).run();
  db.prepare(`INSERT INTO assets(id,owner_id,filename,archive_deleted_at) VALUES('v-other','other-teacher','other.mp4',NULL)`).run();
  db.prepare(`INSERT INTO media_workflows(id,asset_id,status) VALUES('wf-1','v-uncommitted','uploading')`).run();
  db.prepare(`INSERT INTO media_workflows(id,asset_id,status) VALUES('wf-2','v-class','committed')`).run();

  const course=baseClass('c-media',{title:'Media Class',publication_state:'published',starts_at:PUB_START,ends_at:PUB_END});
  assert.equal((await call('/teacher/classes/c-media',await buildSaveRequest(course,{baseRevision:0,saveId:'s-media',extraAssetIds:['v-class','v-uncommitted','v-deleted']}),context)).status,200);
  db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-1','c-media','s1@example.edu','student-1',1000)`).run();

  // Verify student & teacher endpoints return exact authorized, committed, non-deleted assets
  queries.length=0;
  const studentRes=await call('/student/assets',{},context,studentUser);
  assert.equal(studentRes.status,200);
  assert.deepEqual((await studentRes.json()).assets.map(a=>a.id),['v-class','v-student']);
  const studentSql=queries.at(-1);

  queries.length=0;
  const teacherRes=await call('/teacher/assets',{},context);
  assert.equal(teacherRes.status,200);
  assert.deepEqual((await teacherRes.json()).assets.map(a=>a.id),['v-class']);
  const teacherSql=queries.at(-1);

  // Verify SQLite EXPLAIN QUERY PLAN performs zero full table scans on assets or media_workflows
  const studentPlan=db.prepare('EXPLAIN QUERY PLAN '+studentSql).all('student-1','student-1').map(r=>r.detail).join('\n');
  const teacherPlan=db.prepare('EXPLAIN QUERY PLAN '+teacherSql).all('teacher','teacher').map(r=>r.detail).join('\n');
  assert.doesNotMatch(studentPlan,/\bSCAN\s+(assets|media_workflows)\b/i,`Unexpected full scan in student assets plan:\n${studentPlan}`);
  assert.doesNotMatch(teacherPlan,/\bSCAN\s+(assets|media_workflows)\b/i,`Unexpected full scan in teacher assets plan:\n${teacherPlan}`);
  assert.match(studentPlan,/idx_media_workflows_uncommitted_asset/);
  assert.match(teacherPlan,/idx_media_workflows_uncommitted_asset/);
});


test('class asset set: unchanged saves skip reconciliation, diffs are atomic, and ownership invalidates the signature',async t=>{
  const {context,db,queries}=sqliteEnv(t);
  const course=baseClass('asset-set',{publication_state:'published',starts_at:PUB_START,ends_at:PUB_END});
  const ids=Array.from({length:100},(_,i)=>'video-'+i);
  const insert=db.prepare('INSERT INTO assets(id,owner_id) VALUES(?,?)');
  for(const id of [...ids,'replacement','later'])if(id!=='later')insert.run(id,'teacher');
  insert.run('foreign','other');
  db.prepare("INSERT INTO rich_text_attachments(id,owner_id) VALUES('attachment:one','teacher')").run();
  const refs=[...ids,'attachment:one'];
  const save=async (baseRevision,saveId,assetIds,overrides={})=>call('/teacher/classes/asset-set',
    await buildSaveRequest({...course,...overrides},{baseRevision,saveId,extraAssetIds:assetIds}),context);
  const links=()=>db.prepare("SELECT asset_id FROM media_references WHERE source_type='class' AND source_id='asset-set' ORDER BY asset_id").all().map(x=>x.asset_id);
  const head=()=>db.prepare("SELECT teacher_revision,student_revision,last_save_id,CASE WHEN asset_set_signature IS NOT NULL THEN lower(hex(asset_set_signature)) END AS asset_set_signature,asset_set_pending_ids,teacher_data,student_data FROM class_blobs WHERE class_id='asset-set'").get();
  const before=await save(0,'s1',refs);
  assert.equal(before.status,200);
  assert.deepEqual(links(),[...refs].sort());
  assert.equal(head().asset_set_signature,await classAssetSetDigest([...refs].sort()));
  assert.equal(head().asset_set_pending_ids,null);
  assert.equal(db.prepare("SELECT length(asset_set_signature) AS n FROM class_blobs WHERE class_id='asset-set'").get().n,32);

  // An attempted insert (including INSERT OR IGNORE) or deletion would abort.
  db.exec(`CREATE TRIGGER test_no_asset_insert BEFORE INSERT ON media_references BEGIN SELECT RAISE(ABORT,'unexpected asset insert'); END;
    CREATE TRIGGER test_no_asset_delete BEFORE DELETE ON media_references BEGIN SELECT RAISE(ABORT,'unexpected asset delete'); END;`);
  queries.length=0;
  assert.equal((await save(1,'s2',[...refs].reverse().concat(ids[0]),{title:'Renamed'})).status,200);
  assert.equal(head().teacher_revision,2);
  assert.ok(!queries.some(q=>/media_references|FROM assets|FROM rich_text_attachments/i.test(q)));
  db.exec('DROP TRIGGER test_no_asset_insert; DROP TRIGGER test_no_asset_delete;');

  // Fail the insert after the old association has been deleted: both the
  // document and the association deletion must roll back, including revisions.
  const snapshot=head(), oldLinks=links();
  const next=[...refs.slice(1),'replacement'];
  db.exec("CREATE TRIGGER test_asset_failure BEFORE INSERT ON media_references WHEN NEW.asset_id='replacement' BEGIN SELECT RAISE(ABORT,'simulated association failure'); END;");
  assert.equal((await save(2,'s3',next,{title:'Changed'})).status,503);
  assert.deepEqual(head(),snapshot);
  assert.deepEqual(links(),oldLinks);
  db.exec('DROP TRIGGER test_asset_failure;');
  assert.equal((await save(2,'s3',next,{title:'Changed'})).status,200);
  assert.deepEqual(links(),[...next].sort());
  assert.equal((await save(2,'stale',refs)).status,409);
  assert.equal((await save(2,'s3',next,{title:'Changed'})).status,200);
  assert.deepEqual(links(),[...next].sort());

  // Unverified requests are never cached as valid; later uploads can be linked.
  assert.equal((await save(3,'s4',[...next,'foreign','later'])).status,200);
  assert.equal(head().asset_set_signature,null);
  assert.deepEqual(links(),[...next].sort());
  insert.run('later','teacher');
  assert.equal((await save(4,'s5',[...next,'later'])).status,200);
  assert.ok(links().includes('later'));
  assert.ok(head().asset_set_signature);
  db.prepare("UPDATE assets SET owner_id='other' WHERE id='replacement'").run();
  assert.equal(head().asset_set_signature,null);
  assert.ok(!links().includes('replacement'));
  db.prepare("DELETE FROM rich_text_attachments WHERE id='attachment:one'").run();
  assert.ok(!links().includes('attachment:one'));
  assert.equal((await save(5,'s6',[...next,'later'])).status,200);
  assert.ok(!links().includes('replacement'));
  assert.ok(!links().includes('attachment:one'));
  assert.equal((await save(6,'s7',refs,{publication_state:'draft'})).status,200);
  assert.deepEqual(links(),[]);
  assert.equal(head().asset_set_signature,await classAssetSetDigest([]));
  assert.equal(head().asset_set_pending_ids,null);
});

test('class asset set: initial insert rolls back on association failure and pre-migration rows are lazily verified',async t=>{
  const {context,db}=sqliteEnv(t);
  db.prepare("INSERT INTO assets(id,owner_id) VALUES('owned','teacher')").run();
  const course=baseClass('new-asset-class',{publication_state:'published',starts_at:PUB_START,ends_at:PUB_END});
  const save=async (baseRevision,saveId)=>call('/teacher/classes/new-asset-class',
    await buildSaveRequest(course,{baseRevision,saveId,extraAssetIds:['owned']}),context);
  db.exec("CREATE TRIGGER test_asset_failure BEFORE INSERT ON media_references BEGIN SELECT RAISE(ABORT,'simulated failure'); END;");
  assert.equal((await save(0,'s1')).status,503);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM class_blobs WHERE class_id='new-asset-class'").get().n,0);
  db.exec('DROP TRIGGER test_asset_failure;');
  assert.equal((await save(0,'s1')).status,200);
  // Simulate a pre-migration row with an out-of-date index.
  db.prepare("UPDATE class_blobs SET asset_set_signature=NULL WHERE class_id='new-asset-class'").run();
  db.prepare("DELETE FROM media_references WHERE source_type='class' AND source_id='new-asset-class'").run();
  assert.equal((await save(1,'s2')).status,200);
  assert.equal(db.prepare("SELECT asset_id FROM media_references WHERE source_type='class' AND source_id='new-asset-class'").get().asset_id,'owned');
});

test('browser asset digest is checked before D1 and unsigned legacy saves still canonicalize',async t=>{
  const {context,db,queries}=sqliteEnv(t);
  const course=baseClass('signature',{publication_state:'published',starts_at:PUB_START,ends_at:PUB_END});
  db.prepare("INSERT INTO assets(id,owner_id) VALUES('a','teacher'),('b','teacher')").run();
  const opts={baseRevision:0,saveId:'s1',extraAssetIds:['b','a','a']};
  const signed=await buildSaveRequest(course,opts);
  assert.equal(signed.headers['X-Student-Assets-Signature'],await classAssetSetDigest(['a','b']));
  const tampered={...signed,headers:{...signed.headers,'X-Student-Assets-Signature':await classAssetSetDigest(['a'])}};
  queries.length=0;
  assert.equal((await call('/teacher/classes/signature',tampered,context)).status,400);
  assert.equal(queries.length,0);
  const unsorted=await buildSaveRequest(course,{...opts,signed:false});
  const badOrder={...unsorted,headers:{...unsorted.headers,'X-Student-Assets-Signature':signed.headers['X-Student-Assets-Signature']}};
  assert.equal((await call('/teacher/classes/signature',badOrder,context)).status,400);
  assert.equal(queries.length,0);
  assert.equal((await call('/teacher/classes/signature',signed,context)).status,200);
  const legacy=await buildSaveRequest({...course,title:'Legacy'},{...opts,baseRevision:1,saveId:'s2',signed:false});
  assert.equal((await call('/teacher/classes/signature',legacy,context)).status,200);
  assert.deepEqual(db.prepare("SELECT asset_id FROM media_references WHERE source_type='class' AND source_id='signature' ORDER BY asset_id").all().map(row=>row.asset_id),['a','b']);
  assert.equal(db.prepare("SELECT asset_set_pending_ids FROM class_blobs WHERE class_id='signature'").get().asset_set_pending_ids,null);
});


test('authoritative class saves reject out-of-parent scheduled dates without relying on browser validation',async t=>{
  const {d1,db}=sqliteEnv(t);
  const course=baseClass('schedule-invalid',{starts_at:1000,ends_at:5000,units:[{id:'unit',title:'Unit',starts_at:null,ends_at:null,items:[{id:'assignment',type:'assignment',title:'Too late',starts_at:2000,ends_at:6000,grace_days:0}]}]});
  await assert.rejects(()=>saveTeacherClass(d1,'teacher',course.id,{base_revision:0,save_id:'invalid-schedule',active:1,teacher_data:new Uint8Array(gzipSync(JSON.stringify(course)))}),error=>error.code==='INVALID_SCHEDULE');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM class_blobs WHERE class_id=?').get(course.id).n,0);
});

// The browser's active header is a hint, not an authoritative clock.
test('Worker calculates active class state from its own time despite client clock skew',async t=>{
  const {d1,db}=sqliteEnv(t);
  const start=Date.UTC(2027,0,1,12),end=Date.UTC(2027,0,10,17);
  for(const [id,clientActive,serverNow,expected] of [
    ['clock-behind',1,end+1,0],['clock-ahead',0,end-1,1]
  ]){
    const course=baseClass(id,{publication_state:'published',starts_at:start,ends_at:end});
    const result=await saveTeacherClass(d1,'teacher',id,{base_revision:0,save_id:'save-'+id,active:clientActive,teacher_data:new Uint8Array(gzipSync(JSON.stringify(course)))},serverNow);
    assert.equal(result.active,expected);
    assert.equal(db.prepare('SELECT active FROM class_blobs WHERE class_id=?').get(id).active,expected);
  }
});
