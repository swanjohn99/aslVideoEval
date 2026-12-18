import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassStore,createMemoryClassStorage,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createTeacherStudioStore} from '../../web/classes-data/teacher-studio-store.js';

const name='accepted Teacher Studio reads exclude unacknowledged edits';
const message='RED-GREEN: '+name;

test(name,async()=>{
  const namespace=teacherClassNamespace({accountId:'accepted-proof',origin:'https://example.test'});
  const storage=createMemoryClassStorage();
  const classes=createClassStore(namespace,{storage});
  const saved={id:'c',title:'Accepted',publication_state:'published',starts_at:1000,ends_at:null,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]};
  const studio=createTeacherStudioStore({namespace,storage,transport:{}});
  try{
    await classes.installCleanClass(saved.id,saved,{revision:1});
    await classes.editClass(saved.id,{...saved,title:'Private edit'});
    assert.equal((await studio.hydrate()).courses[0].title,'Private edit');
    assert.deepEqual((await studio.hydrate({acceptedOnly:true})).courses,[saved],message);
    await classes.markClassForDeletion(saved.id);
    assert.deepEqual((await studio.hydrate()).courses,[]);
    assert.deepEqual((await studio.hydrate({acceptedOnly:true})).courses,[saved],message);
  }finally{
    studio.close();
    classes.close();
  }
});
