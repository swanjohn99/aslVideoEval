import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../../web/classes-data/teacher-studio-store.js';
import {projectTeacherStudioData,findTeacherStudioDraftTarget} from '../../../web/classes-data/student-studio-projection.js';
import {encodeClass,decodeClass,decodeStudentClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';
import {hasStudentSubmissionLock,shouldStoreTeacherCommentInItem} from '../../../web/unit-discussion.js';

async function makeCourse(id,title,{publicationState='published',startsAt=1000,endsAt=null,units=[]}={}){
  return {
    id,
    title,
    publication_state:publicationState,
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

test('projectTeacherStudioData projects published classes from teacher_data, hides drafts, and preserves quiz answer keys',async()=>{
  const a1={
    id:'a1',type:'assignment',title:'Intro Video',publication_state:'published',
    starts_at:1000,ends_at:5000,description:'Record your greeting',asset_id:'vid-1',
    group_id:'g1',version:1,predecessor_id:null,grace_days:1,closes_at:6000,close_origin:null,
    submission_student_ids:['s1','s2'],
    assessment:{type:'submission',response_mode:'both',continuous_recording:true,timed_recording:false,time_limit_seconds:null,max_attempts:2}
  };
  a1.definition_revision=await definitionRevision(a1);

  const a2={
    id:'a2',type:'assignment',title:'Intro Video (v2)',publication_state:'published',
    starts_at:9000,ends_at:12000,description:'Updated instructions',asset_id:'vid-1',
    group_id:'g1',version:2,predecessor_id:'a1',grace_days:0,closes_at:12000,close_origin:null,
    submission_student_ids:['s2'],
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

  const draftAssignment={
    id:'draft-a',type:'assignment',title:'Draft Assignment',publication_state:'draft',
    starts_at:null,ends_at:null,description:'Not published',asset_id:null,
    group_id:'draft-a',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    submission_student_ids:[],
    assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}
  };
  draftAssignment.definition_revision=await definitionRevision(draftAssignment);

  const publishedCourse=await makeCourse('c1','ASL 101',{
    startsAt:1000,
    units:[
      {
        id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,
        items:[
          {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null,description:'Watch first',asset_id:'vid-lesson'},
          {id:'draft-l',type:'lesson',title:'Draft Lesson',publication_state:'draft',starts_at:null,ends_at:null,description:'Hidden',asset_id:null},
          a1,
          a2,
          q1,
          draftAssignment
        ]
      },
      {
        id:'draft-u',title:'Draft Unit',publication_state:'draft',starts_at:null,ends_at:null,
        items:[
          {id:'l-in-draft',type:'lesson',title:'Lesson in Draft Unit',publication_state:'published',starts_at:1000,ends_at:null,description:null,asset_id:null}
        ]
      }
    ]
  });

  const draftCourse=await makeCourse('c-draft','Draft Class',{publicationState:'draft',startsAt:null,units:[]});

  // Round-trip through teacher_data gzip encoding/decoding (preserving quiz answer keys)
  const {teacher_bytes}=await encodeClass(publishedCourse,3000);
  const teacherCourse=await decodeClass(teacher_bytes);

  const projected=projectTeacherStudioData(
    [teacherCourse,draftCourse],
    [{id:'vid-1',filename:'prompt.mp4',mime:'video/mp4',url:'/media/vid-1'}],
    3000,
    {memberCounts:new Map([['c1',14]])}
  );

  // Default Teacher Studio view hides draft classes, draft units, and draft lessons/assignments
  assert.equal(projected.classes_teaching.length,1);
  const c=projected.classes_teaching[0];
  assert.equal(c.id,'c1');
  assert.equal(c.name,'ASL 101');
  assert.equal(c.relationship,'teaching');
  assert.equal(c.status,'current');
  assert.equal(c.member_count,14);

  // Only published units and published items appear in the default dataset
  assert.equal(c.units.length,1);
  const u=c.units[0];
  assert.equal(u.id,'u1');
  assert.deepEqual(u.lessons.map(l=>l.id),['l1']);
  assert.deepEqual(u.assignments.map(a=>a.id),['a1','a2','q1']);
  assert.equal(u.assignments.find(a=>a.id==='a1').class_blobs,true);

  // Quiz answer key (correct_choice) IS preserved from teacher_data for automatic evaluation
  const pq1=u.assignments.find(a=>a.id==='q1');
  assert.equal(pq1.quiz_question_count,1);
  assert.equal(pq1.assessment.questions[0].correct_choice,1);
  assert.equal('submission_student_ids' in pq1,false);

  // Replacement version a2 is nested under a1 in content_items
  assert.equal(u.content_items.length,3);
  const a1Item=u.content_items.find(i=>i.id==='a1');
  assert.deepEqual(a1Item.replacement_children.map(r=>r.id),['a2']);
  assert.equal(a1Item.replacement_group_id,'g1');

  // Explicit draft lookup isolates the draft item for temporary draft mode
  const draftTarget=findTeacherStudioDraftTarget([teacherCourse,draftCourse],[],{classId:'c1',unitId:'u1',assignmentId:'draft-a'},3000);
  assert.equal(draftTarget?.isDraft,true);
  assert.equal(draftTarget?.kind,'assignment');
  assert.equal(draftTarget?.item.id,'draft-a');

  // A published item inside a draft unit is also treated as a draft target
  const nestedDraft=findTeacherStudioDraftTarget([teacherCourse,draftCourse],[],{lessonId:'l-in-draft'},3000);
  assert.equal(nestedDraft?.isDraft,true);
  assert.equal(nestedDraft?.kind,'lesson');
  assert.equal(nestedDraft?.unit.id,'draft-u');
});

test('createTeacherStudioStore syncs teacher_data incrementally, updates member_count without redownloading, evicts unpublished classes, and hydrates offline',async()=>{
  const q1={
    id:'q1',type:'assignment',title:'Quiz 1',publication_state:'published',
    starts_at:1000,ends_at:null,description:null,asset_id:'vid-quiz',
    group_id:'q1',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    submission_student_ids:[],
    assessment:{
      type:'quiz',written_response_enabled:false,
      questions:[{id:'qq1',timestamp_ms:500,type:'multiple_choice',question:'Sign?',choices:['Yes','No'],correct_choice:0}]
    }
  };
  q1.definition_revision=await definitionRevision(q1);

  const c1=await makeCourse('c1','ASL 101',{
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[q1]}]
  });
  const c2=await makeCourse('c2','ASL 201');
  const c1v2=await makeCourse('c1','ASL 101 Updated',{
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[q1]}]
  });

  const e1=await encodeClass(c1);
  const e2=await encodeClass(c2);
  const e1v2=await encodeClass(c1v2);

  let revisions=[
    {class_id:'c1',active:1,revision:1,student_revision:1,updated_at:100,member_count:3},
    {class_id:'c2',active:1,revision:1,student_revision:1,updated_at:100,member_count:0}
  ];
  const blobs=new Map([
    ['c1',{revision:1,student_revision:1,active:1,bytes:e1.teacher_bytes}],
    ['c2',{revision:1,student_revision:1,active:1,bytes:e2.teacher_bytes}]
  ]);
  let assets=[{id:'vid-quiz',filename:'quiz.mp4',mime:'video/mp4',url:'/media/vid-quiz'}];
  const downloads=[];

  const transport={
    async readRevisions(){return revisions;},
    async readClass(classId){
      downloads.push(classId);
      const entry=blobs.get(classId);
      if(!entry)return null;
      const course=await decodeClass(entry.bytes);
      return {class_id:classId,active:entry.active,revision:entry.revision,student_revision:entry.student_revision,course:{...course,revision:entry.revision}};
    },
    async readAssets(){return assets;}
  };

  const storage=createMemoryClassStorage();
  const store=createTeacherStudioStore({accountId:'teacher-1',storage,transport});

  // 1. Initial sync downloads both teacher_data blobs and preserves quiz correct_choice
  const first=await store.sync();
  assert.equal(first.changed,true);
  assert.deepEqual(downloads,['c1','c2']);
  assert.deepEqual(first.courses.map(c=>c.id).sort(),['c1','c2']);
  assert.equal(first.memberCounts.get('c1'),3);
  assert.equal(first.courses.find(c=>c.id==='c1').units[0].items[0].assessment.questions[0].correct_choice,0);
  assert.equal(first.assets.length,1);

  // 2. Second sync with identical revisions downloads ZERO blobs
  downloads.length=0;
  const second=await store.sync();
  assert.equal(second.changed,false);
  assert.deepEqual(downloads,[]);

  // 3. member_count change updates metadata in IndexedDB without re-downloading blob
  revisions=[
    {class_id:'c1',active:1,revision:1,student_revision:1,updated_at:100,member_count:5},
    {class_id:'c2',active:1,revision:1,student_revision:1,updated_at:100,member_count:0}
  ];
  const countOnly=await store.sync();
  assert.equal(countOnly.changed,true);
  assert.deepEqual(downloads,[]);
  assert.equal(countOnly.memberCounts.get('c1'),5);

  // 4. Offline hydrate reads cached teacher_data classes, memberCounts, and assets with zero network calls
  const offline=await store.hydrate();
  assert.deepEqual(offline.courses.map(c=>c.id).sort(),['c1','c2']);
  assert.equal(offline.memberCounts.get('c1'),5);
  assert.equal(offline.assets[0].id,'vid-quiz');

  // 5. c1 updates to rev 2 and c2 is unpublished -> downloads only c1, evicts c2
  downloads.length=0;
  revisions=[{class_id:'c1',active:1,revision:2,student_revision:2,updated_at:200,member_count:5}];
  blobs.set('c1',{revision:2,student_revision:2,active:1,bytes:e1v2.teacher_bytes});
  blobs.delete('c2');
  assets=[];
  const third=await store.sync();
  assert.equal(third.changed,true);
  assert.deepEqual(downloads,['c1']);
  assert.deepEqual(third.courses.map(c=>c.id),['c1']);
  assert.equal(third.courses[0].title,'ASL 101 Updated');
  assert.equal(third.assets.length,0);
});

