import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {AUTHORING_LOCK_PREFIX, authoringKey, isAuthoringLocked} from '../../web/studio-authoring.js';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {commentDisplayText,createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

function instructionPatch(text,classId='class-1',itemId='lesson-1'){
  return {comments:[{
    id:'instruction-'+itemId,owner:{scope:'class',classId,itemId},authorId:'teacher-1',authorRole:'teacher',
    purpose:'instruction',status:'published',content:{richText:createRichTextParagraph(text),videos:[]},
    parentId:null,videoInstanceId:null,timestampMs:null,createdAt:1000,updatedAt:1000
  }]};
}

function createMockGate(initial=true){
  let active=false;
  return {
    async acquire(){active=initial;return active;},
    release(){active=false;},
    lose(){active=false;},
    snapshot(){return {active};}
  };
}

function createMockLocks(){
  const held=new Set();
  return {
    hold(name){held.add(name);},
    release(name){held.delete(name);},
    async request(name,options,cb){
      if(options?.ifAvailable&&held.has(name))return cb(null);
      return cb({name});
    }
  };
}

function makeSavedCourse(id='class-1'){
  return {
    id,
    title:'ASL 101',
    publication_state:'published',
    units:[{
      id:'unit-1',
      title:'Unit 1',
      publication_state:'published',
      items:[
        {id:'lesson-1',type:'lesson',title:'Lesson 1',publication_state:'published',...instructionPatch('Initial',id)},
        {id:'assign-1',type:'assignment',title:'Assignment 1',publication_state:'published',...instructionPatch('Prompt',id,'assign-1')}
      ]
    }]
  };
}

test('Classes adapter instructional patch preserves offline edits, lost-ack replay identity, and blocks conflicts/rejections', async () => {
  const namespace=teacherClassNamespace({accountId:'teacher-1',origin:'http://localhost'});
  const storage=createMemoryClassStorage();
  const store=createClassStore(namespace,{storage});
  let isOnline=false;
  let commitAttempts=0;
  const seenSaveIds=[];
  let nextCommitBehavior='lost-ack';

  const savedCourse=makeSavedCourse();
  const transport={
    readRevisions:async()=>[{class_id:'class-1',revision:1,active:1,student_revision:0,activity:{'assign-1':{students_started:0,students_submitted:0}}}],
    readClass:async()=>({class_id:'class-1',revision:1,active:1,student_revision:0,course:structuredClone(savedCourse)}),
    commitClass:async req=>{
      commitAttempts++;
      seenSaveIds.push(req.save_id);
      if(nextCommitBehavior==='lost-ack'){
        throw Object.assign(new Error('Network dropped after write'),{code:'NETWORK'});
      }
      if(nextCommitBehavior==='rejected'){
        throw Object.assign(new Error('Validation rejected'),{status:422,code:'INVALID_EDIT'});
      }
      return {revision:(req.base_revision??1)+1,active:1,student_revision:0,accepted_at:Date.now()};
    }
  };

  const gate=createMockGate(true);
  const adapter=createClassesAdapter({
    namespace,
    store,
    transport,
    prepareSave:record=>({class_id:record.class_id,base_revision:record.revision,save_id:crypto.randomUUID(),action:'save',active:1,teacher_bytes:new Uint8Array([1]),student_bytes:null}),
    gate,
    autosave:true,
    online:()=>isOnline
  });

  // Load online first to hydrate saved class at revision 1.
  isOnline=true;
  await adapter.load();

  // Go offline and patch lesson instructional content.
  isOnline=false;
  const target={accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'};
  const offlineRes=await adapter.patchInstructionalContent(target,instructionPatch('Edited offline'));
  assert.equal(offlineRes.unchanged,false);
  assert.equal(commentDisplayText(offlineRes.item.comments[0]),'Edited offline');
  assert.equal(adapter.snapshot().classStates['class-1'].dirty,true);
  assert.equal(commitAttempts,0);

  // Come back online: first save loses acknowledgement, creating a pending outbox with retry identity.
  isOnline=true;
  await adapter.save('class-1');
  assert.equal(commitAttempts,1);
  assert.equal(adapter.snapshot().classStates['class-1'].pending,true);

  // While outbox is pending, another instructional patch must be rejected to preserve retry identity.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(target,instructionPatch('Overwrite during pending')),
    err=>err.code==='SAVE_PENDING'
  );

  // Replay succeeds with the exact same save_id.
  nextCommitBehavior='ok';
  await adapter.save('class-1');
  assert.equal(commitAttempts,2);
  assert.equal(seenSaveIds[0],seenSaveIds[1]);
  assert.equal(adapter.snapshot().classStates['class-1'].revision,2);

  // Rejected save blocks further patches until corrected.
  nextCommitBehavior='rejected';
  await adapter.patchInstructionalContent(target,instructionPatch('Will be rejected'));
  assert.equal(adapter.snapshot().classStates['class-1'].rejected!==null,true);
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(target,instructionPatch('Blocked by rejection')),
    err=>err.code==='SAVE_PENDING'
  );
  await adapter.correctRejected('class-1');
  assert.equal(adapter.snapshot().classStates['class-1'].rejected,null);

  adapter.close();
});

