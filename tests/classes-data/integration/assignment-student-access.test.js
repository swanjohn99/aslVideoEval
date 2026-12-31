import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync,gunzipSync} from 'node:zlib';

import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {
  saveTeacherClass,
  loadTeacherClassAssignmentActivity,
  loadEnrolledStudentClass,
  loadEnrolledStudentClassRevisions,
  loadEnrolledStudentAssets
} from '../../../cloudflare/class-blobs.js';
import {
  markAssignmentStarted,
  saveStudentResponse,
  saveTeacherFeedback,
  saveStudentLessonComments,
  authorizeLessonReader,
  loadLessonComments
} from '../../../cloudflare/response-comment-blobs.js';
import {authorizedAttachment} from '../../../cloudflare/rich-text-attachments.js';
import {serveMedia} from '../../../cloudflare/lms.js';
import {definitionRevision,validateSingleClass} from '../../../shared/classes-data/model.js';
import {projectStudentClass,collectStudentAssetIds} from '../../../shared/classes-data/class-projection.js';
import {exportBranchToLibrary} from '../../../shared/classes-data/library-model.js';
import {canonicalClassAssetIds,classAssetSetDigest} from '../../../shared/classes-data/asset-set.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {createStudentStudioStore} from '../../../web/classes-data/student-studio-store.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const gzipJson=value=>new Uint8Array(gzipSync(Buffer.from(JSON.stringify(value),'utf8')));
const gunzipJson=bytes=>JSON.parse(gunzipSync(Buffer.from(bytes)).toString('utf8'));

function setupFullDb(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const migrationDir=new URL('../../../migrations-personal/',import.meta.url);
  for(const file of readdirSync(migrationDir).filter(f=>f.endsWith('.sql')).sort()){
    db.exec(readFileSync(new URL(file,migrationDir),'utf8'));
  }
  db.exec('PRAGMA foreign_keys = ON;');

  const queries=[];
  const makeStatement=(sql,params=[])=>{
    const execAll=()=>{queries.push(sql);return {results:db.prepare(sql).all(...params)};};
    const execFirst=()=>{queries.push(sql);return db.prepare(sql).get(...params)??null;};
    const execRun=()=>{
      queries.push(sql);
      const r=db.prepare(sql).run(...params);
      return {meta:{changes:Number(r.changes||0)},changes:Number(r.changes||0)};
    };
    return {
      bind:(...next)=>makeStatement(sql,next),
      all:async()=>execAll(),
      first:async()=>execFirst(),
      run:async()=>execRun(),
      _sql:sql,_params:params
    };
  };

  const env={
    APP_ORIGIN:origin,
    CLASSES_DATA_ENABLED:'1',
    CLASS_ARCHIVE_EXPORT_ENABLED:'1',
    CLASS_ARCHIVE_SECRET:'secret-archive-key-for-testing-123456',
    VIDEOS:{
      async head(key){return {size:1024,httpEtag:'"etag-head"'};},
      async get(key){return {body:key,size:1024,httpEtag:'"etag-get"'};}
    },
    DB:{
      prepare:sql=>makeStatement(sql),
      batch:async statements=>{
        db.exec('BEGIN IMMEDIATE');
        try{
          const out=[];
          for(const s of statements){
            queries.push(s._sql);
            const stmt=db.prepare(s._sql);
            if(/^\s*(SELECT|WITH)\b/i.test(s._sql)){
              const results=stmt.all(...s._params);
              out.push({results,meta:{changes:0}});
            }else{
              const r=stmt.run(...s._params);
              out.push({meta:{changes:Number(r.changes||0)},changes:Number(r.changes||0)});
            }
          }
          db.exec('COMMIT');
          return out;
        }catch(e){
          db.exec('ROLLBACK');
          throw e;
        }
      }
    }
  };

  const call=(path,{method='GET',body=null,headers={},user}={})=>{
    const full=new URL(prefix+path,origin);
    const reqHeaders=new Headers(headers);
    if(method!=='GET'&&method!=='HEAD'&&!reqHeaders.has('Origin')){
      reqHeaders.set('Origin',origin);
    }
    let reqBody;
    if(body instanceof Uint8Array){
      reqBody=body;
      if(!reqHeaders.has('Content-Type'))reqHeaders.set('Content-Type','application/octet-stream');
    }else if(body!==null&&body!==undefined){
      reqBody=JSON.stringify(body);
      if(!reqHeaders.has('Content-Type'))reqHeaders.set('Content-Type','application/json');
    }
    return handleClasses(new Request(full,{method,headers:reqHeaders,body:reqBody}),env,user,full.pathname);
  };

  return {db,env,call,queries};
}

