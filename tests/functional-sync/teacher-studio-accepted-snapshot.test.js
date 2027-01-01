import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';

const makeCourse=(id,{title=id,asset='accepted-video',publication='published'}={})=>({
  id,title,publication_state:publication,starts_at:1000,ends_at:null,revision:1,
  timezone:'UTC',deadline_time:'23:59',tags:['spring'],favorite:true,
  units:[{id:'unit-'+id,title:'Unit',publication_state:'published',starts_at:1000,ends_at:null,
    items:[{id:'lesson-'+id,type:'lesson',title:'Lesson',publication_state:'published',
      starts_at:1000,ends_at:null,description:'Instructions',asset_id:asset}]}]
});

function makeFixture(t){
  const namespace=teacherClassNamespace({accountId:t.name,origin:'https://example.test'});
  const storage=createMemoryClassStorage();
  const classes=createClassStore(namespace,{storage});
  const rows=new Map();
  const assets=[{id:'accepted-video',filename:'accepted.mp4'}];
  const calls={revisions:0,assets:0,downloads:[],commits:[]};
  const responses=new Map();
  const studio=createTeacherStudioStore({namespace,storage,online:()=>true,transport:{
    async readRevisions(){
      calls.revisions++;
      return Object.assign([...rows.values()],{assets_revision:4,inactive_classes_revision:1});
    },
    async readAssets(){calls.assets++;return {assets,assets_revision:4};},
    async readClass(id){calls.downloads.push(id);throw Error('Unexpected download for '+id);},
    async commitClass(request){
      calls.commits.push(request.class_id);
      const response=responses.get(request.class_id);
      if(response instanceof Error)throw response;
      assert.equal(response,'accept');
      const receipt={save_id:request.save_id,revision:request.base_revision+1,active:1};
      if(request.action==='delete'){
        rows.delete(request.class_id);
        return {...receipt,deleted:true};
      }
      const row=rows.get(request.class_id);
      rows.set(request.class_id,{...row,revision:receipt.revision});
      return receipt;
    }
  }});
  t.after(()=>{studio.close();classes.close();});
  const rowFor=id=>({class_id:id,active:1,revision:1,member_count:7,updated_at:100,
    activity:{['lesson-'+id]:{students_started:2}}});
  async function install(course){
    rows.set(course.id,rowFor(course.id));
    await classes.installCleanClass(course.id,course,{revision:1,member_count:7,updated_at:100});
  }
  async function freeze(id){
    await classes.freezeClassSave(id,record=>({
      class_id:id,base_revision:record.revision,save_id:'save-'+id,
      ...(record.marked_for_deletion?{action:'delete'}:{
        action:'save',active:1,teacher_bytes:new Uint8Array([1]),student_bytes:new Uint8Array([2])
      })
    }));
  }
  return {classes,storage,studio,rows,assets,calls,responses,rowFor,install,freeze};
}

const find=(snapshot,id)=>snapshot.courses.find(course=>course.id===id);
const ids=snapshot=>snapshot.courses.map(course=>course.id).sort();

