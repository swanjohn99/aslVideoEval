import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {studioConnectivity} from '../../web/studio-connectivity.js';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';
import {commentDisplayText,createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

const instructionComments=(classId,itemId,text,videoAssetId=null)=>[
  {
    id:'inst-text-'+itemId,
    owner:{scope:'class',classId,itemId},
    authorId:'teacher',
    authorRole:'teacher',
    purpose:'instruction',
    status:'published',
    content:{richText:createRichTextParagraph(text),videos:[]},
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1000,
    updatedAt:1000
  },
  ...(videoAssetId?[{
    id:'inst-video-'+itemId,
    owner:{scope:'class',classId,itemId},
    authorId:'teacher',
    authorRole:'teacher',
    purpose:'instruction',
    status:'published',
    content:{richText:[],videos:[{instanceId:'vid-inst-'+itemId,assetId:videoAssetId}]},
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1000,
    updatedAt:1000
  }]:[])
];

const instructionText=item=>commentDisplayText((item?.comments||[]).find(c=>c?.purpose==='instruction'&&c.content?.richText?.length));

const makeCourse=(id,{
  publication='published',
  assignmentDescription='Accepted assignment instructions',
  lessonDescription='Accepted lesson instructions',
  extraDraftItem=false
}={})=>({
  id,
  title:'Class '+id,
  publication_state:publication,
  starts_at:1000,
  ends_at:null,
  revision:1,
  timezone:'UTC',
  deadline_time:'23:59',
  tags:[],
  favorite:false,
  units:[{
    id:'unit-'+id,
    title:'Unit '+id,
    publication_state:publication,
    starts_at:1000,
    ends_at:null,
    items:[
      {
        id:'lesson-'+id,
        type:'lesson',
        title:'Lesson '+id,
        publication_state:publication,
        starts_at:1000,
        ends_at:null,
        comments:instructionComments(id,'lesson-'+id,lessonDescription,'lesson-video-'+id)
      },
      {
        id:'assign-'+id,
        type:'assignment',
        title:'Assignment '+id,
        publication_state:publication,
        starts_at:1000,
        ends_at:null,
        comments:instructionComments(id,'assign-'+id,assignmentDescription,'assign-video-'+id)
      },
      ...(extraDraftItem?[{
        id:'draft-assign-'+id,
        type:'assignment',
        title:'Hidden Draft Assignment',
        publication_state:'draft',
        starts_at:1000,
        ends_at:null,
        comments:instructionComments(id,'draft-assign-'+id,'Accepted hidden draft item')
      }]:[])
    ]
  }]
});

function createFixture(t){
  const namespace=teacherClassNamespace({accountId:t.name,origin:'https://example.test'});
  const memory=createMemoryClassStorage();
  const classes=createClassStore(namespace,{storage:memory});
  const rows=new Map();
  const assets=[{id:'assign-video-pub',filename:'accepted.mp4'}];
  const calls={revisions:[],assets:0,downloads:[],commits:[]};
  let revisionsError=null;
  const commitResults=new Map();

  const studio=createTeacherStudioStore({
    namespace,
    storage:memory,
    online:()=>!studioConnectivity.isOffline(),
    transport:{
      async readRevisions(options={}){
        calls.revisions.push(options);
        if(revisionsError)throw revisionsError;
        return Object.assign([...rows.values()],{assets_revision:2,inactive_classes_revision:1});
      },
      async readAssets(){
        calls.assets++;
        return {assets,assets_revision:2};
      },
      async readClass(id){
        calls.downloads.push(id);
        throw Error('Unexpected download for '+id);
      },
      async commitClass(request){
        calls.commits.push(request.class_id);
        const outcome=commitResults.get(request.class_id);
        if(outcome instanceof Error)throw outcome;
        assert.equal(outcome,'accept');
        const nextRevision=request.base_revision+1;
        const existing=rows.get(request.class_id);
        rows.set(request.class_id,{
          class_id:request.class_id,
          active:1,
          revision:nextRevision,
          member_count:existing?.member_count??0,
          updated_at:200
        });
        return {save_id:request.save_id,revision:nextRevision,active:1};
      }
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

  async function install(course,{memberCount=4}={}){
    rows.set(course.id,{class_id:course.id,active:1,revision:course.revision,member_count:memberCount,updated_at:100,activity:{}});
    await classes.installCleanClass(course.id,course,{revision:course.revision,member_count:memberCount,updated_at:100});
  }

  async function freeze(id){
    await classes.freezeClassSave(id,record=>({
      class_id:id,
      base_revision:record.revision,
      save_id:'save-'+id+'-'+record.revision,
      action:'save',
      active:1,
      teacher_bytes:new Uint8Array([1]),
      student_bytes:new Uint8Array([2])
    }));
  }

  return {
    classes,
    studio,
    storage,
    calls,
    commitResults,
    setRevisionsError(error){revisionsError=error;},
    install,
    freeze
  };
}

test('loadTeacherClassBlobs serves accepted published content across online sync, offline hydration and transient failure',async t=>{
  const {classes,storage,calls,setRevisionsError,install}=createFixture(t);
  const published=makeCourse('pub',{
    publication:'published',
    assignmentDescription:'Accepted assignment instructions',
    lessonDescription:'Accepted lesson instructions',
    extraDraftItem:true
  });
  const savedDraft=makeCourse('draft',{
    publication:'draft',
    assignmentDescription:'Saved draft instructions',
    lessonDescription:'Saved draft lesson'
  });
  await install(published,{memberCount:5});
  await install(savedDraft,{memberCount:0});

  await classes.editClass(published.id,makeCourse('pub',{
    publication:'published',
    assignmentDescription:'Working local assignment edit',
    lessonDescription:'Working local lesson edit',
    extraDraftItem:true
  }));
  await classes.editClass(savedDraft.id,makeCourse('draft',{
    publication:'draft',
    assignmentDescription:'Working draft edit',
    lessonDescription:'Working draft lesson edit'
  }));

  // 1. Online sync returns accepted published content only and forwards activeOnly on warm sync.
  const synced=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(synced.classes_teaching.map(c=>c.id),['pub']);
  assert.deepEqual(synced.assignments.map(a=>a.id),['assign-pub']);
  assert.equal(instructionText(synced.assignments[0]),'Accepted assignment instructions');
  assert.equal(instructionText(synced.unit_lessons[0]),'Accepted lesson instructions');
  assert.equal(calls.revisions.length,1);

  const warmActive=await storage.loadTeacherClassBlobs({sync:true,activeOnly:true});
  assert.equal(instructionText(warmActive.assignments[0]),'Accepted assignment instructions');
  assert.equal(calls.revisions.length,2);
  assert.equal(calls.revisions[1].active,1);

  // 2. Offline hydration (both explicit sync:false and offline connectivity) serves accepted content with zero network calls.
  const localOnly=await storage.loadTeacherClassBlobs({sync:false});
  assert.deepEqual(localOnly.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(localOnly.assignments[0]),'Accepted assignment instructions');
  assert.equal(calls.revisions.length,2);

  studioConnectivity.reportFailure({name:'TypeError'});
  assert.equal(studioConnectivity.isOffline(),true);
  const offline=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(offline.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(offline.assignments[0]),'Accepted assignment instructions');
  assert.equal(calls.revisions.length,2);
  studioConnectivity.reportSuccess();

  // 3. Transient server/network failures fall back to accepted-only hydration, never working edits.
  setRevisionsError(Object.assign(new Error('Service unavailable'),{status:503}));
  const fallback503=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(fallback503.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(fallback503.assignments[0]),'Accepted assignment instructions');
  assert.equal(calls.revisions.length,3);

  setRevisionsError(new TypeError('Failed to fetch'));
  const fallbackNetwork=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(fallbackNetwork.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(fallbackNetwork.assignments[0]),'Accepted assignment instructions');
  assert.equal(studioConnectivity.isOffline(),true);
  assert.equal(calls.revisions.length,4);
  studioConnectivity.reportSuccess();
  setRevisionsError(null);

  // 4. Explicit legacy draft lookup keeps the working view without network calls or leaking into Evaluation.
  const draftTarget=await storage.findTeacherDraftTarget({
    classId:'draft',unitId:'unit-draft',assignmentId:'assign-draft'
  });
  assert.equal(draftTarget?.isDraft,true);
  assert.equal(instructionText(draftTarget?.item),'Working draft edit');
  assert.equal(calls.revisions.length,4);

  const afterDraftLookup=await storage.loadTeacherClassBlobs({sync:false});
  assert.deepEqual(afterDraftLookup.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(afterDraftLookup.assignments[0]),'Accepted assignment instructions');
});

test('loadTeacherClassBlobs rejects 403 access denial without cached fallback and refreshes after acknowledgement',async t=>{
  const {classes,studio,storage,calls,commitResults,setRevisionsError,install,freeze}=createFixture(t);
  const published=makeCourse('pub',{
    publication:'published',
    assignmentDescription:'Accepted assignment instructions',
    lessonDescription:'Accepted lesson instructions'
  });
  await install(published);
  await classes.editClass(published.id,makeCourse('pub',{
    publication:'published',
    assignmentDescription:'Updated accepted instructions',
    lessonDescription:'Updated accepted lesson'
  }));

  // 403 must throw directly and never silently return cached data.
  setRevisionsError(Object.assign(new Error('Forbidden'),{status:403}));
  await assert.rejects(
    ()=>storage.loadTeacherClassBlobs({sync:true}),
    error=>error?.status===403&&error?.message==='Forbidden'
  );
  assert.equal(studioConnectivity.isOffline(),false);
  setRevisionsError(null);

  // Before acknowledgement, Evaluation still sees the previously accepted description.
  const beforeAck=await storage.loadTeacherClassBlobs({sync:true});
  assert.equal(instructionText(beforeAck.assignments[0]),'Accepted assignment instructions');

  // Acknowledge both the published update and a newly accepted draft class.
  const newlyAcceptedDraft=makeCourse('new-draft',{
    publication:'draft',
    assignmentDescription:'Newly accepted draft instructions',
    lessonDescription:'Newly accepted draft lesson'
  });
  await classes.editClass(newlyAcceptedDraft.id,newlyAcceptedDraft);
  await freeze(published.id);
  await freeze(newlyAcceptedDraft.id);
  commitResults.set(published.id,'accept');
  commitResults.set(newlyAcceptedDraft.id,'accept');

  await studio.flushPending();
  const afterAck=await storage.loadTeacherClassBlobs({sync:true});
  assert.deepEqual(calls.commits.sort(),['new-draft','pub']);
  assert.deepEqual(afterAck.classes_teaching.map(c=>c.id),['pub']);
  assert.equal(instructionText(afterAck.assignments[0]),'Updated accepted instructions');
  assert.equal(instructionText(afterAck.unit_lessons[0]),'Updated accepted lesson');

  // Newly accepted draft remains hidden in ordinary browsing, yet resolvable via explicit draft lookup.
  const resolvedNewDraft=await storage.findTeacherDraftTarget({
    classId:'new-draft',unitId:'unit-new-draft',assignmentId:'assign-new-draft'
  });
  assert.equal(resolvedNewDraft?.isDraft,true);
  assert.equal(instructionText(resolvedNewDraft?.item),'Newly accepted draft instructions');
});
