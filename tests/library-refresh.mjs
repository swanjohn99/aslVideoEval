// Run independently of prototype preflight. No timing thresholds or server.
import assert from 'node:assert/strict';
import {createMemoryClassStorage} from '../web/classes-data/workspace-store.js';
import {createLibraryWorkspace} from '../web/classes-data/library-workspace.js';

const type='unit';
const bytes=(id,title=id)=>new TextEncoder().encode(JSON.stringify({id,title,library_type:type,items:[]}));
for(const reader of [false,true]){
  const storage=createMemoryClassStorage();
  let revision=1,active=0,peak=0,decodes=0;
  const entries=Array.from({length:10},(_,i)=>({entry_id:String(i),library_type:type,revision}));
  const requests=[];
  const barrier=Promise.withResolvers();
  const transport={
    async manifest(){return {library_revision:revision,entries};},
    async read(id){
      requests.push(id);
      active++;
      peak=Math.max(peak,active);
      if(active===4)barrier.resolve();
      await barrier.promise;
      active--;
      return {type,revision,bytes:bytes(id)};
    }
  };
  const ws=createLibraryWorkspace({type,storage,transport,accountId:'sample',canWrite:()=>!reader,
    decode:data=>{decodes++;return JSON.parse(new TextDecoder().decode(data));}});
  try{
    const initial=await ws.refresh();
    assert.equal(peak,4);
    assert.equal(initial.length,10);
    assert.equal(decodes,10);
    initial[0].items.push('mutated');
    requests.length=0;
    assert.deepEqual((await ws.refresh())[0].items,[]);
    assert.equal(decodes,10);
    assert.deepEqual(requests,[]);
    entries[1].revision=++revision;
    await ws.refresh();
    assert.deepEqual(requests,['1']);
    assert.equal(decodes,11);
    const old=structuredClone(entries);
    entries.pop();
    revision++;
    assert.equal((await ws.refresh()).length,9);
    assert.equal((await ws.refresh({manifest:{library_revision:1,entries:old}})).length,9);
    entries[2].revision=entries[3].revision=++revision;
    transport.read=async id=>({type,revision,bytes:bytes(id==='3'?'invalid':id)});
    await assert.rejects(ws.refresh(),/identity/);
    assert.equal((await ws.get('2')).revision,1);
    if(reader){
      assert.deepEqual((await storage.readAll()).classes,{});
      continue;
    }
    // A draft arrives after the initial scan and before the remote reply.
    const draft=title=>({id:'2',type,revision:1,status:'conflict',bytes:bytes('2',title),
      accepted_bytes:bytes('2','accepted'),outbox:{save_id:'local'}});
    transport.read=async id=>{
      if(id==='2')await storage.updateClass(id,()=>draft('working'));
      return {type,revision,bytes:bytes(id)};
    };
    await ws.refresh();
    assert.equal((await ws.get('2')).title,'working');
    await storage.updateClass('2',()=>draft('edited'));
    assert.equal((await ws.get('2')).title,'edited');
    assert.equal((await ws.getAccepted('2')).title,'accepted');
    await storage.updateClass('new',()=>({id:'new',type,revision:0,bytes:bytes('new'),outbox:{addCopy:true}}));
    const ro=createLibraryWorkspace({type,storage,accountId:'sample',canWrite:()=>false,
      decode:data=>JSON.parse(new TextDecoder().decode(data))});
    try{
      assert.equal((await ro.get('2')).title,'accepted');
      assert.equal(await ro.get('new'),null);
    }finally{ro.close();}
  }finally{ws.close();}
}
console.log('Library refresh checks passed');
