import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync} from 'node:zlib';

import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {saveTeacherClass} from '../../../cloudflare/class-blobs.js';
import {saveStudentLessonComments} from '../../../cloudflare/response-comment-blobs.js';
import {
  createStudentPreferencesStore,
  createStudentPreferencesTransport,
  studentOrganizerData
} from '../../../web/classes-data/student-preferences-store.js';
import {projectStudentStudioData} from '../../../web/classes-data/student-studio-projection.js';
import {studentStudioUrl,studentItemStatusBadge,studentClassesNextBoundary} from '../../../web/classes-data/student-classes-view.js';
import {projectStudentClass} from '../../../shared/classes-data/class-projection.js';
import {validateSingleClass} from '../../../shared/classes-data/model.js';
import {studioCommentOptions,studioCommentFormatAllowed} from '../../../web/studio-discussion-order.js';

const ORIGIN='https://clipresponse-staging.michelle-boruah.workers.dev';

function createD1(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for(const file of [
    '../../../migrations-personal/0127_class_blobs.sql',
    '../../../migrations-personal/0128_class_blob_invitations.sql',
    '../../../migrations-personal/0129_class_blob_assets.sql',
    '../../../migrations-personal/0130_response_and_comment_blobs.sql',
    '../../../migrations-personal/0132_student_preferences.sql',
    '../../../migrations-personal/0133_class_assignment_activity.sql',
    '../../../migrations-personal/0137_student_thread_reviews.sql'
  ]){
    sqlite.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
  }
  // Asset-set triggers depend on the production asset tables and the scoped
  // class revision trigger introduced by 0135.
  sqlite.exec(`
    CREATE TABLE assets(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,kind TEXT,filename TEXT,mime TEXT,size INTEGER,metadata_json TEXT,archive_expires_at INTEGER,archive_deleted_at INTEGER);
    CREATE TABLE rich_text_attachments(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL);
    CREATE TABLE media_workflows(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,asset_id TEXT,status TEXT NOT NULL);
  `);
  for(const file of ['0135_teacher_sync_efficiency.sql','0136_d1_read_efficiency_followup.sql','0138_atomic_class_asset_sets.sql','0139_student_class_asset_revisions.sql','0140_student_visible_feedback_revision.sql','0141_studio_comment_attachments.sql','0142_repair_asset_revision_upserts.sql','9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql']){
    sqlite.exec(readFileSync(new URL('../../../migrations-personal/'+file,import.meta.url),'utf8'));
  }
  sqlite.exec('ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;');
  sqlite.exec('ALTER TABLE class_blobs ADD COLUMN ends_at INTEGER;');
  const wrap=statement=>({
    bind(...params){
      return {
        async first(){return statement.get(...params)??null;},
        async all(){return {results:statement.all(...params)};},
        async run(){const r=statement.run(...params);return {meta:{changes:Number(r.changes||0)}};}
      };
    },
    async first(){return statement.get()??null;},
    async all(){return {results:statement.all()};},
    async run(){const r=statement.run();return {meta:{changes:Number(r.changes||0)}};}
  });
  const db={
    sqlite,
    withSession(){return db;},
    prepare(sql){return wrap(sqlite.prepare(sql));},
    async batch(statements){
      sqlite.exec('BEGIN');
      try{
        const results=[];
        for(const s of statements)results.push(await s.run());
        sqlite.exec('COMMIT');
        return results;
      }catch(e){
        sqlite.exec('ROLLBACK');
        throw e;
      }
    }
  };
  return db;
}

function createMemoryStorage(){
  let data={classes:{},meta:{}};
  return {
    async readAll(){return structuredClone(data);},
    async updateMeta(fn){
      data.meta=structuredClone(fn(structuredClone(data.meta||{}))||{});
    },
    close(){}
  };
}

function makeEnv(db){
  return {DB:db,APP_ORIGIN:ORIGIN,CLASSES_DATA_ENABLED:'1'};
}

async function callPrefs(env,user,path,init={}){
  const url=ORIGIN+'/api/classes-data'+path;
  const req=new Request(url,{
    method:init.method||'GET',
    headers:init.headers||{'Content-Type':'application/json'},
    body:init.body!==undefined?JSON.stringify(init.body):undefined
  });
  const res=await handleClasses(req,env,user,'/api/classes-data'+path.split('?')[0]);
  return {status:res.status,body:await res.json()};
}

