import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';
import {definitionRevision} from '../../shared/classes-data/model.js';

function makeCourse({
  id='c1',
  ends_at=null,
  items=[
    {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:1000,ends_at:null,description:'Initial',asset_id:null},
    {
      id:'a1',type:'assignment',title:'Assignment 1',publication_state:'published',starts_at:1000,ends_at:null,
      description:'Prompt',asset_id:'vid-1',
      group_id:'a1',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,
      submission_student_ids:[],
      assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}
    }
  ]
}={}){
  return {
    id,title:'ASL 101',publication_state:'published',starts_at:1000,ends_at,revision:1,
    timezone:'UTC',deadline_time:'23:59',
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:null,items}]
  };
}

function makeHarness(t,{withCommit=true}={}){
  const namespace=teacherClassNamespace({accountId:t.name,origin:'https://example.test'});
  const storage=createMemoryClassStorage();
  const classes=createClassStore(namespace,{storage});
  const commits=[];
  const transport={
    async readRevisions(){return [];},
    async readClass(){return null;},
    async readAssets(){return [];},
    ...(withCommit?{
      async commitClass(req){
        commits.push(req);
        return {save_id:req.save_id,class_id:req.class_id,revision:req.base_revision+1,student_revision:req.base_revision+1,active:req.active};
      }
    }:{})
  };
  const encode=async course=>({
    teacher_bytes:new Uint8Array([1]),
    student_bytes:new Uint8Array([2]),
    active:1,
    student_asset_ids:[],
    student_asset_signature:'sig',
    course
  });
  const store=createTeacherStudioStore({namespace,storage,transport,encode,online:()=>true});
  t.after(()=>{store.close();classes.close();});
  return {classes,storage,store,commits};
}

test('saveItemContent preserves description clearing, video replacement timestamps, comment cloning, and validation errors',async t=>{
  const {classes,store,commits}=makeHarness(t);
  await classes.installCleanClass('c1',makeCourse(),{revision:1,active:1,student_revision:1});

  // Setting initial video from null does not mark video_replaced_at.
  const firstVideo=await store.saveItemContent('c1','l1',{asset_id:'vid-a',description:'Updated'},2000);
  assert.equal(firstVideo.status,'saved');
  assert.equal(firstVideo.item.asset_id,'vid-a');
  assert.equal(firstVideo.item.video_replaced_at,undefined);
  assert.equal(firstVideo.item.description,'Updated');
  assert.equal(commits.length,1);

  // Saving the same asset_id does not set video_replaced_at.
  const sameVideo=await store.saveItemContent('c1','l1',{asset_id:'vid-a',description:''},2500);
  assert.equal(sameVideo.item.asset_id,'vid-a');
  assert.equal(sameVideo.item.video_replaced_at,undefined);
  assert.equal(sameVideo.item.description,'');
  assert.equal(commits.length,2);

  // Replacing an existing asset_id sets video_replaced_at to now.
  const replaced=await store.saveItemContent('c1','l1',{asset_id:'vid-b',description:null},3000);
  assert.equal(replaced.item.asset_id,'vid-b');
  assert.equal(replaced.item.video_replaced_at,3000);
  assert.equal(replaced.item.description,null);
  assert.equal(commits.length,3);

  // Explicitly clearing an existing asset_id normalizes to null and records video_replaced_at.
  const cleared=await store.saveItemContent('c1','l1',{asset_id:''},3500);
  assert.equal(cleared.item.asset_id,null);
  assert.equal(cleared.item.video_replaced_at,3500);
  assert.equal(commits.length,4);

  // Comments array is defensively cloned; mutating caller input does not alter stored state.
  const inputComments=[{id:'c-1',body:'Note',nested:{flag:true}}];
  const savedComments=await store.saveItemContent('c1','l1',{comments:inputComments},4000);
  inputComments[0].body='Mutated';
  inputComments[0].nested.flag=false;
  inputComments.push({id:'c-extra',body:'Extra'});
  const hydrated=await store.hydrate();
  const storedLesson=hydrated.courses[0].units[0].items[0];
  assert.equal(savedComments.item.definition_revision,undefined);
  assert.deepEqual(storedLesson.comments,[{id:'c-1',body:'Note',nested:{flag:true}}]);

  // Invalid comments fail without writing.
  const commitsBeforeInvalid=commits.length;
  for(const bad of ['not-an-array',null,{id:'c-1'}]){
    await assert.rejects(
      ()=>store.saveItemContent('c1','l1',{comments:bad},4500),
      err=>err.code==='INVALID_REQUEST'
    );
  }
  assert.equal(commits.length,commitsBeforeInvalid);
});

