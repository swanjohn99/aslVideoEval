import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

const message='RED-GREEN: Library reader preserves the latest accepted snapshot offline';
const summary=entries=>entries.map(({id,revision,title})=>({id,revision,title}));
async function refreshSnapshot(reader){
  try{return summary(await reader.refresh());}
  catch(error){
    if(error.code==='READ_ONLY')return {error:error.code};
    throw error;
  }
}

test('Library reader preserves the latest accepted snapshot offline',async()=>{
  for(const type of ['class','unit','lesson','assignment']){
    const storage=createMemoryClassStorage();
    const entry=(id,revision,title)=>({id,revision,title,library_type:type,tags:[],favorite:false,
      ...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{})});
    const initial=[entry('removed',1,'Removed'),entry('updated',1,'Updated v1')];
    const latest=[entry('added',1,'Added'),entry('updated',2,'Updated v2')];
    let remote=initial,revision=1,online=true,reads=0;
    const transport={
      async manifest(){
        assert.equal(online,true,'manifest access must remain online');
        return {library_revision:revision,entries:remote.map(({id,revision})=>({entry_id:id,library_type:type,revision}))};
      },
      async read(id){
        assert.equal(online,true,'entry access must remain online');
        reads++;
        const value=remote.find(item=>item.id===id);
        return {type,revision:value.revision,bytes:await encodeLibraryEntry(value)};
      },
      async commit(){assert.fail('reader must never commit');}
    };
    const open=canWrite=>createLibraryWorkspace({accountId:'snapshot-proof',type,storage,transport,canWrite:()=>canWrite,
      online:()=>online,encode:encodeLibraryEntry,decode:decodeLibraryEntry});
    const owner=open(true),reader=open(false);
    try{
      await owner.refresh();
      online=false;
      await owner.save(entry('updated',1,'Private pending update'));
      await owner.save(entry('pending',0,'Private pending new'));
      const before=await storage.readAll();
      assert.deepEqual(await refreshSnapshot(reader),summary(initial),message);
      online=true;
      remote=latest;revision=2;
      assert.deepEqual(await refreshSnapshot(reader),summary(latest),message);
      const onlineReads=reads;
      online=false;
      assert.deepEqual(await refreshSnapshot(reader),summary(latest),message);
      assert.deepEqual(summary(await reader.list()),summary(latest),message);
      assert.equal((await reader.get('updated')).revision,2,message);
      assert.equal((await reader.getAccepted('added')).title,'Added',message);
      assert.equal(await reader.get('removed'),null,message);
      assert.equal(await reader.get('pending'),null,message);
      assert.equal(reads,onlineReads,message);
      assert.deepEqual(await storage.readAll(),before,message);
      online=true;remote=[];revision=3;
      assert.deepEqual(await refreshSnapshot(reader),[],message);
      online=false;
      assert.deepEqual(await refreshSnapshot(reader),[],message);
      assert.equal(await reader.getAccepted('updated'),null,message);
      assert.deepEqual(await storage.readAll(),before,message);
    }finally{reader.close();owner.close();}
  }
});