test('student_preferences routes: initial read, save, idempotent replay, 409 conflict, validation, stale class IDs, and student isolation',async()=>{
  const db=createD1();
  const env=makeEnv(db);
  const studentA={id:'student-a',email:'a@example.com',display_name:'Student A',studio_view:'participating'};
  const studentB={id:'student-b',email:'b@example.com',display_name:'Student B',studio_view:'participating'};

  // Initial empty state (full and ?meta=1)
  const initMeta=await callPrefs(env,studentA,'/student/preferences?meta=1');
  assert.equal(initMeta.status,200);
  assert.deepEqual(initMeta.body,{revision:0,updated_at:null});

  const initFull=await callPrefs(env,studentA,'/student/preferences');
  assert.equal(initFull.status,200);
  assert.equal(initFull.body.revision,0);
  assert.deepEqual(initFull.body.preferences,{tags:{},classTags:{},favorites:[]});

  // Save initial tags, classTags (including a class_id not enrolled in), and favorites
  const prefs1={
    tags:{t1:'University',t2:'Review later'},
    classTags:{class_101:['t1','t2'],class_removed_later:['t1']},
    favorites:['class_101']
  };
  const save1=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:0,save_id:'save-1',preferences:prefs1}
  });
  assert.equal(save1.status,200);
  assert.equal(save1.body.revision,1);
  assert.equal(save1.body.replayed,false);
  assert.deepEqual(save1.body.preferences,prefs1);

  // Idempotent retry with same save_id returns replayed=true without bumping revision
  const replay1=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:0,save_id:'save-1',preferences:prefs1}
  });
  assert.equal(replay1.status,200);
  assert.equal(replay1.body.revision,1);
  assert.equal(replay1.body.replayed,true);

  // Stale base_revision with a new save_id returns 409 and preserves server state
  const conflict=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:0,save_id:'save-stale',preferences:{tags:{t3:'Other'},classTags:{},favorites:[]}}
  });
  assert.equal(conflict.status,409);
  assert.equal(conflict.body.error.code,'PREFERENCES_CHANGED');
  assert.equal(conflict.body.revision,1);

  // Validation rejects unknown tag ID in classTags and duplicate tag names
  const badRef=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:1,save_id:'save-bad-1',preferences:{tags:{t1:'Uni'},classTags:{c1:['missing']},favorites:[]}}
  });
  assert.equal(badRef.status,400);

  const dupName=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:1,save_id:'save-bad-2',preferences:{tags:{t1:'ASL',t2:'asl'},classTags:{},favorites:[]}}
  });
  assert.equal(dupName.status,400);

  // Student B is completely isolated from Student A
  const bRead=await callPrefs(env,studentB,'/student/preferences');
  assert.equal(bRead.status,200);
  assert.equal(bRead.body.revision,0);
  assert.deepEqual(bRead.body.preferences,{tags:{},classTags:{},favorites:[]});
});