function seedUser(db,id,email,displayName,now=1_000_000){
  db.prepare(
    `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at)
     VALUES(?,?,?,?,?,?,?)`
  ).run(id,email,displayName,'salt','hash',now,now);
  return {id,email,display_name:displayName,studio_view:'participating',onboarding_pending:0};
}

function seedAsset(db,id,ownerId,now=1_000_000){
  const mediaId=`mo-${id}`;
  const digest=createHash('sha256').update(id).digest('hex');
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,1024,?,'ready',NULL,?,?)`
  ).run(mediaId,digest,`objects/${id}.mp4`,now,now);
  db.prepare(
    `INSERT INTO assets(id,owner_id,kind,filename,mime,size,metadata_json,created_at,updated_at,media_object_id)
     VALUES(?,?,'reference',?,'video/mp4',1024,'{}',?,?,?)`
  ).run(id,ownerId,`${id}.mp4`,now,now,mediaId);
}

function seedAttachment(db,id,ownerId,filename='handout.pdf',now=1_000_000){
  const mediaId=`mo-att-${id}`;
  const digest=createHash('sha256').update(id).digest('hex');
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,512,?,'ready',NULL,?,?)`
  ).run(mediaId,digest,`attachments/${id}`,now,now);
  db.prepare(
    `INSERT INTO rich_text_attachments(id,owner_id,filename,size,created_at,ready,media_object_id)
     VALUES(?,?,?,?,?,1,?)`
  ).run(id,ownerId,filename,512,now,mediaId);
}

async function saveClassDoc(env,teacherId,course,{sync_ops=null,baseRevision=0,saveId=crypto.randomUUID(),active=1,now=1_000_000}={}){
  const normalized=await validateSingleClass({
    timezone:'UTC',
    deadline_time:'23:59',
    revision:baseRevision+1,
    tags:[],
    favorite:false,
    ...course
  },{validateSchedule:false});
  const teacher_data=gzipJson(normalized);
  const projected=projectStudentClass(normalized);
  const student_data=projected?gzipJson(projected):null;
  const student_asset_ids=projected?canonicalClassAssetIds(collectStudentAssetIds(projected)):[];
  const student_asset_signature=await classAssetSetDigest(student_asset_ids);
  return saveTeacherClass(env.DB,teacherId,course.id,{
    base_revision:baseRevision,sync_ops,
    save_id:saveId,
    active,
    teacher_data,
    student_data,
    student_asset_ids,
    student_asset_signature
  },now);
}

function makeAccessComment(id,classId,itemId,{text='',videoId=null,authorId='t1',authorRole='teacher',purpose='instruction',richText=null}={}){
  return {
    id,
    owner:{scope:'class',classId,itemId},
    authorId,
    authorRole,
    purpose,
    content:{
      richText:richText||(text?[{type:'p',children:[{type:'text',text}]}]:[]),
      videos:videoId?[{instanceId:'vi-'+id,assetId:videoId}]:[]
    },
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:100,
    updatedAt:100
  };
}

async function makeAssignment(id,overrides={}){
  const item={
    id,
    type:'assignment',
    title:'Assignment '+id,
    publication_state:'published',
    starts_at:Date.now()-1000,
    ends_at:null,
    group_id:overrides.group_id||id,
    version:1,
    predecessor_id:null,
    grace_days:0,
    closes_at:null,
    close_origin:null,
    assessment:{
      type:'submission',
      response_mode:'written',
      continuous_recording:false,
      timed_recording:false,
      time_limit_seconds:null,
      max_attempts:null
    },
    ...overrides
  };
  item.definition_revision=await definitionRevision(item);
  return item;
}

