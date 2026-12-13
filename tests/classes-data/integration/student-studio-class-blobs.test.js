import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {startTimedEvaluation} from '../../../web/timed-evaluation.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {createStudentStudioStore} from '../../../web/classes-data/student-studio-store.js';
import {projectStudentStudioData} from '../../../web/classes-data/student-studio-projection.js';
import {encodeClass,decodeClass,decodeStudentClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';

async function makePublishedCourse(id,title,{startsAt=1000,endsAt=null,units=[]}={}){
  return {
    id,
    title,
    publication_state:'published',
    starts_at:startsAt,
    ends_at:endsAt,
    revision:1,
    timezone:'America/Los_Angeles',
    deadline_time:'23:59',
    tags:['spring'],
    favorite:true,
    units
  };
}

test('projectStudentStudioData projects published classes, lessons, assignments, quizzes, schedules, and replacements',async()=>{
  const a1={
    id:'a1',type:'assignment',title:'Intro Video',publication_state:'published',
    starts_at:1000,ends_at:5000,description:'Record your greeting',asset_id:'vid-1',
    group_id:'g1',version:1,predecessor_id:null,grace_days:1,closes_at:6000,close_origin:null,
    submission_student_ids:['s1'],
    assessment:{type:'submission',response_mode:'both',continuous_recording:true,timed_recording:false,time_limit_seconds:null,max_attempts:2}
  };
  a1.definition_revision=await definitionRevision(a1);

  const a2={
    id:'a2',type:'assignment',title:'Intro Video (v2)',publication_state:'published',
    starts_at:9000,ends_at:12000,description:'Updated instructions',asset_id:'vid-1',
    group_id:'g1',version:2,predecessor_id:'a1',grace_days:0,closes_at:12000,close_origin:null,
    submission_student_ids:['s1'],
    assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:true,time_limit_seconds:90,max_attempts:1}
  };
  a2.definition_revision=await definitionRevision(a2);

  const q1={
    id:'q1',type:'assignment',title:'Fingerspelling Quiz',publication_state:'published',
    starts_at:1000,ends_at:null,description:null,asset_id:'vid-quiz',
    group_id:'q1',version:1,predecessor_id:null,grace_days:0,closes_at:2000,close_origin:null,
    submission_student_ids:['s1'],
    assessment:{
      type:'quiz',written_response_enabled:true,
      questions:[{id:'qq1',timestamp_ms:1500,type:'multiple_choice',question:'Which letter?',choices:['A','B'],correct_choice:1}]
    }
  };
  q1.definition_revision=await definitionRevision(q1);

  const course=await makePublishedCourse('c1','ASL 101',{
    startsAt:1000,
    units:[{
      id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,
      items:[
        {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null,description:'Watch first',asset_id:'vid-lesson'},
        a1,
        a2,
        q1
      ]
    }]
  });

  const {student_bytes,student_asset_ids,student_asset_signature}=await encodeClass(course,3000);
  assert.match(student_asset_signature,/^[a-f0-9]{64}$/);
  const renamed=await encodeClass({...course,title:'Renamed'},3000);
  assert.equal(renamed.student_asset_signature,student_asset_signature);
  assert.deepEqual(student_asset_ids,['vid-1','vid-lesson','vid-quiz']);
  const studentCourse=await decodeStudentClass(student_bytes);
  // Legacy teacher and student documents retain the academic due date and the independent cutoff.
  const legacyTeacher=structuredClone(course);
  const legacyStudent=structuredClone(studentCourse);
  for(const legacy of [legacyTeacher,legacyStudent]){
    const old=legacy.units[0].items.find(item=>item.id==='a1');
    old.due_at=old.ends_at;old.ends_at=null;
  }
  const migratedTeacher=await decodeClass(gzipSync(JSON.stringify(legacyTeacher)));
  const migratedStudent=await decodeStudentClass(gzipSync(JSON.stringify(legacyStudent)));
  for(const migrated of [migratedTeacher,migratedStudent]){
    const item=migrated.units[0].items.find(item=>item.id==='a1');
    assert.equal(item.ends_at,5000);
    assert.equal(item.closes_at,6000);
    assert.equal(Object.hasOwn(item,'due_at'),false);
    assert.equal(item.definition_revision,a1.definition_revision);
  }
  const reencoded=await encodeClass(migratedTeacher,3000);
  for(const bytes of [reencoded.teacher_bytes,reencoded.student_bytes]){
    const item=JSON.parse(gunzipSync(bytes)).units[0].items.find(item=>item.id==='a1');
    assert.equal(item.ends_at,5000);
    assert.equal(item.closes_at,6000);
    assert.equal(Object.hasOwn(item,'due_at'),false);
  }

  const projected=projectStudentStudioData(
    [studentCourse],
    [{id:'vid-1',filename:'prompt.mp4',mime:'video/mp4',url:'/media/vid-1'}],
    3000
  );

  assert.equal(projected.classes_participating.length,1);
  const c=projected.classes_participating[0];
  assert.equal(c.name,'ASL 101');
  assert.equal(c.relationship,'participating');
  assert.equal(c.status,'current');
  assert.equal(c.schedule_timezone,'America/Los_Angeles');
  assert.equal(c.units.length,1);

  const u=c.units[0];
  assert.equal(u.lessons.length,1);
  assert.equal(u.lessons[0].asset_id,'vid-lesson');
  assert.equal(u.lessons[0].description.length,1);
  assert.equal(projected.unit_lessons.length,1);

  assert.equal(u.assignments.length,3);
  const pa1=u.assignments.find(a=>a.id==='a1');
  assert.equal(pa1.video_filename,'prompt.mp4');
  assert.equal(pa1.can_submit,true);
  assert.equal(pa1.ends_at,5000);
  assert.equal(pa1.closes_at,6000);
  assert.equal(pa1.scheduled,false);
  assert.equal(pa1.closed,false);
  assert.equal(pa1.video_response_required,true);
  assert.equal(pa1.text_response_required,true);
  assert.equal(pa1.continuous_recording_only,true);
  assert.equal(pa1.max_attempts,2);

  // Future published assignment is visible, scheduled, and cannot submit yet
  const pa2=u.assignments.find(a=>a.id==='a2');
  assert.equal(pa2.visible,true);
  assert.equal(pa2.scheduled,true);
  assert.equal(pa2.can_submit,false);
  assert.equal(pa2.response_mode,'video');
  assert.equal(pa2.video_response_required,true);
  assert.equal(pa2.text_response_required,true);
  assert.equal(pa2.extra_time_seconds,90);

  // Closed quiz is visible, closed, and has quiz_question_count without correct_choice or written response
  const pq1=u.assignments.find(a=>a.id==='q1');
  assert.equal(pq1.visible,true);
  assert.equal(pq1.closed,true);
  assert.equal(pq1.can_submit,false);
  assert.equal(pq1.quiz_question_count,1);
  assert.equal(pq1.text_response_required,false);
  assert.equal('correct_choice' in pq1.assessment.questions[0],false);

  // Replacement version a2 is nested under a1 in content_items
  assert.equal(u.content_items.length,3); // l1, a1 (with a2 nested), q1
  const a1Item=u.content_items.find(i=>i.id==='a1');
  assert.deepEqual(a1Item.replacement_children.map(r=>r.id),['a2']);
});

