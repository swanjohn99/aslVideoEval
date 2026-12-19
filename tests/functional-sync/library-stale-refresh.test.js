import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {reconcileLibraryChanges} from '../../web/classes-data/library-reconciliation.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

const makeEntry=(id,revision,title,type='lesson')=>({
  id,revision,title,library_type:type,tags:[],favorite:false,
  ...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{})
});

test('paused older refresh survives accepted D, never regresses revision, and reconciles fresh remote deletions',async()=>{
  const storage=createMemoryClassStorage();
  const remote=new Map([
    ['A',makeEntry('A',1,'Entry A')],
    ['B',makeEntry('B',1,'Entry B')],
    ['C',makeEntry('C',1,'Entry C')]
  ]);
  let serverRevision=5;
  let pausedManifest=null;
  let pauseNextManifest=false;
  const manifestStarted=Promise.withResolvers();

  const transport={
    async manifest(){
      if(pauseNextManifest){
        pauseNextManifest=false;
        const snapshot={
          library_revision:serverRevision,
          entries:[...remote.values()].map(({id,revision})=>({entry_id:id,library_type:'lesson',revision}))
        };
        pausedManifest=Promise.withResolvers();
        manifestStarted.resolve();
        await pausedManifest.promise;
        return snapshot;
      }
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
      if(box.deleted){
        remote.delete(box.id);
        serverRevision++;
        return {entry_id:box.id,deleted:true,revision:box.revision+1,save_id:box.save_id};
      }
      const nextRev=box.revision+1;
      serverRevision++;
      const decoded=await decodeLibraryEntry(box.bytes);
      remote.set(box.id,{...decoded,revision:nextRev});
      return {entry_id:box.id,library_type:'lesson',revision:nextRev,save_id:box.save_id};
    }
  };

  const ws=createLibraryWorkspace({
    accountId:'teacher-stale',
    type:'lesson',
    storage,
    transport,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });

  try{
    await ws.refresh();
    assert.equal((await storage.readAll()).meta.library_revision,5);

    // Pause an older in-flight refresh before accepting D.
    pauseNextManifest=true;
    const olderRefresh=ws.refresh();
    await manifestStarted.promise;

    // Accept D while the older refresh is paused.
    const savedD=await ws.save(makeEntry('D',0,'Entry D'));
    assert.equal(savedD.status,'saved');
    assert.equal((await storage.readAll()).meta.library_revision,6);

    // Resume the older refresh (library_revision 5, without D).
    pausedManifest.resolve();
    const afterOlder=await olderRefresh;
    assert.deepEqual(afterOlder.map(e=>e.id),['A','B','C','D']);
    assert.equal((await ws.get('D'))?.title,'Entry D');
    assert.equal((await storage.readAll()).meta.library_revision,6);

    // Fresh remote deletion of B and D at a newer revision (7) still reconciles cleanly.
    remote.delete('B');
    remote.delete('D');
    serverRevision=7;
    const afterFreshDelete=await ws.refresh();
    assert.deepEqual(afterFreshDelete.map(e=>e.id),['A','C']);
    assert.equal(await ws.get('B'),null);
    assert.equal(await ws.get('D'),null);
    assert.equal((await storage.readAll()).meta.library_revision,7);
  }finally{
    ws.close();
  }
});

