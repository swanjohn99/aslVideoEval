import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {studioConnectivity} from '../../web/studio-connectivity.js';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';

const name='Evaluation loads show only accepted published content and keep explicit draft lookups on working data';
const message='RED-GREEN: '+name;

const makeCourse=(id,{publication='published',description='Accepted instructions'}={})=>({
  id,title:'Class '+id,publication_state:publication,starts_at:1000,ends_at:null,revision:1,
  timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,
  units:[{id:'unit-'+id,title:'Unit '+id,publication_state:publication,starts_at:1000,ends_at:null,
    items:[{id:'assign-'+id,type:'assignment',title:'Assignment '+id,publication_state:publication,
      starts_at:1000,ends_at:null,description,asset_id:'video-'+id}]}]
});

test(name,async t=>{
  const namespace=teacherClassNamespace({accountId:'eval-accepted-proof',origin:'https://example.test'});
  const memory=createMemoryClassStorage();
  const classes=createClassStore(namespace,{storage:memory});
  const published=makeCourse('pub',{publication:'published',description:'Accepted instructions'});
  const draft=makeCourse('draft',{publication:'draft',description:'Saved draft instructions'});
  const rows=[
    {class_id:published.id,active:1,revision:1,member_count:3,updated_at:100},
    {class_id:draft.id,active:1,revision:1,member_count:0,updated_at:100}
  ];
  const studio=createTeacherStudioStore({
    namespace,storage:memory,online:()=>true,
    transport:{
      async readRevisions(){return Object.assign([...rows],{assets_revision:1,inactive_classes_revision:1});},
      async readAssets(){return {assets:[],assets_revision:1};},
      async readClass(id){throw Error('Unexpected download for '+id);}
    }
  });
  const storage=new CloudflareStorage();
  storage.teacherClassStore=studio;
  t.after(()=>{
    studioConnectivity.reportSuccess();
    storage.dispose();
    studio.close();
    classes.close();
  });

  await classes.installCleanClass(published.id,published,{revision:1,member_count:3,updated_at:100});
  await classes.installCleanClass(draft.id,draft,{revision:1,member_count:0,updated_at:100});
  await classes.editClass(published.id,makeCourse('pub',{publication:'published',description:'Working local edit'}));
  await classes.editClass(draft.id,makeCourse('draft',{publication:'draft',description:'Working draft edit'}));

  const synced=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(synced.classes_teaching.map(c=>c.id),[published.id],message);
  assert.equal(synced.assignments[0].description,'Accepted instructions',message);

  const hydrated=await storage.loadTeacherClassBlobs({sync:false});
  assert.equal(hydrated.assignments[0].description,'Accepted instructions',message);

  const found=await storage.findTeacherDraftTarget({
    classId:draft.id,unitId:'unit-draft',assignmentId:'assign-draft'
  });
  assert.equal(found?.isDraft,true,message);
  assert.equal(found?.item?.description,'Working draft edit',message);
});