test('createStudentStudioStore syncs incrementally, evicts removed classes, and hydrates offline',async()=>{
  const c1=await makePublishedCourse('c1','ASL 101');
  const c2=await makePublishedCourse('c2','ASL 201');
  const c1v2=await makePublishedCourse('c1','ASL 101 Revised');

  const e1=await encodeClass(c1);
  const e2=await encodeClass(c2);
  const e1v2=await encodeClass(c1v2);

  let revisions=[
    {class_id:'c1',active:1,revision:1,assets_revision:1,updated_at:100},
    {class_id:'c2',active:1,revision:1,assets_revision:1,updated_at:100}
  ];
  const blobs=new Map([
    ['c1',{revision:1,active:1,bytes:e1.student_bytes}],
    ['c2',{revision:1,active:1,bytes:e2.student_bytes}]
  ]);
  let assets=[{id:'a-1',filename:'clip.mp4',mime:'video/mp4',url:'/media/a-1'}];
  const downloads=[];
  let readAssetsCalls=0;

  const transport={
    async readRevisions(){return Object.assign(revisions,{own_assets_revision:0});},
    async readClass(classId){
      downloads.push(classId);
      const entry=blobs.get(classId);
      if(!entry)return null;
      const course=await decodeStudentClass(entry.bytes);
      return {class_id:classId,active:entry.active,revision:entry.revision,course};
    },
    async readAssets(){readAssetsCalls++;return {assets,revisionKey:JSON.stringify(['class-assets-v1',0,revisions.map(c=>[c.class_id,c.assets_revision])])};}
  };

  const storage=createMemoryClassStorage();
  const store=createStudentStudioStore({accountId:'student-1',storage,transport});

  // 1. Initial sync downloads both classes and fetches assets once
  const first=await store.sync();
  assert.equal(first.changed,true);
  assert.deepEqual(downloads,['c1','c2']);
  assert.deepEqual(first.courses.map(c=>c.id).sort(),['c1','c2']);
  assert.equal(first.assets.length,1);
  assert.equal(readAssetsCalls,1);

  // 2. Second sync with identical revisions downloads ZERO classes and skips readAssets
  downloads.length=0;
  const second=await store.sync();
  assert.equal(second.changed,false);
  assert.deepEqual(downloads,[]);
  assert.equal(second.assets.length,1);
  assert.equal(readAssetsCalls,1,'readAssets should not be called when no class revisions changed');

  // 3. Offline hydrate reads cached classes and assets with zero network calls
  const offline=await store.hydrate();
  assert.deepEqual(offline.courses.map(c=>c.id).sort(),['c1','c2']);
  assert.equal(offline.assets[0].id,'a-1');

  // 4. Content-only edit downloads c1 but not its assets.
  downloads.length=0;
  revisions=[{class_id:'c1',active:1,revision:2,assets_revision:1,updated_at:200},revisions[1]];
  blobs.set('c1',{revision:2,active:1,bytes:e1v2.student_bytes});
  await store.sync();
  assert.deepEqual(downloads,['c1']);
  assert.equal(readAssetsCalls,1);
  // 5. Enrollment removal changes the asset scope without any content download.
  downloads.length=0;
  revisions=[revisions[0]];
  blobs.delete('c2');
  assets=[];
  const third=await store.sync();
  assert.equal(third.changed,true);
  assert.deepEqual(downloads,[]);
  assert.deepEqual(third.courses.map(c=>c.id),['c1']);
  assert.equal(third.courses[0].title,'ASL 101 Revised');
  assert.equal(third.assets.length,0);
  assert.equal(readAssetsCalls,2,'readAssets should refresh when the authorized class scope changes');

  // 6. Unpublishing also removes a class from the authorized revision list.
  downloads.length=0;
  revisions=[];
  const hidden=await store.sync();
  assert.deepEqual(hidden.courses,[]);
  assert.deepEqual((await store.hydrate()).courses,[]);
  assert.deepEqual(downloads,[]);

  // 7. Republishing restores the class via the existing membership and sync.
  revisions=[{class_id:'c1',active:1,revision:4,assets_revision:1,updated_at:400}];
  blobs.set('c1',{revision:4,active:1,bytes:e1v2.student_bytes});
  const restored=await store.sync();
  assert.deepEqual(downloads,['c1']);
  assert.deepEqual(restored.courses.map(c=>c.id),['c1']);
  assert.equal(restored.courses[0].title,'ASL 101 Revised');
  store.close();
});