test('intermediate manifest from another concurrent commit does not delete locally accepted D before D is confirmed',async()=>{
  const storage=createMemoryClassStorage();
  const remote=new Map([
    ['A',makeEntry('A',1,'Entry A')],
    ['B',makeEntry('B',1,'Entry B')]
  ]);
  let serverRevision=5;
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
    accountId:'teacher-concurrent',
    type:'lesson',
    storage,
    transport,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });

  try{
    await ws.refresh();
    // Another device commits E at revision 6 before this tab commits D at revision 7.
    remote.set('E',makeEntry('E',1,'Entry E'));
    serverRevision=6;
    const manifestRev6=await transport.manifest();

    // This tab commits D (server advances to 7; local workspace only knows base 5 -> commitRev 6).
    const savedD=await ws.save(makeEntry('D',0,'Entry D'));
    assert.equal(savedD.status,'saved');

    // Intermediate manifest at revision 6 includes E but not D: E is added, D survives.
    await ws.refresh({manifest:manifestRev6});
    assert.deepEqual((await ws.list()).map(e=>e.id),['A','B','D','E']);
    assert.equal((await storage.readAll()).meta.library_revision,6);

    // Manifest at revision 7 confirms D and clears its pre-confirmation guard.
    await ws.refresh();
    assert.deepEqual((await ws.list()).map(e=>e.id),['A','B','D','E']);
    assert.equal((await storage.readAll()).meta.library_revision,7);

    // Subsequent remote deletion at revision 8 removes D cleanly.
    remote.delete('D');
    serverRevision=8;
    await ws.refresh();
    assert.deepEqual((await ws.list()).map(e=>e.id),['A','B','E']);
    assert.equal((await storage.readAll()).meta.library_revision,8);
  }finally{
    ws.close();
  }
});

test('paused refresh during entry download, pending edits, and saved-only reader snapshots stay isolated',async()=>{
  const storage=createMemoryClassStorage();
  const remote=new Map([
    ['A',makeEntry('A',1,'Entry A v1')],
    ['B',makeEntry('B',1,'Entry B')]
  ]);
  let serverRevision=1;
  let online=true;
  let pauseReadA=false;
  const readAStarted=Promise.withResolvers();
  const readAResume=Promise.withResolvers();

  const transport={
    async manifest(){
      return {
        library_revision:serverRevision,
        entries:[...remote.values()].map(({id,revision})=>({entry_id:id,library_type:'lesson',revision}))
      };
    },
    async read(id){
      if(id==='A'&&pauseReadA){
        pauseReadA=false;
        readAStarted.resolve();
        await readAResume.promise;
      }
      const item=remote.get(id);
      return {type:'lesson',revision:item.revision,bytes:await encodeLibraryEntry(item)};
    },
    async commit(box){
      const nextRev=box.revision+1;
      serverRevision++;
      const decoded=await decodeLibraryEntry(box.bytes);
      remote.set(box.id,{...decoded,revision:nextRev});
      return {entry_id:box.id,library_type:'lesson',revision:nextRev,save_id:box.save_id,library_revision:serverRevision};
    }
  };

  const ws=createLibraryWorkspace({
    accountId:'teacher-isolation',
    type:'lesson',
    storage,
    transport,
    online:()=>online,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });

  let pauseReaderRead=false;
  const readerReadStarted=Promise.withResolvers();
  const readerReadResume=Promise.withResolvers();
  const reader=createLibraryWorkspace({
    accountId:'teacher-isolation',
    type:'lesson',
    storage,
    transport:{
      manifest:transport.manifest,
      async read(id){
        if(id==='B'&&pauseReaderRead){
          pauseReaderRead=false;
          readerReadStarted.resolve();
          await readerReadResume.promise;
        }
        return transport.read(id);
      },
      async commit(){assert.fail('reader must never commit');}
    },
    canWrite:()=>false,
    online:()=>online,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });

  try{
    await ws.refresh();

    // Pause a refresh at rev 2 while downloading updated A, then accept D at rev 3.
    remote.set('A',makeEntry('A',2,'Entry A v2'));
    serverRevision=2;
    pauseReadA=true;
    const pausedRefresh=ws.refresh();
    await readAStarted.promise;

    const savedD=await ws.save(makeEntry('D',0,'Entry D'));
    assert.equal(savedD.status,'saved');
    assert.equal((await storage.readAll()).meta.library_revision,3);

    readAResume.resolve();
    await pausedRefresh;
    assert.equal((await ws.get('D'))?.title,'Entry D');
    assert.equal((await storage.readAll()).meta.library_revision,3);

    // Pending offline edit A* stays isolated from both stale and fresh refreshes, and invisible to reader.
    online=false;
    await ws.save(makeEntry('A',1,'Pending A*'));
    await ws.save(makeEntry('draft-new',0,'Pending local new'));
    const beforeReader=await storage.readAll();

    online=true;
    await ws.refresh({flush:false});
    assert.equal((await ws.get('A'))?.title,'Pending A*');
    assert.equal((await ws.get('draft-new'))?.title,'Pending local new');
    assert.equal((await ws.get('D'))?.title,'Entry D');

    // Reader snapshot does not regress when an older read finishes after a newer refresh, and never mutates storage.
    remote.set('B',makeEntry('B',2,'Entry B v2'));
    serverRevision=4;
    pauseReaderRead=true;
    const olderReader=reader.refresh();
    await readerReadStarted.promise;

    remote.set('E',makeEntry('E',1,'Entry E'));
    serverRevision=5;
    await reader.refresh();
    assert.equal((await reader.get('E'))?.title,'Entry E');
    assert.equal(await reader.get('draft-new'),null);

    readerReadResume.resolve();
    await olderReader;
    assert.equal((await reader.get('E'))?.title,'Entry E');
    assert.equal((await reader.get('A'))?.title,'Entry A v2');
    assert.equal(await reader.get('draft-new'),null);
    assert.equal((await storage.readClass('A')).outbox.id,'A');
    assert.equal((await storage.readClass('draft-new')).revision,0);
    assert.equal((await storage.readAll()).meta.library_revision,beforeReader.meta.library_revision);
  }finally{
    reader.close();
    ws.close();
  }
});

