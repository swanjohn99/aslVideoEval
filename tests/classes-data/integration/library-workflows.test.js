import test from 'node:test';
import assert from 'node:assert/strict';
import {instantiateFromLibrary,exportBranchToLibrary} from '../../../shared/classes-data/library-model.js';
import {validateSingleClass} from '../../../shared/classes-data/model.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {editLibraryTree} from '../../../web/class-library-ui.js';
import {libraryStudioUrl,libraryNode} from '../../../web/classes-data/library-catalog.js';
import {reconcileLibraryChanges} from '../../../web/classes-data/library-reconciliation.js';
import {createMemoryClassStorage,createClassStore,teacherClassNamespace} from '../../../web/classes-data/workspace-store.js';
import {createClassBlobController} from '../../../web/classes-data/class-blob-controller.js';
import {studentTimedCommentVideo} from '../../../web/studio-discussion-order.js';
const allocator=()=>{let i=0;return ()=> 'id-'+(++i);};
const leaf=(id='source')=>({id,library_type:'assignment',title:'Original',revision:1,tags:[],favorite:false,comments:[],expected_response_format:'video'});
const template=()=>({id:'template',library_type:'class',title:'Template',revision:1,tags:[],favorite:false,units:[{id:'u',slot_id:'su',title:'Unit',items:[{id:'a',slot_id:'sa',type:'assignment',title:'Assignment',comments:[],expected_response_format:'video'}]}]});

test('Classes Link/Copy/Detach preserve identities and guard linked ancestors while administration remains editable',async()=>{
  const course=await instantiateFromLibrary(template(),{mode:'link',allocate:allocator()});
  let workspace={classes:[course]};
  const item=course.units[0].items[0];
  assert.equal(item.response_mode_override,null);
  assert.equal(item.expected_response_format,'video');
  await validateSingleClass(course);
  assert.throws(()=>applyCommand(workspace,{type:'patch',target_id:item.id,fields:{comments:[]}}),/original Library/);
  assert.throws(()=>applyCommand(workspace,{type:'rename',target_id:course.units[0].id,title:'Oops'}),/linked ancestor/);
  assert.throws(()=>applyCommand(workspace,{type:'create',target_id:course.id,kind:'unit',entity:{title:'Oops'}}),/linked ancestor/);
  const settings=applyCommand(workspace,{type:'patch',target_id:item.id,fields:{response_mode_override:'written',assessment:{...item.assessment,response_mode:'written'}}}).workspace;
  assert.equal(settings.classes[0].units[0].items[0].response_mode_override,'written');
  workspace=applyCommand(settings,{type:'detach',target_id:course.id}).workspace;
  assert.equal(workspace.classes[0].library_id,undefined);
  assert.equal(workspace.classes[0].units[0].items[0].id,item.id);
  assert.equal(workspace.classes[0].units[0].items[0].definition_revision,item.definition_revision);
});

test('all Library parent types insert Copy/Link, detach owned links, and hand nested content to Studio',()=>{
  const source=leaf();
  let unit=exportBranchToLibrary({title:'Unit',items:[]},'unit');
  unit=editLibraryTree(unit,{type:'insert',id:unit.id,child:source,mode:'link'},{allocate:allocator()});
  const link=unit.items[0];assert.equal(link.library_id,source.id);
  assert.equal(libraryStudioUrl(unit,link),null);
  unit=editLibraryTree(unit,{type:'detach',id:link.id,resolved:source},{allocate:allocator()});
  assert.equal(unit.items[0].library_id,undefined);assert.equal(unit.items[0].id,link.id);
  const url=new URL(libraryStudioUrl(unit,unit.items[0]),'http://test');
  assert.equal(url.searchParams.get('library_workspace'),'unit');
  assert.equal(url.searchParams.get('library_node'),link.id);
  assert.equal(libraryNode(unit,link.id).title,source.title);
  const copied=editLibraryTree(unit,{type:'insert',id:unit.id,child:source,mode:'copy'});
  assert.equal(copied.items.length,2);assert.equal(copied.items[1].library_id,undefined);
  assert.equal('publication_state' in copied.items[1],false);
});

