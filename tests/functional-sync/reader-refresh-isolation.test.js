import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createMemoryClassStorage,createClassStore,teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';

test('offline reader without a clock transport follows accepted deletion and never sends a draft',async()=>{
  const namespace=teacherClassNamespace({accountId:'teacher',origin:'https://example.invalid'});
  const storage=createMemoryClassStorage();
  const store=createClassStore(namespace,{storage});
  const course={id:'c',title:'Accepted',publication_state:'draft',starts_at:null,ends_at:null,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]};
  await store.installCleanClass('c',course,{revision:1});
  const reader=createClassesAdapter({namespace,store,transport:{},online:()=>false,
    gate:{acquire:async()=>false,release(){},snapshot:()=>({active:false})}});
  try{
    await reader.load();
    assert.equal(reader.snapshot().dashboard.classes_teaching.length,1);
    await storage.updateClass('c',()=>null);
    await reader.refresh();
    assert.equal(reader.snapshot().dashboard?.classes_teaching.length??0,0);
    assert.equal(reader.snapshot().readOnly,true);
  }finally{reader.close();}
});

test('Library editor keeps pending bytes on conflict, rejection or failed transport',async()=>{
  for(const [status,expected] of [[409,'conflict'],[422,'rejected'],[503,'pending']]){
    const storage=createMemoryClassStorage();
    const ws=createLibraryWorkspace({accountId:'teacher',type:'lesson',origin:'https://example.invalid',storage,
      encode:async()=>new Uint8Array([42]),
      decode:async()=>({id:'l',title:'Lesson',revision:0,library_type:'lesson',tags:[],favorite:false}),
      transport:{async commit(){throw Object.assign(Error('failed'),{status});}}});
    try{
      const result=await ws.save({id:'l',title:'Lesson',revision:0,library_type:'lesson',tags:[],favorite:false});
      assert.equal(result.status,expected);
      const saved=await storage.readClass('l');
      assert.equal(saved.status,expected);
      assert.deepEqual(saved.outbox.bytes,new Uint8Array([42]));
    }finally{ws.close();}
  }
});