test('reconcileLibraryChanges never regresses library_revision when older revisions arrive',async()=>{
  const patches=[];
  const working={id:'c1',title:'Class 1',units:[{id:'u1',items:[{id:'l1',type:'lesson',library_id:'A'}]}]};

  // Older revision with deferred dirty class must keep the higher library_revision and deferred revision.
  await reconcileLibraryChanges({
    accountId:'teacher-reconcile',
    revision:3,
    meta:{library_revision:5,library_deferred:{c1:5}},
    records:{c1:{active:1,dirty:true,working}},
    controller:{editAndCommitClass(){assert.fail('Dirty class cannot be rewritten');}},
    loadLibraries:async()=>new Map(),
    setMeta:async patch=>patches.push(patch)
  });
  assert.equal(patches.at(-1).library_revision,5);
  assert.equal(patches.at(-1).library_deferred.c1,5);

  // Older revision when no eligible classes remain must also preserve the higher library_revision.
  await reconcileLibraryChanges({
    accountId:'teacher-reconcile',
    revision:4,
    meta:{library_revision:5,library_deferred:{c1:5}},
    records:{c1:{active:0,working}},
    controller:{editAndCommitClass(){assert.fail('Inactive class cannot be rewritten');}},
    loadLibraries:async()=>new Map(),
    setMeta:async patch=>patches.push(patch)
  });
  assert.equal(patches.at(-1).library_revision,5);
  assert.deepEqual(patches.at(-1).library_deferred,{});

  // Older revision when clean-only callback defers or commit fails must also keep the higher revision.
  await reconcileLibraryChanges({
    accountId:'teacher-reconcile',
    revision:4,
    meta:{library_revision:5,library_deferred:{c1:5}},
    records:{c1:{active:1,serial:1,working}},
    controller:{async editAndCommitClass(id,fn){
      await fn({active:1,serial:2,working});
      return {status:'unchanged'};
    }},
    loadLibraries:async()=>new Map(),
    setMeta:async patch=>patches.push(patch)
  });
  assert.equal(patches.at(-1).library_revision,5);
  assert.equal(patches.at(-1).library_deferred.c1,5);

  await reconcileLibraryChanges({
    accountId:'teacher-reconcile',
    revision:4,
    meta:{library_revision:5,library_deferred:{c1:5}},
    records:{c1:{active:1,serial:1,working}},
    controller:{async editAndCommitClass(){
      throw Object.assign(Error('Conflict'),{code:'WORKSPACE_CHANGED',status:409});
    }},
    loadLibraries:async()=>new Map(),
    setMeta:async patch=>patches.push(patch)
  });
  assert.equal(patches.at(-1).library_revision,5);
  assert.equal(patches.at(-1).library_deferred.c1,5);
});