test('createTeacherStudioStore.saveItemContent uses shared IndexedDB -> outbox -> D1 path, blocks title/publish and ended classes, and queues offline edits',async()=>{
  const lesson={
    id:'l1',type:'lesson',title:'Draft Lesson',publication_state:'draft',
    starts_at:null,ends_at:null,description:'Initial text',asset_id:null
  };
  const c1=await makeCourse('c1','ASL 101',{
    startsAt:1000,endsAt:null,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[lesson]}]
  });
  const endedCourse=await makeCourse('c-ended','ASL Ended',{
    startsAt:1000,endsAt:2000,
    units:[{id:'u-end',title:'Unit End',publication_state:'published',starts_at:1000,ends_at:null,items:[{...lesson,id:'l-end'}]}]
  });
  const e1=await encodeClass(c1,1500);
  const eEnd=await encodeClass(endedCourse,3000);

  let isOnline=true;
  const commits=[];
  const transport={
    async readRevisions(){
      return [
        {class_id:'c1',active:1,revision:1,student_revision:1,updated_at:100,member_count:2},
        {class_id:'c-ended',active:0,revision:1,student_revision:1,updated_at:100,member_count:1}
      ];
    },
    async readClass(classId){
      const bytes=classId==='c1'?e1.teacher_bytes:eEnd.teacher_bytes;
      const course=await decodeClass(bytes);
      return {class_id:classId,active:classId==='c1'?1:0,revision:1,student_revision:1,course:{...course,revision:1}};
    },
    async readAssets(){return [];},
    async commitClass(req){
      commits.push(req);
      return {save_id:req.save_id,revision:req.base_revision+1,student_revision:2,active:req.active};
    }
  };

  const storage=createMemoryClassStorage();
  const store=createTeacherStudioStore({
    accountId:'teacher-1',storage,transport,encode:encodeClass,online:()=>isOnline
  });
  await store.sync();

  // Studio rejects title and publication_state mutations (Classes owns them)
  await assert.rejects(
    ()=>store.saveItemContent('c1','l1',{title:'Renamed in Studio'},5000),
    err=>err.code==='READ_ONLY'
  );
  await assert.rejects(
    ()=>store.saveItemContent('c1','l1',{publication_state:'published'},5000),
    err=>err.code==='READ_ONLY'
  );

  // Edit description, video, and study comments from Studio -> goes through IndexedDB -> outbox -> D1
  const saved=await store.saveItemContent('c1','l1',{
    description:[{type:'paragraph',children:[{text:'Updated instructions'}]}],
    asset_id:'vid-new',
    comments:[{id:'sc-1',body:'Study note',status:'published',created_at:5000}]
  },5000);
  assert.equal(commits.length,1);
  assert.equal(commits[0].base_revision,1);
  assert.equal(saved.status,'saved');
  assert.equal(saved.revision,2);
  assert.equal(saved.item.asset_id,'vid-new');
  assert.equal(saved.item.comments.length,1);

  // Local cache reflects the saved item immediately
  const hydrated=await store.hydrate();
  const cachedLesson=hydrated.courses.find(c=>c.id==='c1').units[0].items[0];
  assert.equal(cachedLesson.asset_id,'vid-new');
  assert.equal(cachedLesson.comments[0].body,'Study note');

  // Offline Studio edit persists durably in IndexedDB (dirty) and syncs when back online
  isOnline=false;
  const offlineSaved=await store.saveItemContent('c1','l1',{
    comments:[{id:'sc-1',body:'Study note',status:'published',created_at:5000},{id:'sc-2',body:'Offline note',status:'published',created_at:5500}]
  },5500);
  assert.equal(offlineSaved.offline,true);
  assert.equal(offlineSaved.status,'pending-offline');
  assert.equal(commits.length,1);
  const offlineHydrated=await store.hydrate();
  assert.equal(offlineHydrated.courses.find(c=>c.id==='c1').units[0].items[0].comments.length,2);

  // Reconnect and flushPending commits the queued IndexedDB edit to D1
  isOnline=true;
  const flushed=await store.flushPending();
  assert.equal(flushed.length,1);
  assert.equal(flushed[0].status,'saved');
  assert.equal(commits.length,2);
  assert.equal(commits[1].base_revision,2);

  // Ended class rejects in-place edits
  await assert.rejects(
    ()=>store.saveItemContent('c-ended','l-end',{comments:[]},5000),
    err=>err.code==='READ_ONLY'
  );
});