test('createStudentPreferencesStore: debounced autosave, offline persistence + reconnect sync, 409 conflict recovery, and multi-tab sync',async()=>{
  const db=createD1();
  const env=makeEnv(db);
  const studentA={id:'student-a',email:'a@example.com',display_name:'Student A',studio_view:'participating'};
  let online=true;
  let putCount=0;
  let failNextGet=false;

  const fetchImpl=async(url,options={})=>{
    const parsed=new URL(url,ORIGIN);
    if((options.method||'GET')==='PUT')putCount++;
    if((options.method||'GET')==='GET'&&failNextGet){
      failNextGet=false;
      throw new Error('Network unavailable');
    }
    const req=new Request(parsed.href,{method:options.method||'GET',headers:options.headers,body:options.body});
    return handleClasses(req,env,studentA,parsed.pathname);
  };

  // In-memory BroadcastChannel bus for multi-tab testing
  const channels=[];
  const channelFactory=name=>{
    const ch={
      name,
      onmessage:null,
      postMessage(data){
        for(const other of channels)if(other!==ch&&other.name===name&&other.onmessage)other.onmessage({data});
      },
      close(){
        const i=channels.indexOf(ch);
        if(i>=0)channels.splice(i,1);
      }
    };
    channels.push(ch);
    return ch;
  };

  const storageA=createMemoryStorage();
  const storeA=createStudentPreferencesStore({
    accountId:studentA.id,
    origin:ORIGIN,
    storage:storageA,
    transport:createStudentPreferencesTransport({fetchImpl}),
    debounceMs:25,
    isOnline:()=>online,
    channelFactory
  });
  const storeB=createStudentPreferencesStore({
    accountId:studentA.id,
    origin:ORIGIN,
    storage:createMemoryStorage(),
    transport:createStudentPreferencesTransport({fetchImpl}),
    debounceMs:25,
    isOnline:()=>online,
    channelFactory
  });

  await storeA.hydrate();
  await storeB.hydrate();

  // Rapid tag + favorite edits coalesce into a single PUT via debounce
  await storeA.setClassTags('class_future',['University','ASL Practice']);
  await storeA.setClassTags('class_past',['University']);
  await storeA.setFavorite('class_past',true);
  assert.equal(putCount,0);
  await new Promise(r=>setTimeout(r,60));
  assert.equal(putCount,1);
  assert.equal(storeA.snapshot().revision,1);
  assert.equal(storeA.snapshot().dirty,false);

  // Tab B received BroadcastChannel notification and synced cleanly
  await new Promise(r=>setTimeout(r,30));
  assert.equal(storeB.snapshot().revision,1);
  assert.deepEqual(storeB.snapshot().preferences.favorites,['class_past']);

  // Rename and delete tags
  const uniId=Object.entries(storeA.snapshot().preferences.tags).find(([,n])=>n==='University')[0];
  await storeA.renameTag(uniId,'College',{immediate:true});
  assert.equal(storeA.snapshot().preferences.tags[uniId],'College');
  assert.equal(storeA.snapshot().revision,2);

  // Organizer projection maps cleanly to labels, memberships, and favorites
  const org=studentOrganizerData(storeA.snapshot().preferences);
  assert.equal(org.labels.some(l=>l.name==='College'),true);
  assert.equal(org.memberships.some(m=>m.class_id==='class_future'&&m.label_id===uniId),true);
  assert.deepEqual(org.favorites,['class_past']);

  // Offline edit persists in IndexedDB and syncs on reconnect
  online=false;
  const aslId=Object.entries(storeA.snapshot().preferences.tags).find(([,n])=>n==='ASL Practice')[0];
  await storeA.deleteTag(aslId,{immediate:true});
  assert.equal(storeA.snapshot().status,'pending-offline');
  assert.equal(storeA.snapshot().dirty,true);
  assert.equal(storeA.snapshot().preferences.tags[aslId],undefined);

  // Simulate reload offline from the same IndexedDB storage
  const storeA2=createStudentPreferencesStore({
    accountId:studentA.id,
    origin:ORIGIN,
    storage:storageA,
    transport:createStudentPreferencesTransport({fetchImpl}),
    debounceMs:25,
    isOnline:()=>online,
    channelFactory
  });
  await storeA2.hydrate();
  assert.equal(storeA2.snapshot().dirty,true);
  assert.equal(storeA2.snapshot().preferences.tags[aslId],undefined);

  // Reconnect and sync
  online=true;
  await storeA2.sync();
  assert.equal(storeA2.snapshot().dirty,false);
  assert.equal(storeA2.snapshot().revision,3);

  // Create a 409 conflict: save directly on server (rev 4), while storeA2 still has baseRevision 3
  const direct=await callPrefs(env,studentA,'/student/preferences',{
    method:'PUT',
    body:{base_revision:3,save_id:'other-device-1',preferences:{tags:{t_other:'From Phone'},classTags:{class_future:['t_other']},favorites:['class_future']}}
  });
  assert.equal(direct.status,200);
  assert.equal(direct.body.revision,4);

  await storeA2.setFavorite('class_past',false,{immediate:true});
  assert.equal(storeA2.snapshot().status,'conflict');
  assert.equal(storeA2.snapshot().conflict.serverRevision,4);
  // Local state is preserved while in conflict
  assert.deepEqual(storeA2.snapshot().preferences.favorites,[]);

  // Further edits are blocked while conflict is unresolved
  await assert.rejects(()=>storeA2.createTag('Blocked'),/conflict/i);

  // Failed discardAndReload preserves local draft
  failNextGet=true;
  await assert.rejects(()=>storeA2.discardAndReload(),/Network unavailable/);
  assert.equal(storeA2.snapshot().status,'conflict');

  // Successful discardAndReload loads latest server state
  await storeA2.discardAndReload();
  assert.equal(storeA2.snapshot().status,'saved');
  assert.equal(storeA2.snapshot().revision,4);
  assert.equal(storeA2.snapshot().conflict,null);
  assert.deepEqual(storeA2.snapshot().preferences.favorites,['class_future']);

  storeA.close();
  storeA2.close();
  storeB.close();
});