test('Classes adapter enforces protected assignment safeguards, linked ancestry, stale callbacks, and ownership loss', async () => {
  const namespace=teacherClassNamespace({accountId:'teacher-1',origin:'http://localhost'});
  const store=createClassStore(namespace,{storage:createMemoryClassStorage()});
  const savedCourse=makeSavedCourse();
  const linkedCourse={
    ...makeSavedCourse('class-linked'),
    units:[{
      id:'unit-linked',
      title:'Linked Unit',
      reuse_mode:'link',
      library_id:'lib-1',
      items:[{id:'lesson-linked',type:'lesson',title:'Linked Lesson',comments:[]}]
    }]
  };
  const endedCourse={
    ...makeSavedCourse('class-ended'),
    archived_at:1700000000000
  };

  const gate=createMockGate(true);
  const adapter=createClassesAdapter({
    namespace,
    store,
    gate,
    autosave:false,
    online:()=>true,
    transport:{
      readRevisions:async()=>[
        {class_id:'class-1',revision:1,active:1,student_revision:0,activity:{'assign-1':{students_started:0,students_submitted:0}}},
        {class_id:'class-linked',revision:1,active:1,student_revision:0},
        {class_id:'class-ended',revision:1,active:0,student_revision:0}
      ],
      readClass:async id=>({
        class_id:id,revision:1,active:id==='class-ended'?0:1,student_revision:0,
        course:structuredClone(id==='class-1'?savedCourse:id==='class-linked'?linkedCourse:endedCourse)
      }),
      commitClass:async()=>({revision:2,active:1,student_revision:0})
    }
  });
  await adapter.load();

  // Missing class is rejected.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'missing-class',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('Missing class','missing-class')
    ),
    err=>err.code==='NOT_FOUND'
  );

  // Ended or archived class is rejected.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-ended',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('Ended class','class-ended')
    ),
    err=>err.code==='READ_ONLY'
  );

  // Missing item is rejected.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'missing-item',kind:'lesson'},
      instructionPatch('Missing item','class-1','missing-item')
    ),
    err=>err.code==='NOT_FOUND'
  );

  // Cached zero-start count must NEVER grant permission for protected assignment writes.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'assign-1',kind:'assignment'},
      instructionPatch('Unauthorized protected edit','class-1','assign-1')
    ),
    err=>err.code==='PROTECTED_WRITE_DISABLED'
  );

  // Linked ancestry is rejected.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-linked',unitId:'unit-linked',itemId:'lesson-linked',kind:'lesson'},
      instructionPatch('Cannot edit linked','class-linked','lesson-linked')
    ),
    err=>err.code==='READ_ONLY'
  );

  // Stale callback rejected before and after async work.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('Stale'),
      {isActive:()=>false}
    ),
    err=>err.code==='STALE_SESSION'
  );
  let activeChecks=0;
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('Stale after async'),
      {isActive:()=>(++activeChecks)===1}
    ),
    err=>err.code==='STALE_SESSION'
  );

  // Account mismatch rejected.
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'other-teacher',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('Wrong account')
    ),
    err=>err.code==='READ_ONLY'
  );

  // Ownership loss rejected.
  gate.lose();
  await assert.rejects(
    ()=>adapter.patchInstructionalContent(
      {accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'},
      instructionPatch('After ownership loss')
    ),
    err=>err.code==='READ_ONLY'
  );

  adapter.close();
});

test('Legacy teacher-studio-store blocks simultaneous instructional writes while Classes authoring lock is held', async () => {
  const locks=createMockLocks();
  const source={accountId:'teacher-1',workspace:'classes',documentId:'class-1',nodeId:'lesson-1'};
  const lockName=AUTHORING_LOCK_PREFIX+authoringKey(source);

  assert.equal(await isAuthoringLocked(source,locks),false);
  locks.hold(lockName);
  assert.equal(await isAuthoringLocked(source,locks),true);

  const store=createTeacherStudioStore({
    accountId:'teacher-1',
    origin:'http://localhost',
    storage:createMemoryClassStorage(),
    locks,
    transport:{
      readRevisions:async()=>[],
      readClass:async()=>null,
      commitClass:async()=>({revision:2,active:1,student_revision:0})
    }
  });

  await assert.rejects(
    ()=>store.saveItemContent('class-1','lesson-1',{description:'Simultaneous legacy write'}),
    err=>err.code==='AUTHORING_LOCKED'
  );

  locks.release(lockName);
  assert.equal(await isAuthoringLocked(source,locks),false);
  store.close();
});

test('CloudflareStorage.findTeacherDraftTarget blocks draft resolution while Classes authoring lock is held', async () => {
  const locks=createMockLocks();
  const storage=new CloudflareStorage();
  storage.user={id:'teacher-1'};
  const draftCourse={
    id:'class-1',
    title:'ASL 101',
    publication_state:'draft',
    units:[{
      id:'unit-1',
      title:'Unit 1',
      publication_state:'draft',
      items:[{id:'lesson-1',type:'lesson',title:'Draft Lesson',publication_state:'draft',...instructionPatch('Initial')}]
    }]
  };
  storage.teacherClassStore={
    async hydrate(){
      return {courses:[draftCourse],assets:[],memberCounts:{},activityByClass:{}};
    }
  };
  const query={classId:'class-1',unitId:'unit-1',lessonId:'lesson-1'};

  const unlocked=await storage.findTeacherDraftTarget(query,locks);
  assert.equal(unlocked?.isDraft,true);
  assert.equal(unlocked?.item?.id,'lesson-1');

  const lockName=AUTHORING_LOCK_PREFIX+authoringKey({
    accountId:'teacher-1',
    workspace:'classes',
    documentId:'class-1',
    nodeId:'lesson-1'
  });
  locks.hold(lockName);
  assert.equal(await storage.findTeacherDraftTarget(query,locks),null);

  locks.release(lockName);
  assert.equal((await storage.findTeacherDraftTarget(query,locks))?.item?.id,'lesson-1');
  assert.equal(await storage.findTeacherDraftTarget({classId:'class-1',unitId:'unit-1',lessonId:'missing'},locks),null);
});