test('linked Library items project linked_library=true and block Studio content edits while copies remain editable',async()=>{
  const linkedLesson={
    id:'l-link',type:'lesson',title:'Linked Lesson',publication_state:'draft',
    starts_at:null,ends_at:null,description:'Library text',asset_id:null,
    source:{mode:'link',library_id:'lib-1'}
  };
  const copiedLesson={
    id:'l-copy',type:'lesson',title:'Copied Lesson',publication_state:'draft',
    starts_at:null,ends_at:null,description:'Copied text',asset_id:null,
    source:{mode:'copy',library_id:'lib-1'}
  };
  const course=await makeCourse('c-lib','ASL Library Test',{
    startsAt:1000,endsAt:null,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[linkedLesson,copiedLesson]}]
  });
  const projected=projectTeacherStudioData([course],[],2000,{includeDrafts:true});
  assert.equal(projected.unit_lessons.find(l=>l.id==='l-link')?.linked_library,true);
  assert.equal(projected.unit_lessons.find(l=>l.id==='l-copy')?.linked_library,false);

  const encoded=await encodeClass(course,1500);
  const transport={
    async readRevisions(){return [{class_id:'c-lib',active:1,revision:1,student_revision:1,updated_at:100,member_count:1}];},
    async readClass(){const c=await decodeClass(encoded.teacher_bytes);return {class_id:'c-lib',active:1,revision:1,student_revision:1,course:{...c,revision:1}};},
    async readAssets(){return [];},
    async commitClass(req){return {save_id:req.save_id,class_id:req.class_id,committed_revision:req.base_revision+1,student_revision:req.base_revision+1,active:1};}
  };
  const storage=createMemoryClassStorage();
  const store=createTeacherStudioStore({
    accountId:'teacher-lib',storage,transport,encode:encodeClass
  });
  await store.sync();

  await assert.rejects(
    ()=>store.saveItemContent('c-lib','l-link',{comments:[{id:'c1',body:'Blocked'}]},2000),
    err=>err.code==='READ_ONLY'
  );
  await assert.rejects(
    ()=>store.saveItemContent('c-lib','l-link',{publication_state:'published'},2000),
    err=>err.code==='READ_ONLY'
  );
  const editedCopy=await store.saveItemContent('c-lib','l-copy',{comments:[{id:'c1',body:'Edited Copy Comment',status:'published'}]},2100);
  assert.equal(editedCopy.item.comments[0].body,'Edited Copy Comment');
});