test('revision reconciliation writes only affected clean classes, defers drafts, retries without a new revision, and protects started work',async()=>{
  const namespace=teacherClassNamespace({accountId:'teacher'}),storage=createMemoryClassStorage();
  const store=createClassStore(namespace,{storage});
  const entry=leaf(),map=new Map([[entry.id,entry]]);
  const course={id:'class',title:'Class',revision:1,publication_state:'draft',starts_at:null,ends_at:null,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[{id:'unit',title:'Unit',publication_state:'draft',starts_at:null,ends_at:null,items:[await instantiateFromLibrary(entry,{mode:'link'})]}]};
  await store.installCleanClass(course.id,course,{revision:1,active:1});
  const independent=structuredClone(course);independent.id='independent';independent.units[0].items=[];
  await store.installCleanClass(independent.id,independent,{revision:1,active:1});
  let commits=[],loads=0;
  const controller=createClassBlobController({namespace,classStore:store,prepareSave:async rec=>({class_id:rec.class_id,base_revision:rec.revision,save_id:'save-'+rec.revision,action:'save',active:1,teacher_bytes:new Uint8Array([1]),student_bytes:null}),transport:{async commitClass(req){commits.push(req.class_id);return {save_id:req.save_id,revision:req.base_revision+1,active:1};}}});
  let local=await store.hydrate(),meta=local.meta,records=local.classes;
  const run=async(revision,activity={})=>reconcileLibraryChanges({revision,meta,records,activity,accountId:'teacher',controller,loadLibraries:async()=>{loads++;return map;},setMeta:async patch=>{meta=await store.setSyncMeta(patch);}});
  map.set(entry.id,{...entry,title:'Changed'});
  await run(2);
  assert.deepEqual(commits,['class'],JSON.stringify(meta));assert.equal(records.class.working.units[0].items[0].title,'Changed');
  await run(2);assert.equal(loads,1);
  const rec=await store.editClass('class',{...records.class.working,title:'Local draft'},records.class.serial);
  records.class=rec;map.set(entry.id,{...entry,title:'Newer'});await run(3);
  assert.equal(meta.library_deferred.class,3);assert.equal(commits.length,1);assert.equal(records.class.working.title,'Local draft');
  // Explicit resolution supplies a clean class; the same watermark still retries it.
  await store.discardAndInstallClass('class',rec.saved,{revision:rec.revision,active:1},rec.serial);
  records=(await store.hydrate()).classes;await run(3);
  assert.equal(records.class.working.units[0].items[0].title,'Newer');assert.equal(meta.library_deferred.class,undefined);
  const assignmentId=records.class.working.units[0].items[0].id;map.clear();
  await run(4,{class:{[assignmentId]:{students_started:1}}});
  assert.equal(records.class.working.units[0].items[0].source_deleted,true);
  assert.equal(records.class.working.units[0].items[0].id,assignmentId);
  assert.ok(commits.every(id=>id==='class'));
  controller.close();store.close();
});

test('replaced lesson videos detach old timestamps only in presentation and preserve messages',()=>{
  const old={id:'comment',videoInstanceId:'vi-old',timestampMs:2000,createdAt:100,content:{richText:[{type:'paragraph',content:[{type:'text',text:'Keep this discussion'}]}],videos:[]}};
  const currentInstruction={id:'instruction',purpose:'instruction',content:{richText:[],videos:[{instanceId:'vi-new',assetId:'new'}]}};
  assert.equal(studentTimedCommentVideo(old,[currentInstruction]),undefined);
  const onVideo={...old,videoInstanceId:'vi-new'};
  assert.equal(studentTimedCommentVideo(onVideo,[currentInstruction]),currentInstruction);
  assert.equal(old.content.richText[0].content[0].text,'Keep this discussion');
  assert.equal(old.timestampMs,2000);
});