test('student class store coalesces concurrent tab syncs and broadcasts cache changes',async()=>{
  const storage=createMemoryClassStorage();
  const channels=new Set();
  const channelFactory=()=>{
    const ch={postMessage(data){for(const other of channels)if(other!==ch)other.onmessage?.({data});},
      close(){channels.delete(ch);}};
    channels.add(ch);return ch;
  };
  const course=await makePublishedCourse('c1','ASL');
  let reads=0,downloads=0,assetReads=0;
  const transport={
    async readRevisions(){reads++;return Object.assign([{class_id:'c1',revision:1,assets_revision:0,active:1}],{own_assets_revision:0});},
    async readClass(){downloads++;return {class_id:'c1',revision:1,active:1,course};},
    async readAssets(){assetReads++;return {assets:[],revisionKey:JSON.stringify(['class-assets-v1',0,[['c1',0]]])};}
  };
  const options={accountId:'concurrent',storage,transport,channelFactory,lockManager:null,now:()=>100};
  const a=createStudentStudioStore(options),b=createStudentStudioStore(options);
  const notifications=[];b.subscribe(event=>notifications.push(event));
  try{
    await Promise.all([a.sync(),a.sync(),b.sync()]);
    assert.equal(reads,1);assert.equal(downloads,1);assert.equal(assetReads,1);
    assert.equal(notifications.length,1);assert.equal(notifications[0].changed,true);
    assert.equal((await b.hydrate()).courses[0].id,'c1');
    assert.equal((await b.hydrate()).lastSyncedAt,100);
    await b.sync({maxAgeMs:45_000});
    assert.equal(reads,1);
    await b.sync();assert.equal(reads,2);
  }finally{a.close();b.close();}
});