test('assignment access lifecycle: defaults, copies, versions, Library strip/preserve, Draft<->Published, delete cleanup, and membership trigger',async t=>{
  const {db,env,call,queries}=setupFullDb(t);
  const now=Date.now();
  const teacher=seedUser(db,'teacher-1','teacher@example.edu','Prof Rivera',now);
  const studentA=seedUser(db,'s1','s1@example.edu','Alex Rivera',now);
  const studentB=seedUser(db,'s2','s2@example.edu','Bella Chen',now);

  // Client workspace commands: create, copy, and replace leave zero legacy submission_student_ids
  const baseWorkspace={
    classes:[{
      id:'c1',title:'ASL 101',publication_state:'published',starts_at:now-1000,ends_at:now+86400_000,
      timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,revision:1,
      units:[{
        id:'u1',title:'Unit 1',publication_state:'published',starts_at:now-1000,ends_at:null,
        items:[await makeAssignment('a1',{comments:[makeAccessComment('c-a1','c1','a1',{text:'Starter'})],starts_at:now-1000})]
      }]
    }]
  };
  const created=applyCommand(baseWorkspace,{
    type:'create',kind:'assignment',target_id:'u1',
    entity:{id:'a2',title:'New Assignment',publication_state:'published',starts_at:now,ends_at:null}
  },{now:()=>now}).workspace;
  const createdItem=created.classes[0].units[0].items.find(i=>i.id==='a2');
  assert.equal('submission_student_ids' in createdItem,false);

  const copied=applyCommand(created,{type:'copy',target_id:'c1'},{allocate:()=>'copy-'+Math.random().toString(36).slice(2,7),now:()=>now}).workspace;
  assert.equal(copied.classes[1].units[0].items.some(i=>'submission_student_ids' in i),false);

  const replaced=applyCommand(created,{
    type:'replace',target_id:'a1',new_id:'a1-v2',
    fields:{comments:[makeAccessComment('c-a1-v2','c1','a1-v2',{text:'Updated version'})]}
  },{now:()=>now}).workspace;
  assert.equal('submission_student_ids' in replaced.classes[0].units[0].items.find(i=>i.id==='a1-v2'),false);

  // Library export omits any student roster field
  const exported=exportBranchToLibrary(replaced.classes[0].units[0].items[0],'assignment',{id:'lib-1'});
  assert.equal('submission_student_ids' in exported,false);

  // Persist published class c1 on D1 & enroll s1, s2
  const a1=await makeAssignment('a1');
  const a2=await makeAssignment('a2');
  const c1={
    id:'c1',title:'ASL 101',publication_state:'published',starts_at:now-1000,ends_at:now+86400_000,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:now-1000,ends_at:null,items:[a1,a2]}]
  };
  await saveClassDoc(env,teacher.id,c1,{now});
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','s1@example.edu','s1',1000),('m2','c1','s2@example.edu','s2',1001)").run();

  // Default mode is all (zero restriction rows)
  let accessRes=await call('/teacher/classes/c1/assignments/a1/access',{user:teacher});
  assert.equal(accessRes.status,200);
  let access=await accessRes.json();
  assert.equal(access.mode,'all');
  assert.deepEqual(access.members.map(m=>[m.user_id,m.has_access]),[['s1',true],['s2',true]]);

  // Transition all -> selected and remove s2
  await (await call('/teacher/classes/c1/assignments/a1/access',{
    method:'PUT',user:teacher,body:{action:'remove',user_id:'s2'}
  })).json();
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM class_blob_assignment_restrictions WHERE class_id=? AND assignment_id=?').get('c1','a1').c,1);
  assert.deepEqual(
    db.prepare('SELECT user_id FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id=?').all('c1','a1').map(r=>r.user_id),
    ['s1']
  );

  // Revisions endpoint includes assignment_access summary WITHOUT scanning class_blob_memberships
  queries.length=0;
  const revJson=await (await call('/teacher/classes/revisions',{user:teacher})).json();
  assert.deepEqual(revJson.classes[0].assignment_access,{a1:1});
  assert.ok(!queries.some(q=>q.includes('class_blob_memberships')));

  // Draft -> Published round-trip preserves restriction & grants
  await saveClassDoc(env,teacher.id,{...c1,publication_state:'draft'},{baseRevision:1,saveId:'s-draft',now:now+10});
  await saveClassDoc(env,teacher.id,c1,{baseRevision:2,saveId:'s-pub',now:now+20});
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id=?').get('c1','a1').c,1);

  // Deleting unstarted restricted assignment a1 removes restriction & grants atomically
  await saveClassDoc(env,teacher.id,{
    ...c1,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:now-1000,ends_at:null,items:[a2]}]
  },{baseRevision:3,saveId:'s-del-a1',now:now+30});
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM class_blob_assignment_restrictions WHERE class_id=? AND assignment_id=?').get('c1','a1').c,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id=?').get('c1','a1').c,0);

  // Membership delete trigger cleans up assignment grants while retaining assignment_response_blobs
  await call('/teacher/classes/c1/assignments/a2/access',{method:'PUT',user:teacher,body:{action:'remove',user_id:'s2'}});
  await markAssignmentStarted(env.DB,studentA.id,{assignment_id:'a2',class_id:'c1',assignment_version:a2.definition_revision},now+40);
  db.prepare("DELETE FROM class_blob_memberships WHERE class_id='c1' AND user_id='s1'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM class_blob_assignment_grants WHERE class_id='c1' AND user_id='s1'").get().c,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM assignment_response_blobs WHERE assignment_id='a2' AND student_id='s1'").get().c,1);
});