test('accepted hydration and sync preserve saved content, metadata and pending local work',async t=>{
  const {classes,studio,storage,rows,assets,calls,install,rowFor}=makeFixture(t);
  const edited=makeCourse('edited');
  const deleted=makeCourse('deleted');
  const draft=makeCourse('draft',{publication:'draft'});
  const legacy=makeCourse('legacy');
  const workingOnly=makeCourse('new');
  for(const course of [edited,deleted,draft])await install(course);

  // Historical Teacher Studio cache: course was written only by download or
  // after a successful commit, before working/saved records were introduced.
  rows.set(legacy.id,rowFor(legacy.id));
  await storage.updateClass(legacy.id,()=>({...rowFor(legacy.id),course:legacy}));
  await classes.editClass(edited.id,makeCourse(edited.id,{title:'Private edit',asset:'private-video'}));
  await classes.markClassForDeletion(deleted.id);
  await classes.editClass(workingOnly.id,workingOnly);

  const expected=[deleted.id,draft.id,edited.id,legacy.id].sort();
  const before=await storage.readAll();
  const baseline=await studio.hydrate();
  const accepted=await studio.hydrate({acceptedOnly:true});
  assert.deepEqual(ids(baseline),[draft.id,edited.id,legacy.id].sort());
  assert.deepEqual(ids(accepted),expected);
  assert.deepEqual(find(accepted,edited.id),edited);
  assert.equal(find(baseline,edited.id).units[0].items[0].asset_id,'private-video');
  assert.deepEqual(find(accepted,deleted.id),deleted);
  assert.deepEqual(find(accepted,legacy.id),legacy);
  assert.equal(find(accepted,draft.id).publication_state,'draft');
  assert.deepEqual(await storage.readAll(),before);
  assert.deepEqual(calls,{revisions:0,assets:0,downloads:[],commits:[]});

  const ordinary=await studio.sync();
  const synced=await studio.sync({acceptedOnly:true});
  assert.deepEqual(ids(ordinary),ids(baseline));
  assert.deepEqual(ids(synced),expected);
  assert.deepEqual(find(synced,edited.id),edited);
  assert.deepEqual(find(synced,deleted.id),deleted);
  assert.deepEqual(synced.assets,assets);
  assert.deepEqual(synced.memberCounts,new Map(expected.map(id=>[id,7])));
  assert.deepEqual(synced.activityByClass,ordinary.activityByClass);
  assert.deepEqual(synced.activityByClass[edited.id],{['lesson-'+edited.id]:{students_started:2}});
  assert.ok(synced.lastSyncedAt>0);
  assert.equal(synced.changed,false);
  assert.equal(synced.synced,true);
  assert.deepEqual(calls,{revisions:2,assets:1,downloads:[],commits:[]});
  assert.deepEqual((await studio.hydrate({acceptedOnly:true})).assets,assets);
  assert.deepEqual((await storage.readAll()).classes,before.classes);
});

test('accepted sync retains rejected, conflicted and unconfirmed changes until acknowledgment',async t=>{
  const {classes,studio,storage,rows,calls,responses,install,freeze}=makeFixture(t);
  const originals=['reject','conflict','update','delete','retry'].map(id=>makeCourse(id));
  for(const course of originals){
    await install(course);
    if(course.id==='delete')await classes.markClassForDeletion(course.id);
    else await classes.editClass(course.id,{...course,title:'Edited '+course.id});
    await freeze(course.id);
  }
  responses.set('reject',Object.assign(Error('Invalid content'),{status:422}));
  responses.set('conflict',Object.assign(Error('Changed remotely'),{status:409,code:'WORKSPACE_CHANGED'}));
  rows.set('conflict',{...rows.get('conflict'),revision:2});
  responses.set('update','accept');
  responses.set('delete','accept');
  responses.set('retry',Object.assign(Error('Connection lost'),{status:503}));

  const initial=await studio.hydrate({acceptedOnly:true});
  assert.deepEqual(initial.courses,originals);
  await studio.flushPending();
  const accepted=await studio.sync({acceptedOnly:true});
  assert.deepEqual(ids(accepted),['conflict','reject','retry','update']);
  assert.deepEqual(find(accepted,'update'),{...originals[2],title:'Edited update',revision:2});
  for(const id of ['reject','conflict','retry']){
    assert.deepEqual(find(accepted,id),originals.find(course=>course.id===id));
  }
  const persisted=await storage.readAll();
  assert.equal(persisted.classes.reject.outbox.status,'rejected');
  assert.equal(persisted.classes.conflict.outbox.status,'conflict');
  assert.equal(persisted.classes.retry.outbox.status,'pending');
  assert.equal(persisted.classes.update.outbox,null);
  assert.equal(persisted.classes.delete,undefined);
  assert.deepEqual(calls.commits,originals.map(course=>course.id));
  assert.deepEqual(calls.downloads,[]);

  // The default and explicit false retain the legacy working view.
  const ordinary=await studio.hydrate({acceptedOnly:false});
  assert.equal(find(ordinary,'reject').title,'Edited reject');
  assert.equal(find(ordinary,'conflict').title,'Edited conflict');
  assert.equal(find(ordinary,'retry').title,'Edited retry');
  assert.deepEqual(await studio.hydrate(),ordinary);
  assert.deepEqual((await studio.hydrate({acceptedOnly:true})).courses,accepted.courses);

  responses.set('retry','accept');
  await studio.flushPending();
  const next=await studio.sync({acceptedOnly:true});
  assert.deepEqual(find(next,'retry'),{...originals[4],title:'Edited retry',revision:2});
  assert.deepEqual(calls.commits,[...originals.map(course=>course.id),'retry']);
  assert.deepEqual(calls.downloads,[]);
  assert.equal(calls.assets,1);
  assert.deepEqual((await studio.hydrate({acceptedOnly:true})).courses,next.courses);
});