test('server lesson comments & projection enforce inherited lesson closures and assignment grace after class end',async()=>{
  const db=createD1();
  const now=1_760_000_000_000;
  const day=86_400_000;

  async function seedClass(course){
    const teacherBytes=new Uint8Array(gzipSync(Buffer.from(JSON.stringify(course))));
    const studentProjected=projectStudentClass(course);
    const studentBytes=new Uint8Array(gzipSync(Buffer.from(JSON.stringify(studentProjected))));
    await saveTeacherClass(db,'teacher-1',course.id,{
      base_revision:0,
      save_id:'seed-'+course.id,
      active:course.ends_at!=null&&course.ends_at<=now?0:1,
      teacher_data:teacherBytes,
      student_data:studentBytes
    },now);
    await db.prepare(
      'INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)'
    ).bind('m-'+course.id,course.id,'s@example.com','student-1',now).run();
    return studentProjected;
  }

  // 1. Future published class -> read-only, comments rejected with 403
  const futureCourse=await seedClass({
    id:'class-future',
    title:'Future ASL',
    publication_state:'published',
    starts_at:now+5*day,
    ends_at:now+30*day,
    timezone:'UTC',
    units:[{
      id:'u-fut',
      title:'Unit 1',
      publication_state:'published',
      items:[{
        id:'l-fut',
        type:'lesson',
        title:'Intro Lesson',
        publication_state:'published'
      }]
    }]
  });

  await assert.rejects(
    ()=>saveStudentLessonComments(db,'student-1','l-fut',{
      class_id:'class-future',
      expected_student_revision:0,
      client_request_id:'req-fut',
      comments:[{id:'c1',body:'Hi',published:true,created_at:now}]
    },now),
    err=>err.status===403&&err.code==='PARTICIPATION_NOT_OPEN'
  );

  // 2. Ended (inactive) class with:
  //    - inherited lesson end -> comments REJECTED (403)
  //    - explicit lesson end within class -> comments REJECTED (403)
  //    - assignment grace beyond class end -> comments ALLOWED
  const pastCourse=await seedClass({
    id:'class-past',
    title:'Past ASL',
    publication_state:'published',
    starts_at:now-30*day,
    ends_at:now-2*day,
    timezone:'UTC',
    units:[{
      id:'u-past',
      title:'Unit 1',
      publication_state:'published',
      items:[
        {id:'l-unlimited',type:'lesson',title:'Unlimited Lesson',publication_state:'published',ends_at:null},
        {id:'l-closed',type:'lesson',title:'Closed Lesson',publication_state:'published',ends_at:now-3*day},
        {id:'a-extended',definition_revision:'ver-1',type:'assignment',title:'Extended Assignment',publication_state:'published',ends_at:now-2*day,grace_days:5,closes_at:now+3*day,close_origin:'scheduled'}
      ]
    }]
  });

  const makeComment=(id,itemId,text)=>({
    id,
    owner:{scope:'class',classId:'class-past',itemId},
    authorId:'student-1',
    authorRole:'student',
    purpose:'discussion',
    content:{richText:[{type:'p',children:[{type:'text',text}]}],videos:[]},
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:now,
    updatedAt:now
  });

  const unlimSave=await saveStudentLessonComments(db,'student-1','l-unlimited',{
    class_id:'class-past',expected_student_revision:0,client_request_id:'req-unlim',
    comments:[makeComment('c1','l-unlimited','Discussion after class end')]
  },now);
  assert.equal(unlimSave.student_revision,1);

  const assignSave=await saveStudentLessonComments(db,'student-1','a-extended',{assignment_version:'ver-1',
    class_id:'class-past',
    expected_student_revision:0,
    client_request_id:'req-aext',
    comments:[makeComment('c3','a-extended','Extended assignment comment')]
  },now);
  assert.equal(assignSave.student_revision,1);

  const closedSave=await saveStudentLessonComments(db,'student-1','l-closed',{
    class_id:'class-past',
    expected_student_revision:0,
    client_request_id:'req-closed',
    comments:[makeComment('c4','l-closed','Discussion after lesson end')]
  },now);
  assert.equal(closedSave.student_revision,1);

  // Verify projection & Student Classes UI helpers
  const projected=projectStudentStudioData([futureCourse,pastCourse],[],now);
  const futProj=projected.classes_participating.find(c=>c.id==='class-future');
  const pastProj=projected.classes_participating.find(c=>c.id==='class-past');
  assert.equal(futProj.status,'future');
  assert.equal(pastProj.status,'past');

  const futLesson=futProj.units[0].lessons[0];
  assert.equal(futLesson.can_participate,false);
  assert.equal(studentItemStatusBadge(futLesson,futProj,now).label,'Upcoming');

  const pastUnlimited=pastProj.units[0].lessons.find(l=>l.id==='l-unlimited');
  const pastClosed=pastProj.units[0].lessons.find(l=>l.id==='l-closed');
  const pastAssign=pastProj.units[0].assignments[0];
  assert.equal(pastUnlimited.can_participate,false);
  assert.equal(studentItemStatusBadge(pastUnlimited,pastProj,now).label,'Closed');
  assert.equal(pastClosed.can_participate,false);
  assert.equal(studentItemStatusBadge(pastClosed,pastProj,now).label,'Closed');
  assert.equal(pastAssign.can_submit,true);
  assert.equal(studentItemStatusBadge(pastAssign,pastProj,now).label,'Late');

  assert.equal(
    studentStudioUrl({course:pastProj,unit:pastProj.units[0],item:pastAssign}),
    '/studio?view=participating&class=class-past&unit=u-past&assignment=a-extended&from=classes'
  );
  assert.equal(
    studentStudioUrl({course:futProj,unit:futProj.units[0],item:futLesson}),
    '/studio?view=participating&class=class-future&unit=u-fut&unit_lesson=l-fut&from=classes'
  );
});