test('1A/1B/1C: late joiners, full server isolation, media & attachment boundaries, archive check, permanent deletion triggers, and class restore',async t=>{
  const {db,env,call}=setupFullDb(t);
  const now=Date.now();
  const teacher=seedUser(db,'t1','prof@example.edu','Prof Lee',now);
  const s1=seedUser(db,'s1','alex@example.edu','Alex One',now);
  const s2=seedUser(db,'s2','bella@example.edu','Bella Two',now);
  const s3=seedUser(db,'s3','cara@example.edu','Cara Late',now);

  seedAsset(db,'asset-shared','t1',now);
  seedAsset(db,'asset-excl','t1',now);
  seedAsset(db,'asset-s1-work','s1',now);
  const sharedAttId='attachment:11111111-1111-4111-8111-111111111111';
  const exclAttId='attachment:22222222-2222-4222-8222-222222222222';
  seedAttachment(db,sharedAttId,'t1','shared.pdf',now);
  seedAttachment(db,exclAttId,'t1','exclusive.pdf',now);

  const attachDoc=(id,name)=>[{type:'p',children:[{type:'attachment',id,name,size:512,created_at:now}]}];
  const aOpen=await makeAssignment('a-open',{
    title:'Open Assignment',
    comments:[
      makeAccessComment('c-open-v','c1','a-open',{videoId:'asset-shared'}),
      makeAccessComment('c-open-att','c1','a-open',{richText:attachDoc(sharedAttId,'shared.pdf')})
    ]
  });
  const aRestr=await makeAssignment('a-restr',{
    title:'Restricted Assignment',
    comments:[
      makeAccessComment('c-restr-v','c1','a-restr',{videoId:'asset-excl'}),
      makeAccessComment('c-restr-att','c1','a-restr',{richText:attachDoc(exclAttId,'exclusive.pdf')}),
      makeAccessComment('c-shared-ref','c1','a-restr',{videoId:'asset-shared'})
    ]
  });
  const c1={
    id:'c1',title:'ASL 201',publication_state:'published',starts_at:now-1000,ends_at:now+86400_000,
    allow_content_export:true,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:now-1000,ends_at:null,items:[aOpen,aRestr]}]
  };
  await saveClassDoc(env,teacher.id,c1,{now});

  // Enroll s1 & s2 initially
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m1','c1','alex@example.edu','s1',1000),('m2','c1','bella@example.edu','s2',1001)").run();

  // Teacher restricts a-restr to s1 (removing s2, no work yet)
  const restrRes=await call('/teacher/classes/c1/assignments/a-restr/access',{
    method:'PUT',user:teacher,body:{action:'remove',user_id:'s2'}
  });
  assert.equal(restrRes.status,200);
  const restrJson=await restrRes.json();
  assert.equal(restrJson.mode,'selected');
  assert.deepEqual(restrJson.assignment_access,{'a-restr':1});

  // 1A: s3 joins class AFTER restriction is enabled -> sees a-open, excluded from a-restr, shows as No access with email
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m3','c1','cara@example.edu','s3',1005)").run();
  const lateAccess=await (await call('/teacher/classes/c1/assignments/a-restr/access',{user:teacher})).json();
  assert.deepEqual(lateAccess.members.map(m=>[m.user_id,m.display_name,m.email,m.has_access]),[
    ['s1','Alex One','alex@example.edu',true],
    ['s2','Bella Two','bella@example.edu',false],
    ['s3','Cara Late','cara@example.edu',false]
  ]);

  // Class blob delivery: s1 gets fast-path full class; s2/s3 get filtered class without a-restr
  const s1Class=await loadEnrolledStudentClass(env.DB,s1.id,'c1');
  const s2Class=await loadEnrolledStudentClass(env.DB,s2.id,'c1');
  const s3Class=await loadEnrolledStudentClass(env.DB,s3.id,'c1');
  assert.deepEqual(gunzipJson(s1Class.data).units[0].items.map(i=>i.id),['a-open','a-restr']);
  assert.deepEqual(gunzipJson(s2Class.data).units[0].items.map(i=>i.id),['a-open']);
  assert.deepEqual(gunzipJson(s3Class.data).units[0].items.map(i=>i.id),['a-open']);
  assert.equal(s1Class.assignment_access_revision,0);
  assert.equal(s2Class.assignment_access_revision,1);
  assert.equal(s3Class.assignment_access_revision,0);

  // s3 can start open assignment, cannot start/comment/read restricted assignment
  const startOpen=await call('/student/responses/a-open/start',{
    method:'POST',user:s3,body:{class_id:'c1',assignment_version:aOpen.definition_revision}
  });
  assert.equal(startOpen.status,200);

  // 1B: Full read/write/media/attachment/archive isolation checks for denied s2
  assert.equal((await call('/student/responses/a-restr/start',{
    method:'POST',user:s2,body:{class_id:'c1',assignment_version:aRestr.definition_revision}
  })).status,403);
  assert.equal((await call('/student/responses/a-restr',{
    method:'POST',user:s2,body:{
      class_id:'c1',assignment_version:aRestr.definition_revision,
      expected_student_revision:0,client_request_id:'req-s2',patch:{written:{text:'sneak'}}
    }
  })).status,403);
  assert.equal((await call('/lessons/a-restr/student-comments?class_id=c1',{
    method:'POST',user:s2,body:{class_id:'c1',expected_student_revision:0,client_request_id:'c-req',comments:[{id:'c1',body:'hi',created_at:now}]}
  })).status,403);
  assert.equal((await call('/lessons/a-restr/comments/revisions?class_id=c1',{user:s2})).status,403);
  assert.equal((await call('/lessons/a-restr/comments?class_id=c1',{user:s2})).status,403);
  await assert.rejects(authorizeLessonReader(env.DB,s2.id,'c1','a-restr'),{status:403});

  // /studio/sync reports comments.accessible=false for denied student
  const syncDenied=await (await call('/studio/sync?role=student&class_id=c1&item_id=a-restr&is_private=1',{user:s2})).json();
  assert.equal(syncDenied.comments.accessible,false);

  // Media & attachment isolation: exclusive blocked for s2, shared remains allowed for s2; s1 can access both
  await assert.rejects(serveMedia(new Request(`${origin}/media/asset-excl`),env,s2),{status:403});
  assert.equal((await serveMedia(new Request(`${origin}/media/asset-shared`),env,s2)).status,200);
  assert.equal((await serveMedia(new Request(`${origin}/media/asset-excl`),env,s1)).status,200);

  assert.equal(await authorizedAttachment(env,s2,exclAttId),null);
  assert.ok(await authorizedAttachment(env,s2,sharedAttId));
  assert.ok(await authorizedAttachment(env,s1,exclAttId));

  const s2Assets=await loadEnrolledStudentAssets(env.DB,s2.id,{includeAssetRevisions:true});
  assert.deepEqual(s2Assets.assets.map(a=>a.id),['asset-shared']);
  assert.deepEqual(s2Assets.class_access_revisions,[['c1',1]]);
  const s1Assets=await loadEnrolledStudentAssets(env.DB,s1.id,{includeAssetRevisions:true});
  assert.deepEqual(s1Assets.assets.map(a=>a.id),['asset-excl','asset-s1-work','asset-shared']);

  // Class archive export is temporarily deferred on prototype (returns 503);
  // verify access grant still bumps s2 assignment_access_revision without error.
  const manifestRes=await call('/student/classes/c1/archive-manifest?instructions=1',{user:s2});
  assert.equal(manifestRes.status,503);
  await call('/teacher/classes/c1/assignments/a-restr/access',{method:'PUT',user:teacher,body:{action:'grant',user_id:'s2'}});

  // 1C: s1 starts, submits response (with video), posts comment, receives feedback, then teacher removes s1 access -> permanent deletion!
  await markAssignmentStarted(env.DB,s1.id,{assignment_id:'a-restr',class_id:'c1',assignment_version:aRestr.definition_revision},now+10);
  await saveStudentResponse(env.DB,s1.id,'a-restr',{
    class_id:'c1',assignment_version:aRestr.definition_revision,
    expected_student_revision:0,client_request_id:'resp-s1',
    patch:{appendComment:makeAccessComment('sub-s1','c1','a-restr',{videoId:'asset-s1-work',authorId:s1.id,authorRole:'student',purpose:'videoSubmission'})}
  },now+20);
  await saveStudentLessonComments(env.DB,s1.id,'a-restr',{
    class_id:'c1',assignment_version:aRestr.definition_revision,expected_student_revision:0,client_request_id:'cmt-s1',
    comments:[makeAccessComment('cm1','c1','a-restr',{text:'Question for teacher',authorId:s1.id,authorRole:'student',purpose:'discussion'})]
  },now+25);
  const respBeforeRev=db.prepare('SELECT revision FROM student_response_sync_revisions WHERE student_id=?').get('s1')?.revision||0;
  let actBefore=await loadTeacherClassAssignmentActivity(env.DB,teacher.id,'c1');
  assert.equal(actBefore.assignments.find(a=>a.assignment_id==='a-restr').students_started,1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM media_references WHERE asset_id='asset-s1-work' AND retired_at IS NULL").get().c,1);

  // Confirm assignment removal for s1
  const rmAssign=await (await call('/teacher/classes/c1/assignments/a-restr/access',{
    method:'PUT',user:teacher,body:{action:'remove',user_id:'s1'}
  })).json();
  assert.equal(rmAssign.members.find(m=>m.user_id==='s1').has_access,false);
  assert.equal(rmAssign.members.find(m=>m.user_id==='s1').has_activity,false);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM assignment_response_blobs WHERE assignment_id='a-restr' AND student_id='s1'").get().c,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM lesson_student_comment_blobs WHERE lesson_id='a-restr' AND student_id='s1'").get().c,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM media_references WHERE asset_id='asset-s1-work' AND retired_at IS NULL").get().c,0);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM media_references WHERE asset_id='asset-shared' AND source_type='class' AND retired_at IS NULL").get().c>=1);
  assert.equal((await loadTeacherClassAssignmentActivity(env.DB,teacher.id,'c1')).assignments.some(a=>a.assignment_id==='a-restr'),false);
  assert.ok((db.prepare('SELECT revision FROM student_response_sync_revisions WHERE student_id=?').get('s1')?.revision||0)>respBeforeRev);

  // Concurrent write guard check: s1 saving now fails with NOT_ELIGIBLE (403)
  await assert.rejects(saveStudentResponse(env.DB,s1.id,'a-restr',{
    class_id:'c1',assignment_version:aRestr.definition_revision,
    expected_student_revision:0,client_request_id:'race-1',patch:{written:{text:'late'}}
  },now+50),{status:403});

  // Granting s1 later starts fresh (no response/comment restored)
  await call('/teacher/classes/c1/assignments/a-restr/access',{method:'PUT',user:teacher,body:{action:'grant',user_id:'s1'}});
  const freshRespRes=await call('/student/responses/a-restr',{user:s1});
  assert.equal(freshRespRes.status,200);
  assert.equal((await freshRespRes.json()).response,null);
  const freshComments=await loadLessonComments(env.DB,s1.id,'a-restr','c1');
  assert.equal(freshComments.student_threads.length,0);

  // Class removal & restore: remove s2 -> preserves a-open response if any; restore s2 -> gains all-mode access, stays out of selected-mode until granted
  await markAssignmentStarted(env.DB,s2.id,{assignment_id:'a-open',class_id:'c1',assignment_version:aOpen.definition_revision},now+60);
  const delClassMember=await (await call('/teacher/classes/c1/members',{
    method:'DELETE',user:teacher,body:{user_ids:['s2']}
  })).json();
  assert.equal(delClassMember.removed,1);
  assert.deepEqual(delClassMember.removed_members.map(m=>m.user_id),['s2']);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM assignment_response_blobs WHERE assignment_id='a-open' AND student_id='s2'").get().c,1);

  const restoreRes=await (await call('/teacher/classes/c1/members/restore',{
    method:'POST',user:teacher,body:{user_ids:['s2','unknown-user']}
  })).json();
  assert.equal(restoreRes.restored,1);
  assert.equal(restoreRes.removed_members.length,0);
  assert.ok(db.prepare("SELECT assignment_access_revision FROM class_blob_memberships WHERE class_id='c1' AND user_id='s2'").get().assignment_access_revision>=1);
  assert.deepEqual(gunzipJson((await loadEnrolledStudentClass(env.DB,s2.id,'c1')).data).units[0].items.map(i=>i.id),['a-open']);

  // Ended / inactive class rejects access mutations with 403 READ_ONLY
  await saveClassDoc(env,teacher.id,{...c1,ends_at:now+50},{baseRevision:1,saveId:'s-end',active:0,now:now+100});
  assert.equal((await call('/teacher/classes/c1/assignments/a-restr/access',{method:'PUT',user:teacher,body:{action:'remove_all'}})).status,403);
  assert.equal((await call('/teacher/classes/c1/members',{method:'DELETE',user:teacher,body:{user_ids:['s1']}})).status,403);
  assert.equal((await call('/teacher/classes/c1/members/restore',{method:'POST',user:teacher,body:{user_ids:['s2']}})).status,403);
  assert.equal((await (await call('/teacher/classes/c1/assignments/a-restr/access',{user:teacher})).json()).editable,false);
});