test('Classes and Teacher Studio share the same class store and controller without losing drafts or clashing',async()=>{
  const ns=teacherClassNamespace({accountId:'teacher-shared',origin:'https://example.test'});
  const sharedStorage=createMemoryClassStorage();
  const classesStore=createClassStore(ns,{storage:sharedStorage});

  const savedClass=await makeCourse('c-saved','Saved Class',{
    startsAt:1000,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[
      {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null,description:'Hello',asset_id:null}
    ]}]
  });
  const dirtyExisting=await makeCourse('c-dirty','Dirty Class',{
    startsAt:1000,
    units:[{id:'u2',title:'Unit 2',publication_state:'published',starts_at:1000,ends_at:null,items:[
      {id:'l2',type:'lesson',title:'Lesson 2',publication_state:'published',starts_at:1000,ends_at:null,description:'Saved text',asset_id:null}
    ]}]
  });
  const unsavedNew=await makeCourse('c-new','Unsaved Local Class',{publicationState:'draft',startsAt:null,units:[]});

  await classesStore.installCleanClass('c-saved',savedClass,{revision:2,active:1,student_revision:2});
  await classesStore.installCleanClass('c-dirty',dirtyExisting,{revision:1,active:1,student_revision:1});
  await classesStore.editClass('c-dirty',{...dirtyExisting,title:'Dirty Local Edit'});
  await classesStore.editClass('c-new',unsavedNew);
  await classesStore.setOrganizerPreferences('teaching',{groupBy:'year'});

  const downloads=[];
  const commits=[];
  const studioStore=createTeacherStudioStore({
    accountId:'teacher-shared',
    origin:'https://example.test',
    storage:sharedStorage,
    encode:encodeClass,
    transport:{
      async readRevisions(){
        return [
          {class_id:'c-saved',active:1,revision:2,student_revision:2,updated_at:500,member_count:7},
          {class_id:'c-dirty',active:1,revision:2,student_revision:2,updated_at:600,member_count:3}
        ];
      },
      async readClass(id){
        downloads.push(id);
        return null;
      },
      async readAssets(){return [{id:'asset-1',filename:'a.mp4'}];},
      async commitClass(req){
        commits.push(req);
        return {save_id:req.save_id,class_id:req.class_id,revision:req.base_revision+1,student_revision:req.base_revision+1,active:req.active};
      }
    }
  });

  // Namespace matches Classes exactly
  assert.deepEqual(studioStore.namespace,ns);

  // Syncing in Studio does zero downloads for c-saved (already cached by Classes),
  // skips overwriting c-dirty, never evicts unsaved new class c-new, and reflects live working title on c-dirty.
  const synced=await studioStore.sync();
  assert.deepEqual(downloads,[]);
  assert.equal(synced.memberCounts.get('c-saved'),7);
  assert.equal(synced.courses.find(c=>c.id==='c-dirty')?.title,'Dirty Local Edit');
  assert.equal(synced.courses.find(c=>c.id==='c-new'),undefined); // Unsaved new class has no saved snapshot

  // Classes still has its unsaved local draft, unsaved new class, and organizer_preferences intact!
  const afterClasses=await classesStore.hydrate();
  assert.equal(afterClasses.classes['c-dirty'].dirty,true);
  assert.equal(afterClasses.classes['c-dirty'].working.title,'Dirty Local Edit');
  assert.equal(afterClasses.classes['c-new'].dirty,true);
  assert.equal(afterClasses.classes['c-new'].working.title,'Unsaved Local Class');
  assert.deepEqual(afterClasses.meta.organizer_preferences,{teaching:{groupBy:'year'}});
  assert.equal(afterClasses.meta.assets.length,1);

  // Studio edits pre-lock content on c-dirty through the shared controller: preserves Classes's title edit AND commits both cleanly
  const savedBoth=await studioStore.saveItemContent('c-dirty','l2',{
    comments:[{id:'sc-1',body:'Pre-lock instruction',status:'published'}]
  },2000);
  assert.equal(commits.length,1);
  assert.equal(savedBoth.course.title,'Dirty Local Edit');
  assert.equal(savedBoth.item.comments[0].body,'Pre-lock instruction');
  const finalState=await classesStore.hydrate();
  assert.equal(finalState.classes['c-dirty'].dirty,false);
  assert.equal(finalState.classes['c-dirty'].revision,2);
  assert.equal(finalState.classes['c-dirty'].saved.title,'Dirty Local Edit');
});

