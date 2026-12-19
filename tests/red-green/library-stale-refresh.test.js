import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {reconcileLibraryChanges} from '../../web/classes-data/library-reconciliation.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

const message='RED-GREEN: Stale Library refresh preserves accepted entries and never regresses revision';
const makeEntry=(id,revision,title)=>({id,revision,title,library_type:'lesson',tags:[],favorite:false});

test('Stale Library refresh preserves accepted entries and never regresses revision',async()=>{
  const storage=createMemoryClassStorage();
  const initial=[makeEntry('A',1,'Entry A'),makeEntry('B',1,'Entry B'),makeEntry('C',1,'Entry C')];
  const remote=new Map(initial.map(item=>[item.id,item]));
  let serverRevision=1;
  const transport={
    async manifest(){
      return {
        library_revision:serverRevision,
        entries:[...remote.values()].map(({id,revision})=>({entry_id:id,library_type:'lesson',revision}))
      };
    },
    async read(id){
      const item=remote.get(id);
      return {type:'lesson',revision:item.revision,bytes:await encodeLibraryEntry(item)};
    },
    async commit(box){
      const nextRev=box.revision+1;
      serverRevision++;
      const decoded=await decodeLibraryEntry(box.bytes);
      remote.set(box.id,{...decoded,revision:nextRev});
      return {entry_id:box.id,library_type:'lesson',revision:nextRev,save_id:box.save_id};
    }
  };
  const ws=createLibraryWorkspace({
    accountId:'stale-refresh-proof',
    type:'lesson',
    storage,
    transport,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });
  const reader=createLibraryWorkspace({
    accountId:'stale-refresh-proof',
    type:'lesson',
    storage,
    transport:{
      async manifest(){
        if(pauseFirstReaderManifest){
          pauseFirstReaderManifest=false;
          return pausedReaderManifest.promise;
        }
        return transport.manifest();
      },
      read:transport.read,
      async commit(){assert.fail('reader must never commit');}
    },
    canWrite:()=>false,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });
  let pauseFirstReaderManifest=false;
  const pausedReaderManifest=Promise.withResolvers();
  try{
    await ws.refresh();
    const olderManifest=await transport.manifest();
    const saveResult=await ws.save(makeEntry('D',0,'Entry D'));
    assert.equal(saveResult.status,'saved',message);

    // Resuming an older manifest after D is accepted must keep D and never regress library_revision.
    await ws.refresh({manifest:olderManifest});
    assert.equal((await ws.get('D'))?.title,'Entry D',message);
    assert.ok(((await storage.readAll()).meta?.library_revision??0)>=2,message);

    // A paused older saved-only reader refresh must not overwrite a newer snapshot that includes D.
    pauseFirstReaderManifest=true;
    const staleReaderRefresh=reader.refresh();
    await reader.refresh();
    assert.equal((await reader.get('D'))?.title,'Entry D',message);
    pausedReaderManifest.resolve(olderManifest);
    await staleReaderRefresh;
    assert.equal((await reader.get('D'))?.title,'Entry D',message);

    // Reconciliation called with an older revision while deferred entries exist must not regress library_revision.
    const patches=[];
    const working={id:'c1',title:'Class 1',units:[{id:'u1',items:[{id:'l1',type:'lesson',library_id:'A'}]}]};
    await reconcileLibraryChanges({
      accountId:'stale-refresh-proof',
      revision:1,
      meta:{library_revision:2,library_deferred:{c1:2}},
      records:{c1:{active:1,dirty:true,working}},
      controller:{editAndCommitClass(){assert.fail('Dirty class cannot be rewritten');}},
      loadLibraries:async()=>new Map([['A',remote.get('A')]]),
      setMeta:async patch=>patches.push(patch)
    });
    assert.equal(patches.at(-1)?.library_revision,2,message);
    assert.equal(patches.at(-1)?.library_deferred?.c1,2,message);
  }finally{
    reader.close();
    ws.close();
  }
});