test('saveItemContent handles appendComment replay without a second write, rejects missing IDs and dirty records, and updates assignment definition_revision',async t=>{
  const {classes,store,commits}=makeHarness(t);
  const course=makeCourse();
  course.units[0].items[1].definition_revision=await definitionRevision(course.units[0].items[1]);
  const initialRevision=course.units[0].items[1].definition_revision;
  await classes.installCleanClass('c1',course,{revision:1,active:1,student_revision:1});

  // Missing comment ID rejects before committing.
  for(const bad of [null,{},{id:''}]){
    await assert.rejects(
      ()=>store.saveItemContent('c1','a1',{appendComment:bad},2000),
      err=>err.code==='INVALID_REQUEST'
    );
  }
  assert.equal(commits.length,0);

  // First append clones the comment, commits once, and updates assignment definition_revision.
  const comment={id:'cm-1',body:'First clip',meta:{ok:true}};
  const appended=await store.saveItemContent('c1','a1',{appendComment:comment},2100);
  comment.body='Mutated';
  comment.meta.ok=false;
  assert.equal(appended.status,'saved');
  assert.equal(appended.revision,2);
  assert.equal(commits.length,1);
  assert.deepEqual(appended.item.comments,[{id:'cm-1',body:'First clip',meta:{ok:true}}]);
  assert.notEqual(appended.item.definition_revision,initialRevision);
  assert.equal(appended.item.definition_revision,await definitionRevision(appended.item));

  // Replay with the same comment ID returns unchanged without a second commit or revision bump.
  const replay=await store.saveItemContent('c1','a1',{appendComment:{id:'cm-1',body:'Duplicate attempt'}},2200);
  assert.equal(replay.status,'clean');
  assert.equal(replay.revision,2);
  assert.equal(commits.length,1);
  assert.deepEqual(replay.item.comments,[{id:'cm-1',body:'First clip',meta:{ok:true}}]);
  assert.equal(replay.item.definition_revision,appended.item.definition_revision);

  // Dirty-record guard still blocks appendComment without committing.
  await classes.editClass('c1',{...appended.course,title:'Unsaved Classes Title'});
  await assert.rejects(
    ()=>store.saveItemContent('c1','a1',{appendComment:{id:'cm-2',body:'Blocked by dirty'}},2300),
    err=>err.code==='SAVE_PENDING'
  );
  assert.equal(commits.length,1);
});

test('saveItemContent retains pre-transaction Classes-owned rejections and store boundary guards',async t=>{
  const {classes,store}=makeHarness(t);
  await classes.installCleanClass('c1',makeCourse(),{revision:1,active:1,student_revision:1});

  // Title/publication_state reject before lookup even for a non-existent class.
  await assert.rejects(
    ()=>store.saveItemContent('missing-class','missing-item',{title:'Nope'},1000),
    err=>err.code==='READ_ONLY'
  );
  await assert.rejects(
    ()=>store.saveItemContent('missing-class','missing-item',{publication_state:'draft'},1000),
    err=>err.code==='READ_ONLY'
  );

  // Missing class and missing item return NOT_FOUND.
  await assert.rejects(
    ()=>store.saveItemContent('missing-class','l1',{description:'x'},1000),
    err=>err.code==='NOT_FOUND'
  );
  await assert.rejects(
    ()=>store.saveItemContent('c1','missing-item',{description:'x'},1000),
    err=>err.code==='NOT_FOUND'
  );

  // Missing commitClass transport returns UNSUPPORTED.
  const noCommit=makeHarness(t,{withCommit:false});
  await assert.rejects(
    ()=>noCommit.store.saveItemContent('c1','l1',{description:'x'},1000),
    err=>err.code==='UNSUPPORTED'
  );
});