test('pre-lock assignment study comments are stored on the assignment itself, sanitized for students, and switch to separate comments after first student submission',async()=>{
  const a1={
    id:'a-study',type:'assignment',title:'Sign Demo',publication_state:'published',
    starts_at:1000,ends_at:null,description:'Follow the example',asset_id:'vid-main',
    group_id:'a-study',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    submission_student_ids:[],
    assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}
  };
  a1.definition_revision=await definitionRevision(a1);
  const course=await makeCourse('c-study','ASL Study',{
    startsAt:1000,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[a1]}]
  });

  // Pre-lock vs post-lock routing helper
  const assignmentEntry={id:'a-study',class_id:'c-study',class_blobs:true,is_assignment:true,publication_state:'published'};
  assert.equal(hasStudentSubmissionLock(assignmentEntry,[]),false);
  assert.equal(shouldStoreTeacherCommentInItem({item:assignmentEntry,studentThreads:[]}),true);
  assert.equal(hasStudentSubmissionLock(assignmentEntry,[{student_id:'s1',comments:[{id:'sc-1',body:'My video'}]}]),true);
  assert.equal(shouldStoreTeacherCommentInItem({item:assignmentEntry,studentThreads:[{student_id:'s1',comments:[{id:'sc-1',body:'My video'}]}]}),false);

  // Draft lesson stores study comments on the item; published lesson uses separate comments thread
  const draftLesson={id:'l-d',class_id:'c-study',class_blobs:true,is_assignment:false,publication_state:'draft'};
  const pubLesson={id:'l-p',class_id:'c-study',class_blobs:true,is_assignment:false,publication_state:'published'};
  assert.equal(shouldStoreTeacherCommentInItem({item:draftLesson,isDraftIsolated:true}),true);
  assert.equal(shouldStoreTeacherCommentInItem({item:pubLesson,isDraftIsolated:false}),false);

  // Saving pre-lock study comments through createTeacherStudioStore persists them in the class blob,
  // updates definition_revision, strips draft comments & quiz correct_choice from student_bytes,
  // and grants student_asset_ids for published study videos.
  const commits=[];
  const ns=teacherClassNamespace({accountId:'teacher-study',origin:'https://example.test'});
  const sharedStorage=createMemoryClassStorage();
  const classesStore=createClassStore(ns,{storage:sharedStorage});
  await classesStore.installCleanClass('c-study',course,{revision:1,active:1,student_revision:1});

  const studioStore=createTeacherStudioStore({
    accountId:'teacher-study',
    origin:'https://example.test',
    storage:sharedStorage,
    encode:encodeClass,
    transport:{
      async readRevisions(){return [];},
      async readClass(){return null;},
      async readAssets(){return [];},
      async commitClass(req){
        commits.push(req);
        return {class_id:req.class_id,revision:req.base_revision+1,student_revision:req.base_revision+1,active:req.active};
      }
    }
  });

  const studyComments=[
    {id:'tc-1',comment_kind:'video',body:'Example clip',asset_id:'vid-study-pub',timestamp:null,status:'published',created_at:2000},
    {id:'tc-2',comment_kind:'question',body:'Check?',asset_id:null,timestamp:4.2,status:'published',created_at:2001,question:{prompt:'Check?',choices:['A','B'],correct_choice:1}},
    {id:'tc-3',comment_kind:'video',body:'Private draft clip',asset_id:'vid-study-draft',timestamp:null,status:'draft',created_at:2002}
  ];
  const saved=await studioStore.saveItemContent('c-study','a-study',{comments:studyComments},2500);
  assert.equal(saved.item.comments.length,3);
  assert.notEqual(saved.item.definition_revision,a1.definition_revision);
  assert.equal(commits.length,1);
  assert.match(commits[0].student_asset_signature,/^[a-f0-9]{64}$/);
  assert.ok(commits[0].student_asset_ids.includes('vid-main'));
  assert.ok(commits[0].student_asset_ids.includes('vid-study-pub'));
  assert.ok(!commits[0].student_asset_ids.includes('vid-study-draft'));

  const studentDecoded=await decodeStudentClass(commits[0].student_bytes);
  const studentItem=studentDecoded.units[0].items[0];
  assert.equal(studentItem.comments.length,2);
  assert.equal(studentItem.comments.some(c=>c.id==='tc-3'),false);
  assert.equal(studentItem.comments.find(c=>c.id==='tc-2').question.correct_choice,undefined);
});