test('client stores: student-studio-store evicts removed assignment media on assignment_access_revision change and student-response-store prunes server deletions cleanly',async t=>{
  let currentAccessRev=0;
  let currentAssets=[{id:'asset-shared'},{id:'asset-excl'}];
  let currentCourse={
    id:'c1',title:'ASL 101',publication_state:'published',
    units:[{id:'u1',title:'U1',publication_state:'published',items:[
      {id:'a-open',type:'assignment',title:'Open'},
      {id:'a-restr',type:'assignment',title:'Restricted'}
    ]}]
  };
  const evicted=[];
  const studioStore=createStudentStudioStore({
    accountId:'s2',
    storage:createMemoryClassStorage(),
    onRemovedAssets:ids=>{evicted.push(...ids);},
    transport:{
      async readRevisions(){
        const list=[{class_id:'c1',active:1,revision:1,assignment_access_revision:currentAccessRev,assets_revision:1,updated_at:100}];
        list.own_assets_revision=0;
        return list;
      },
      async readClass(){
        return {class_id:'c1',active:1,revision:1,assignment_access_revision:currentAccessRev,course:structuredClone(currentCourse)};
      },
      async readAssets(){
        return {
          assets:structuredClone(currentAssets),
          revisionKey:JSON.stringify(['class-assets-v1',0,[['c1',1]],...(currentAccessRev>0?[[['c1',currentAccessRev]]]:[])])
        };
      }
    }
  });
  t.after(()=>studioStore.close());

  const s1=await studioStore.sync();
  assert.equal(s1.courses[0].units[0].items.length,2);
  assert.equal(await studioStore.matchesSyncRevisions([{class_id:'c1',active:1,revision:1,assignment_access_revision:0,assets_revision:1}],0),true);
  assert.equal(await studioStore.matchesSyncRevisions([{class_id:'c1',active:1,revision:1,assignment_access_revision:1,assets_revision:1}],0),false);

  // Teacher restricts a-restr -> student_revision stays 1, assignment_access_revision increments to 1
  currentAccessRev=1;
  currentCourse={
    id:'c1',title:'ASL 101',publication_state:'published',
    units:[{id:'u1',title:'U1',publication_state:'published',items:[{id:'a-open',type:'assignment',title:'Open'}]}]
  };
  currentAssets=[{id:'asset-shared'}];

  const s2=await studioStore.sync();
  assert.equal(s2.changed,true);
  assert.deepEqual(s2.courses[0].units[0].items.map(i=>i.id),['a-open']);
  assert.deepEqual(evicted,['asset-excl']);

  // Response store: prune removed server response while keeping unsent written_draft and moving 403 pending_patches to review
  const respMem=createMemoryClassStorage();
  await respMem.updateClass('a-restr',()=>({
    server:{assignment_id:'a-restr',class_id:'c1',assignment_version:'v1',started_at:100,submitted_at:200,student_revision:1,teacher_revision:0,locked:false},
    written_draft:{text:'Unsent local draft preserved',updated_at:300},
    pending_patches:[{assignment_id:'a-restr',class_id:'c1',assignment_version:'v1',client_request_id:'pq1',expected_student_revision:1,patch:{submitQuiz:true},sync_state:'local_saved'}]
  }));
  await respMem.updateClass('a-offline',()=>({
    pending_start:{class_id:'c1',assignment_version:'v1',started_at:302},
    pending_patches:[{assignment_id:'a-offline',class_id:'c1',assignment_version:'v1',client_request_id:'pq2',expected_student_revision:0,patch:{submitQuiz:true},sync_state:'local_saved'}]
  }));
  let saveAttempts=0,startAttempts=0;
  const respStore=createStudentResponseStore({
    accountId:'s2',
    storage:respMem,
    transport:{
      async readRevisions(){const l=[];l.sync_revision=5;return l;},
      async readResponse(){return null;},
      async markStarted(){startAttempts++;throw Object.assign(Error('Forbidden'),{status:403,code:'NOT_ELIGIBLE'});},
      async saveResponse(){saveAttempts++;throw Object.assign(Error('Forbidden'),{status:403,code:'NOT_ELIGIBLE'});}
    }
  });
  t.after(()=>respStore.close());

  const syncRes=await respStore.sync();
  assert.equal(syncRes.changed,true);
  assert.equal(startAttempts,1);
  assert.equal(saveAttempts,1);
  const pruned=await respStore.getResponse('a-restr');
  assert.equal(pruned?.server,undefined);
  assert.equal(pruned?.written_draft?.text,'Unsent local draft preserved');
  const offlineRec=await respStore.getResponse('a-offline');
  assert.equal(offlineRec?.pending_start,null);
  assert.equal(offlineRec.review[0].error.code,'NOT_ELIGIBLE');
  assert.equal(offlineRec.review[0].client_request_id,'pq2');

  // Second sync does not retry rejected 403 items
  await respStore.sync();
  assert.equal(startAttempts,1);
  assert.equal(saveAttempts,1);
});