test('schedule conflicts keep the accepted class untouched and persist a visible local warning',async()=>{
  const original=template();
  original.units.push({id:'later',slot_id:'later-slot',title:'Later',items:[]});
  const course=await instantiateFromLibrary(original,{mode:'link',allocate:allocator()});
  course.publication_state='published';course.starts_at=0;course.ends_at=10000;
  for(const unit of course.units){unit.publication_state='published';unit.starts_at=0;unit.ends_at=9000;}
  course.units[1].starts_at=2000;
  Object.assign(course.units[0].items[0],{publication_state:'published',starts_at:1000,ends_at:8000,start_origin:'scheduled',end_origin:'scheduled'});
  const updated=structuredClone(original);updated.units[1].items=updated.units[0].items;updated.units[0].items=[];
  const record={working:course,saved:structuredClone(course),serial:1,active:1,dirty:false,outbox:null};
  let savedMeta;
  await reconcileLibraryChanges({revision:2,meta:{},records:{[course.id]:record},now:500,
    loadLibraries:async()=>new Map([[updated.id,updated]]),
    controller:{async editAndCommitClass(id,mutator){await mutator(record);throw Error('Unexpected save');}},
    setMeta:async value=>{savedMeta=value;}
  });
  assert.match(savedMeta.library_warnings[course.id],/SCHEDULE_CONFLICT/);
  assert.equal(savedMeta.library_deferred[course.id],2);
  assert.equal(record.working.units[0].items[0].starts_at,1000);
  assert.equal(record.working.units[1].items.length,0);
});

test('a lost split receipt keeps the committed view and replays the same frozen IDs',async t=>{
  const namespace=teacherClassNamespace({accountId:'teacher'});
  const store=createClassStore(namespace,{storage:createMemoryClassStorage()});
  const entry=template(),course=await instantiateFromLibrary(entry,{mode:'link',allocate:allocator()});
  const id=course.id,old=course.units[0].items[0].id;
  await store.installCleanClass(id,course,{revision:1,active:1});
  entry.units[0].items[0].comments.push({
    id:'box',
    owner:{scope:'library',libraryType:'class',entryId:entry.id,itemId:entry.units[0].items[0].id},
    authorId:'teacher',
    authorRole:'teacher',
    purpose:'instruction',
    content:{richText:[{type:'paragraph',content:[{type:'text',text:'New instructions'}]}],videos:[]},
    status:'published',
    createdAt:1,
    updatedAt:1
  });
  const requests=[];
  const controller=createClassBlobController({namespace,classStore:store,
    prepareSave:async rec=>({class_id:id,base_revision:rec.revision,save_id:crypto.randomUUID(),action:'save',
      active:1,teacher_bytes:new Uint8Array([1]),student_bytes:null}),
    transport:{async commitClass(request){
      requests.push(request);
      if(requests.length===1)throw Error('Lost response');
      return {save_id:request.save_id,revision:2,active:1};
    }}});
  t.after(()=>{controller.close();store.close();});
  const {meta,classes}=await store.hydrate();
  await reconcileLibraryChanges({revision:2,meta,records:classes,accountId:'teacher',controller,
    loadLibraries:async()=>new Map([[entry.id,entry]]),setMeta:patch=>store.setSyncMeta(patch),
    participation:async()=>[{id:old,retained:true,authorized:['one','two'],started:['one']}]});
  const frozen=(await store.hydrate()).classes[id];
  assert.equal(frozen.working.units[0].items.length,1);
  assert.equal(frozen.outbox.proposed.units[0].items.length,2);
  assert.equal(frozen.dirty,false);
  const saved=await controller.commitClass(id);
  assert.deepEqual(requests[1],requests[0]);
  assert.equal(saved.record.working.units[0].items[1].id,requests[0].sync_ops[0].newId);
  assert.equal(saved.record.outbox,null);
});