test('Studio app wires isolated draft mode without a redundant navigation panel',()=>{
  const appJs=readFileSync(new URL('../../../web/app.js',import.meta.url),'utf8');
  const discussionJs=readFileSync(new URL('../../../web/unit-discussion.js',import.meta.url),'utf8');
  const indexHtml=readFileSync(new URL('../../../web/index.html',import.meta.url),'utf8');
  const personalWorker=readFileSync(new URL('../../../cloudflare/personal-worker.js',import.meta.url),'utf8');
  assert.match(appJs,/let studioDraftTarget = null;/);
  assert.match(appJs,/function renderDraftDiscussion\(\)/);
  assert.match(appJs,/async function exitStudioDraftMode\(\)/);
  assert.match(appJs,/Return to published classes/);
  assert.match(appJs,/if \(cloudStorage && isLmsTeacher && studioDraftTarget\) return;/);
  assert.doesNotMatch(appJs,/draft-isolated-card|draft-isolated-note|exitDraftSidebar/);
  const navigationCss=readFileSync(new URL('../../../web/teacher-studio-navigation.css',import.meta.url),'utf8');
  assert.match(navigationCss,/\.workspace\.teacher-isolated-draft #video-list-panel,\s*\.workspace\.teacher-library-discussion #video-list-panel\{display:none!important\}/);
  assert.match(navigationCss,/\.workspace\.teacher-isolated-draft #unit-discussion>\.unit-comments,[\s\S]*?\{grid-row:1\/-1\}/);
  assert.match(appJs,/findTeacherDraftTarget/);
  assert.match(discussionJs,/isDraftIsolated = false/);
  assert.match(discussionJs,/onExitDraftMode = null/);
  assert.match(discussionJs,/saveUpdatedStudyComments/);

  // Regression: isolated draft/library items must never fall into studioEmptyContext
  // ("No assignments available in this unit") or overwrite the URL so refresh preserves the link.
  assert.match(appJs,/function studioUrl\(\)\s*\{\s*if \(typeof studioDraftTarget !== 'undefined' && studioDraftTarget\) return;/);
  assert.match(appJs,/if\(studioTabbed\(\)&&studioEmptyContext&&!studioDraftTarget\)/);
  assert.match(appJs,/if\(studioDraftTarget\)\{\s*studioEmptyContext=null;/);
  assert.match(appJs,/if\(studioTabbed\(\) && !\(typeof studioDraftTarget !== 'undefined' && studioDraftTarget\)\)/);
  assert.match(appJs,/studioTransition \|\| studioDraftTarget/);

  // Regression: fast startup embeds studio-user in HTML shell, checks local IndexedDB first for drafts,
  // skips /api/state on draft boot, and does not await cacheTeacherMedia before render().
  assert.match(indexHtml,/<meta name="studio-user" content="">/);
  assert.match(personalWorker,/name="studio-user" content="/);
  assert.match(appJs,/function readEmbeddedStudioUser\(\)/);
  assert.doesNotMatch(appJs,/await storage\.cacheTeacherMedia\(\[submission\(\)\?\.asset_id\]\)/);
});

test('createTeacherStudioStore.sync fetches revisions/assets and changed classes concurrently',async()=>{
  const memory=createMemoryClassStorage();
  const c1=await makeCourse('c-par-1','Parallel 1');
  const c2=await makeCourse('c-par-2','Parallel 2');
  let inFlightClasses=0,maxConcurrentClasses=0,assetsStartedBeforeRevisionsResolved=false;
  let resolveRevisions;
  const revisionsPromise=new Promise(resolve=>{resolveRevisions=resolve;});

  const store=createTeacherStudioStore({
    accountId:'teacher-par',
    origin:'https://example.test',
    storage:memory,
    transport:{
      readRevisions:()=>revisionsPromise,
      async readAssets(){
        assetsStartedBeforeRevisionsResolved=true;
        return [];
      },
      async readClass(classId){
        inFlightClasses++;
        maxConcurrentClasses=Math.max(maxConcurrentClasses,inFlightClasses);
        await new Promise(resolve=>setTimeout(resolve,15));
        inFlightClasses--;
        const course=classId==='c-par-1'?c1:c2;
        return {class_id:classId,active:1,revision:1,student_revision:1,course};
      }
    }
  });

  const syncTask=store.sync();
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(assetsStartedBeforeRevisionsResolved,true,'readAssets should start in parallel with readRevisions');
  resolveRevisions([
    {class_id:'c-par-1',active:1,revision:1,student_revision:1,updated_at:100,member_count:0},
    {class_id:'c-par-2',active:1,revision:1,student_revision:1,updated_at:100,member_count:0}
  ]);
  const result=await syncTask;
  assert.equal(result.courses.length,2);
  assert.equal(maxConcurrentClasses,2,'changed classes should download concurrently');
});

test('Teacher Studio projects student_started from activityByClass and switches Instruction vs Comment labels for lessons & assignments',async()=>{
  const quizItem={
    id:'pub-quiz',type:'assignment',title:'Published Quiz',publication_state:'published',
    starts_at:1000,ends_at:null,description:'Quiz prompt',asset_id:null,
    group_id:'pub-quiz',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
    submission_student_ids:[],
    assessment:{type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}
  };
  quizItem.definition_revision=await definitionRevision(quizItem);
  const c1=await makeCourse('c-act','ASL Activity',{
    units:[{id:'u-act',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items:[quizItem]}]
  });
  const memory=createMemoryClassStorage();
  const store=createTeacherStudioStore({
    accountId:'teacher-act',
    origin:'https://example.test',
    storage:memory,
    transport:{
      async readRevisions(){return [{class_id:'c-act',active:1,revision:1,student_revision:1,updated_at:100,member_count:3}];},
      async readAssets(){return [];},
      async readActivity(){return {'c-act':{'pub-quiz':{students_started:2,students_submitted:1}}};},
      async readClass(){return {class_id:'c-act',active:1,revision:1,student_revision:1,course:c1};}
    }
  });
  const synced=await store.sync();
  assert.deepEqual(synced.activityByClass,{'c-act':{'pub-quiz':{students_started:2,students_submitted:1}}});

  const projected=projectTeacherStudioData(synced.courses,synced.assets,Date.now(),{
    memberCounts:synced.memberCounts,
    activityByClass:synced.activityByClass
  });
  const quiz=projected.assignments.find(a=>a.id==='pub-quiz');
  assert.equal(quiz.students_started,2);
  assert.equal(quiz.students_submitted,1);
  assert.equal(quiz.student_started,true);

  const {hasStudentSubmissionLock,shouldStoreTeacherCommentInItem,composerModeLabels}=await import('../../../web/unit-discussion.js');
  // Student start locks the assignment even before any thread comment exists
  assert.equal(hasStudentSubmissionLock(quiz,[]),true);
  assert.equal(shouldStoreTeacherCommentInItem({item:quiz,studentThreads:[]}),false);

  // Unlocked assignment and draft lesson both use Instruction mode labels
  const unlockedAssign={...quiz,student_started:false,students_started:0};
  assert.equal(shouldStoreTeacherCommentInItem({item:unlockedAssign,studentThreads:[]}),true);
  const draftLesson={id:'l-draft',class_id:'c-act',class_blobs:true,is_assignment:false,publication_state:'draft'};
  assert.equal(shouldStoreTeacherCommentInItem({item:draftLesson,studentThreads:[],isDraftIsolated:true}),true);
  const pubLesson={id:'l-pub',class_id:'c-act',class_blobs:true,is_assignment:false,publication_state:'published'};
  assert.equal(shouldStoreTeacherCommentInItem({item:pubLesson,studentThreads:[],isDraftIsolated:false}),false);

  const instrLabels=composerModeLabels({isStudyMaterial:true,hasVideo:false});
  assert.equal(instrLabels.openButton,'+ Add instructions');
  assert.equal(instrLabels.stageButton,'Add timestamped instructions');
  assert.equal(composerModeLabels({isStudyMaterial:true,hasVideo:true}).heading,'Add timestamped instructions');
  assert.equal(instrLabels.recordButton,'Record instruction video');
  assert.equal(instrLabels.uploadButton,'Upload instruction video');

  const commentLabels=composerModeLabels({isStudyMaterial:false,hasVideo:false});
  assert.equal(commentLabels.openButton,'+ Add comment');
  assert.equal(commentLabels.stageButton,'Add timestamped comment');
  assert.equal(commentLabels.recordButton,'Record video comment');
  assert.equal(commentLabels.uploadButton,'Upload video comment');

  const {readFileSync}=await import('node:fs');
  const discussionSrc=readFileSync(new URL('../../../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(discussionSrc,/instruction \? ' is-instruction' : ' is-discussion-comment'/);
  assert.doesNotMatch(discussionSrc,/unit-instruction-badge/);
});





test('Teacher Studio standalone composer replaces the stage and does not inherit video timestamps or reply targets',async()=>{
  const {readFileSync}=await import('node:fs');
  const src=readFileSync(new URL('../../../web/unit-discussion.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../../../web/unit-lesson-view.css',import.meta.url),'utf8');
  assert.match(src,/\[data-open-composer\]'\)\.onclick = \(\) => openComposer\(\{focus: true, standalone: true\}\)/);
  assert.match(src,/\[data-feedback\]'\)\.onclick = event => \{/);
  assert.match(src,/if\(canEvaluateVideo\(\)\)\{openTeacherEvaluation\(true\);return;\}/);
  assert.match(src,/openComposer\(\{focus: true, instruction: isTeacher && isInstructionVideo\(\) && usesStudyComments\(selected, blobState\)\}\)/);
  assert.match(src,/classList\.toggle\('composer-standalone', standalone\)/);
  assert.match(src,/if \(standalone\) player\.pause\(\)/);
  assert.match(src,/classList\.remove\('composer-open', 'composer-standalone'\)/);
  assert.match(src,/composerHasVideo = \(\) => !draft\(\)\?\.standalone && hasStageVideo\(\)/);
  assert.match(src,/function resolveCommentTimestamp\(entryDraft, isQuizQuestion\) \{\s*if \(composerHasVideo\(\)\) return entryDraft\.timestamp;\s*return isQuizQuestion \? Math\.floor\(player\.currentTime \|\| 0\) : null;/);
  assert.match(src,/timestamp: resolveCommentTimestamp\(entryDraft, isQuizQuestion\)/);
  assert.match(src,/function resolveCommentParentId\(entryDraft, effectiveReplyTarget, isQuizQuestion\) \{\s*if \(entryDraft\.parentId\) return entryDraft\.parentId;\s*if \(\(!entryDraft\.standalone \|\| isQuizQuestion\) && !effectiveReplyTarget/);
  assert.match(src,/parentCommentId = resolveCommentParentId\(entryDraft, effectiveReplyTarget, isQuizQuestion\)/);
  assert.match(src,/effectiveReplyTarget = isTeacher && !entryDraft\.standalone/);
  assert.match(css,/\.unit-watch\.composer-standalone>:is\([^\n]*\.unit-player[^\n]*\)\{\s*display:none!important/);
  const {saveComposerDraft,loadComposerDraft}=await import('../../../web/studio-draft-state.js');
  const memory=new Map();
  const storage={setItem:(k,v)=>memory.set(k,v),getItem:k=>memory.get(k),removeItem:k=>memory.delete(k)};
  saveComposerDraft(storage,'teacher','assignment:example',{body:'New instructions',standalone:true,timestamp:null});
  assert.equal(loadComposerDraft(storage,'teacher','assignment:example').standalone,true);
});

test('createTeacherStudioStore.sync consumes inline activity from readRevisions without calling readActivity',async()=>{
  const c1=await makeCourse('c-inline','ASL Inline Activity');
  let readActivityCalls=0;
  const store=createTeacherStudioStore({
    accountId:'teacher-inline',
    origin:'https://example.test',
    storage:createMemoryClassStorage(),
    transport:{
      async readRevisions(){
        return [{
          class_id:'c-inline',
          active:1,
          revision:1,
          student_revision:1,
          updated_at:100,
          member_count:4,
          activity:{a1:{students_started:3,students_submitted:2}}
        }];
      },
      async readAssets(){return [];},
      async readActivity(){
        readActivityCalls++;
        return {};
      },
      async readClass(){return {class_id:'c-inline',active:1,revision:1,student_revision:1,course:c1};}
    }
  });
  const synced=await store.sync();
  assert.equal(readActivityCalls,0,'readActivity should not be called when readRevisions includes inline activity');
  assert.deepEqual(synced.activityByClass,{'c-inline':{a1:{students_started:3,students_submitted:2}}});
});

test('createTeacherStudioStore.sync skips readAssets on warm sync when class revisions are unchanged',async()=>{
  const c1v1=await makeCourse('c-assets','ASL Assets');
  const c1v2=await makeCourse('c-assets','ASL Assets v2');
  let revisions=[{class_id:'c-assets',active:1,revision:1,student_revision:1,updated_at:100,member_count:2,activity:{}}];
  let currentCourse=c1v1;
  let assets=[{id:'vid-1',filename:'v1.mp4',mime:'video/mp4',url:'/media/vid-1'}];
  let readAssetsCalls=0;

  const store=createTeacherStudioStore({
    accountId:'teacher-assets-cache',
    origin:'https://example.test',
    storage:createMemoryClassStorage(),
    transport:{
      async readRevisions(){return revisions;},
      async readAssets(){readAssetsCalls++;return assets;},
      async readClass(classId){return {class_id:classId,active:1,revision:revisions[0].revision,student_revision:revisions[0].student_revision,course:currentCourse};}
    }
  });

  // 1. Cold start fetches assets once
  const first=await store.sync();
  assert.equal(readAssetsCalls,1);
  assert.deepEqual(first.assets.map(a=>a.id),['vid-1']);

  // 2. Warm sync with unchanged class revision (even if member_count changes) skips readAssets
  revisions=[{class_id:'c-assets',active:1,revision:1,student_revision:1,updated_at:101,member_count:3,activity:{}}];
  const second=await store.sync();
  assert.equal(readAssetsCalls,1,'readAssets should not be called when no class revisions changed');
  assert.deepEqual(second.assets.map(a=>a.id),['vid-1']);

  // 3. Revision change refreshes assets
  revisions=[{class_id:'c-assets',active:1,revision:2,student_revision:2,updated_at:200,member_count:3,activity:{}}];
  currentCourse=c1v2;
  assets=[{id:'vid-1',filename:'v1.mp4',mime:'video/mp4',url:'/media/vid-1'},{id:'vid-2',filename:'v2.mp4',mime:'video/mp4',url:'/media/vid-2'}];
  const third=await store.sync();
  assert.equal(readAssetsCalls,2,'readAssets should refresh when a class revision changes');
  assert.deepEqual(third.assets.map(a=>a.id),['vid-1','vid-2']);

  // 4. Explicit forceAssets refreshes even with unchanged revisions
  const fourth=await store.sync({forceAssets:true});
  assert.equal(readAssetsCalls,3,'forceAssets should bypass cached assets');
  assert.deepEqual(fourth.assets.map(a=>a.id),['vid-1','vid-2']);
});