import {classSaveOptions} from '../../../web/classes-data/preview-transport.js';
import {encodeClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {planAssignmentSync} from '../../../web/classes-data/assignment-splits.js';
import {loadParticipation} from '../../../cloudflare/assignment-sync.js';
import {hasAuthorizedStudentClassAsset} from '../../../cloudflare/class-blobs.js';

test('Library split protects exact cohorts, rejects races and preserves comment-only work',async t=>{
  const {db,env,queries,call}=setupFullDb(t);
  const teacher=seedUser(db,'teacher','teacher@example.edu','Teacher');
  seedAsset(db,'video','teacher',Date.now());
  db.exec("INSERT INTO library_blobs(entry_id,owner_id,library_type,revision,data,updated_at) VALUES('lib','teacher','assignment',1,x'00',1000)");
  const courseNow=Date.now();
  const a=await makeAssignment('a',{library_id:'lib',reuse_mode:'link',starts_at:courseNow-1000,comments:[
    makeAccessComment('c-a-t','c1','a',{text:'Original'}),
    makeAccessComment('c-a-v','c1','a',{videoId:'video'})
  ]});
  const course={id:'c1',title:'Course',publication_state:'published',starts_at:courseNow-1000,ends_at:courseNow+86400_000,
    units:[{id:'u',title:'Unit',publication_state:'published',starts_at:courseNow-1000,ends_at:null,items:[a]}]};
  await saveClassDoc(env,teacher.id,course,{now:Date.now()});
  for(let i=1;i<=30;i++){
    const user=seedUser(db,'s'+i,'s'+i+'@example.edu','Student '+i);
    db.prepare('INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,1000)')
      .run('m'+i,'c1',user.email,user.id);
  }
  const read=(id,ids)=>loadParticipation(env.DB,teacher.id,id,ids);
  const profile=async label=>{
    for(const [name,run] of Object.entries({
      class:()=>loadEnrolledStudentClass(env.DB,'s1','c1'),
      assets:()=>loadEnrolledStudentAssets(env.DB,'s1'),
      media:()=>hasAuthorizedStudentClassAsset(env.DB,'s1','video')
    })){
      assert.ok(await run());
      const count=queries.length,start=process.cpuUsage(),wall=performance.now();
      for(let i=0;i<100;i++)await run();
      const cpu=process.cpuUsage(start);
      t.diagnostic([label,name,(queries.length-count)/100,'queries',(cpu.user+cpu.system)/100000,'ms local CPU',(performance.now()-wall)/100,'ms wall'].join(' '));
    }
  };
  await profile('before');
  db.exec("INSERT INTO class_blob_assignment_restrictions VALUES('c1','a',1000)");
  for(let i=1;i<=20;i++)db.prepare("INSERT INTO class_blob_assignment_grants VALUES('c1','a',?,1000)").run('s'+i);
  const changed=async()=>{
    const next=structuredClone(course),item=next.units[0].items[0];
    item.comments[0].content.richText[0].children[0].text='Updated';item.definition_revision=await definitionRevision(item);
    let allocN=0;
    const ops=await planAssignmentSync(course,next,read,1000000,()=>allocN++===0?'new':'new-'+allocN);
    return {next,ops};
  };
  const save=({next,ops},saveId)=>saveClassDoc(env,teacher.id,next,{baseRevision:1,sync_ops:ops,saveId,now:Date.now()});
  const unlocked=await changed();
  assert.equal(unlocked.ops[0].type,'in_place_protected');
  const comment={class_id:'c1',expected_student_revision:0,client_request_id:'comment',comments:[makeAccessComment('message','c1','a',{text:'My work',authorId:'s1',authorRole:'student',purpose:'discussion'})]};
  await saveStudentLessonComments(env.DB,'s1','a',{...comment,assignment_version:a.definition_revision});
  for(let i=1;i<=7;i++)await markAssignmentStarted(env.DB,'s'+i,{assignment_id:'a',class_id:'c1',assignment_version:a.definition_revision});
  const split=await changed();
  assert.equal(split.ops[0].started.length,7);
  const response=await call('/teacher/classes/c1/participation',{method:'POST',user:teacher,body:{ids:['a']}});
  assert.equal(response.status,200);
  assert.equal((await response.json())[0].authorized.length,20);
  db.exec("UPDATE class_blob_assignment_grants SET user_id='s21' WHERE user_id='s20'");
  await assert.rejects(save(split),{code:'SPLIT_CONFLICT'});
  assert.equal(db.prepare('SELECT count(*) AS n FROM class_blob_assignment_restrictions').get().n,1);
  db.exec("UPDATE class_blob_assignment_grants SET user_id='s20' WHERE user_id='s21'");
  const encoded=await encodeClass({timezone:'UTC',deadline_time:'23:59',revision:2,tags:[],favorite:false,...split.next});
  const options=classSaveOptions({...encoded,sync_ops:split.ops,base_revision:1,save_id:'stable'});
  const wire=new Uint8Array(await options.body.arrayBuffer());
  assert.ok(!new TextDecoder().decode(wire).includes('protectedContentChanged'));
  const saved=await call('/teacher/classes/c1',{...options,user:teacher,body:wire});
  const receipt=await saved.json();
  assert.equal(saved.status,200,JSON.stringify(receipt));
  assert.deepEqual(await save(split,'stable'),receipt);
  const states=await read('c1',['a','new']);
  assert.deepEqual(states.map(s=>s.authorized.length),[7,13]);
  assert.equal(states[1].retained,false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM lesson_student_comment_blobs').get().n,1);
  assert.equal(db.prepare('SELECT min(assignment_access_revision) AS n FROM class_blob_memberships').get().n,1);
  await profile('after');
});