test('student asset sync stores actual snapshot revisions and clears revoked scope on failure',async()=>{
  const storage=createMemoryClassStorage();
  let assetRevision=1,snapshotRevision=2,fail=false,calls=0;
  const course=await makePublishedCourse('c1','ASL');
  const key=r=>JSON.stringify(['class-assets-v1',0,[['c1',r]]]);
  const store=createStudentStudioStore({accountId:'student-snapshot',storage,transport:{
    async readRevisions(){return Object.assign([{class_id:'c1',revision:1,assets_revision:assetRevision,active:1}],{own_assets_revision:0});},
    async readClass(){return {class_id:'c1',revision:1,active:1,course};},
    async readAssets(){calls++;if(fail)throw Error('offline');return {assets:[{id:'video'}],revisionKey:key(snapshotRevision)};}
  }});
  await store.sync();
  assert.equal((await storage.readAll()).meta.assets_revision_key,key(2));
  assetRevision=2;
  await store.sync();
  assert.equal(calls,1);
  assetRevision=3;fail=true;
  assert.deepEqual((await store.sync()).assets,[]);
  assert.equal((await storage.readAll()).meta.assets_revision_key,null);
  fail=false;snapshotRevision=3;
  assert.deepEqual((await store.sync()).assets,[{id:'video'}]);
  assert.equal(calls,3);
  store.close();
});

test('Student Studio isolates BLOB assignments from legacy startup and retains timed recordings',async()=>{
  const lifecycle=await readFile(new URL('../../../web/lifecycle-client.js',import.meta.url),'utf8');
  const app=await readFile(new URL('../../../web/app.js',import.meta.url),'utf8');
  assert.match(lifecycle,/const legacyAssignments=data\.state\.assignments\.filter\(a=>!a\.class_blobs\)/);
  assert.match(lifecycle,/for\(const assignment of legacyAssignments\)/);
  assert.match(lifecycle,/if\(!legacyAssignments\.some\(a=>a\.id===assignmentId\)\)continue/);
  assert.match(lifecycle,/if\(isBlobAssignment\(assignmentId\)\)throw/);
  assert.match(app,/if \(!attempt&&!context\.assignment\.class_blobs/);
  assert.match(app,/if\(lmsAssignmentContext\(id\)\?\.assignment\?\.class_blobs\)\{\s*await refreshCloudWorkspace/);
  // Must fail before camera/DOM or network access until a server-enforced
  // BLOB attempt protocol exists; never consume an attempt or erase a draft.
  await assert.rejects(startTimedEvaluation({assignment:{class_blobs:true},storage:{
    request(){throw new Error('Unexpected request');}
  }}),/Classes attempt service/);
});
