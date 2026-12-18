import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore,createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';

const message='RED-GREEN: offline Classes reader refresh sees newly accepted content';
test('offline Classes reader refresh sees newly accepted content',async()=>{
  const storage=createMemoryClassStorage();
  const namespace={environment:'staging',origin:'https://staging.example',accountId:'reader-proof',fixture:'basic',schema:3};
  const ownerStore=createClassStore(namespace,{storage});
  const course={id:'c',title:'First accepted',publication_state:'draft',starts_at:null,ends_at:null,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]};
  await ownerStore.installCleanClass('c',course,{revision:1});
  const reader=createClassesAdapter({namespace,store:createClassStore(namespace,{storage}),
    gate:{acquire:async()=>false,release(){},snapshot:()=>({active:false})},
    online:()=>false,transport:{}});
  try{
    await reader.load();
    assert.equal(reader.snapshot().dashboard.classes_teaching[0].title,'First accepted',message);
    await ownerStore.installCleanClass('c',{...course,title:'Second accepted'},{revision:2});
    await storage.updateClass('c',record=>({...record,dirty:true,working:{...record.working,title:'Private pending edit'}}));
    const before=await storage.readAll();
    await reader.refresh();
    assert.equal(reader.snapshot().dashboard.classes_teaching[0].title,'Second accepted',message);
    assert.equal(reader.snapshot().readOnly,true,message);
    assert.deepEqual(await storage.readAll(),before,message);
  }finally{reader.close();ownerStore.close();}
});
