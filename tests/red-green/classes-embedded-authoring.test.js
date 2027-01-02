import test from 'node:test';
import assert from 'node:assert/strict';
import {launchClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';

function createMockGate(){
  let active=false;
  return {
    async acquire(){active=true;return true;},
    release(){active=false;},
    snapshot(){return {active};}
  };
}

test('Classes embedded authoring mounts without saving and routes instructional patches through the serialized adapter', async () => {
  const target={accountId:'teacher-1',classId:'class-1',unitId:'unit-1',itemId:'lesson-1',kind:'lesson'};
  const item={id:'lesson-1',type:'lesson',kind:'lesson',title:'Draft Lesson',description:'Initial',comments:[]};
  const unit={id:'unit-1',title:'Unit 1',content_items:[item],items:[item]};
  const course={id:'class-1',title:'ASL 101',units:[unit]};
  const current={
    accountId:'teacher-1',
    editable:true,
    dashboard:{classes_teaching:[course]},
    classStates:{'class-1':{revision:0,dirty:true,pending:false,sending:false}}
  };

  let saves=0;
  let mounted=null;
  await launchClassesAuthoringSource(target,{
    current:()=>current,
    online:()=>true,
    save:async()=>{saves++;},
    launch:async()=>{},
    mount:async resolved=>{mounted=resolved;return {mounted:true};}
  });

  assert.equal(saves,0,'RED-GREEN: staged embedded launch must mount from working state without saving');
  assert.equal(mounted?.source?.nodeId,'lesson-1','RED-GREEN: staged embedded launch must mount from working state without saving');

  const namespace=teacherClassNamespace({accountId:'teacher-1',origin:'http://localhost'});
  const store=createClassStore(namespace,{storage:createMemoryClassStorage()});
  const adapter=createClassesAdapter({
    namespace,
    store,
    gate:createMockGate(),
    autosave:false,
    online:()=>false,
    transport:{
      readRevisions:async()=>[],
      readClass:async()=>null,
      commitClass:async()=>({revision:1,active:1,student_revision:0})
    }
  });
  await adapter.load();
  await adapter.edit({type:'create',kind:'class',entity:{title:'ASL 101'}});
  const createdClass=adapter.snapshot().dashboard.classes_teaching[0];
  await adapter.edit({type:'create',kind:'unit',target_id:createdClass.id,entity:{title:'Unit 1'}});
  const createdUnit=adapter.snapshot().dashboard.classes_teaching[0].units[0];
  await adapter.edit({type:'create',kind:'lesson',target_id:createdUnit.id,entity:{title:'Draft Lesson'}});
  const createdLesson=adapter.snapshot().dashboard.classes_teaching[0].units[0].content_items[0];

  assert.equal(typeof adapter.patchInstructionalContent,'function','RED-GREEN: staged embedded launch must mount from working state without saving');
  const updatedComment={
    id:'c-inst-1',
    owner:{scope:'class',classId:createdClass.id,itemId:createdLesson.id},
    authorId:'teacher-1',
    authorRole:'teacher',
    purpose:'instruction',
    content:{richText:[{type:'p',children:[{type:'text',text:'Updated offline instructions'}]}],videos:[]},
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1000,
    updatedAt:1000
  };
  const result=await adapter.patchInstructionalContent(
    {accountId:'teacher-1',classId:createdClass.id,unitId:createdUnit.id,itemId:createdLesson.id,kind:'lesson'},
    {comments:[updatedComment]}
  );
  assert.equal(result.unchanged,false);
  assert.equal(result.item.comments[0].content.richText[0].children[0].text,'Updated offline instructions');
  adapter.close();
});