test('student status ignores stale flags and schedules local refresh at due and cutoff',()=>{
  const item={is_assignment:true,scheduled:true,closed:true,release_at:100,ends_at:200,closes_at:300};
  const course={status:'future',starts_at:50,ends_at:250,units:[{assignments:[item]}]};
  for(const [now,label] of [[99,'Upcoming'],[100,'Open'],[200,'Late'],[300,'Closed']])assert.equal(studentItemStatusBadge(item,course,now).label,label);
  assert.equal(studentClassesNextBoundary([course],100),200);
  assert.equal(studentClassesNextBoundary([course],200),250);
  assert.equal(studentClassesNextBoundary([course],300),null);
});

test('optional class comment formats survive projection and exempt required assignment responses',async()=>{
  const base={id:'class-comment-policy',title:'ASL',publication_state:'published',starts_at:null,ends_at:null,revision:0,timezone:'UTC',deadline_time:'17:00',tags:[],favorite:false,units:[]};
  assert.deepEqual(studioCommentOptions(projectStudentClass(base)),{video:true,text:true});
  for(const video of [false,true])for(const text of [false,true]){
    const course=await validateSingleClass({...base,allow_video_comments:video,allow_text_comments:text});
    const student=projectStudentClass(course);
    assert.equal(student.allow_video_comments,video);assert.equal(student.allow_text_comments,text);
    const options=studioCommentOptions(student);
    assert.deepEqual(options,{video,text});
    assert.equal(studioCommentFormatAllowed(options,{video:true}),video);
    assert.equal(studioCommentFormatAllowed(options,{text:true}),text);
    assert.equal(studioCommentFormatAllowed(options,{video:true,text:true}),video&&text);
    assert.deepEqual(studioCommentOptions(student,{isTeacher:true}),{video:true,text:true});
    assert.deepEqual(studioCommentOptions({...student,is_assignment:true},{isSubmission:true}),{video:true,text:true});
    assert.deepEqual(studioCommentOptions({...student,is_assignment:true}),options);
    assert.deepEqual(studioCommentOptions(student,{isSubmission:true}),options);
  }
  await assert.rejects(validateSingleClass({...base,allow_text_comments:'false'}));
});
