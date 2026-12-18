import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace,libraryNamespace,libraryLockPrefix} from '../../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage,namespaceKey,teacherClassNamespace} from '../../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../../web/classes-data/workspace-compression-worker.js';

const entry=(type='lesson',revision=0)=>({id:'one',library_type:type,title:'Original',tags:[],favorite:false,revision,...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{})});
test('all four Library codecs round trip and reject class-only settings',async()=>{
  for(const type of ['class','unit','assignment','lesson']){
    assert.deepEqual(await decodeLibraryEntry(await encodeLibraryEntry(entry(type))),entry(type));
    await assert.rejects(encodeLibraryEntry({...entry(type),starts_at:10}));
  }
});
test('Library namespaces and lock names isolate types, accounts and Classes',()=>{
  const types=['class','unit','assignment','lesson'];
  const keys=types.map(type=>namespaceKey(libraryNamespace({accountId:'a',type})));
  assert.equal(new Set(keys).size,4);
  assert.ok(!keys.includes(namespaceKey(teacherClassNamespace({accountId:'a'}))));
  assert.notEqual(keys[0],namespaceKey(libraryNamespace({accountId:'b',type:'class'})));
  assert.equal(new Set(types.map(libraryLockPrefix)).size,4);
});
test('offline edits survive reload, unchanged entries are not downloaded, retries preserve save ID and payload',async()=>{
  let online=true,revision=1,reads=0,fail=true;
  let remote=entry('lesson',1),seen=[];
  const storage=createMemoryClassStorage();
  const transport={
    manifest:async()=>({library_revision:revision,entries:[{entry_id:'one',library_type:'lesson',revision}]}),
    read:async()=>{reads++;return {revision,type:'lesson',bytes:await encodeLibraryEntry(remote)};},
    commit:async box=>{
      seen.push(box);if(fail)throw Error('Lost response');
      revision++;remote={...await decodeLibraryEntry(box.bytes),revision};
      return {entry_id:box.id,library_type:'lesson',revision,save_id:box.save_id};
    }
  };
  const open=()=>createLibraryWorkspace({accountId:'a',type:'lesson',storage,transport,online:()=>online,encode:encodeLibraryEntry,decode:decodeLibraryEntry,saveId:()=> 'stable'});
  let w=open();
  await w.refresh();await w.refresh();assert.equal(reads,1);
  online=false;await w.save({...remote,title:'Offline edit'});
  assert.equal((await w.getAccepted('one')).title,'Original');
  await w.save({...await w.get('one'),title:'Offline edit'});
  assert.equal((await w.getAccepted('one')).title,'Original');
  w.close();
  w=open();assert.equal((await w.list())[0].title,'Offline edit');
  online=true;await w.refresh();assert.equal((await w.records())[0].status,'pending');
  fail=false;await w.refresh();assert.equal(seen.length,2);assert.deepEqual(seen[0],seen[1]);
  assert.equal((await w.list())[0].revision,2);assert.equal((await w.records())[0].outbox,null);w.close();
});
test('conflict does not discard local intent when server removes the entry',async()=>{
  let online=false;
  const storage=createMemoryClassStorage(),w=createLibraryWorkspace({accountId:'a',type:'lesson',storage,online:()=>online,encode:encodeLibraryEntry,decode:decodeLibraryEntry,saveId:()=> 'stable',
    transport:{manifest:async()=>({library_revision:2,entries:[]}),commit:async()=>{throw Object.assign(Error('Conflict'),{status:409});}}});
  await w.save(entry());online=true;await w.refresh();
  assert.equal((await w.records())[0].status,'conflict');assert.equal((await w.list())[0].title,'Original');
  await assert.rejects(w.save(entry()),{code:'SAVE_PENDING'});w.close();
});


test('offline Library edits coalesce only before their first send; ambiguous attempts stay frozen',async()=>{
  let online=false,fail=true;
  const ws=createLibraryWorkspace({accountId:'teacher',type:'lesson',storage:createMemoryClassStorage(),
    encode:encodeLibraryEntry,decode:decodeLibraryEntry,online:()=>online,
    transport:{async manifest(){return {library_revision:1,entries:[]};},async commit(){if(fail)throw Error('lost reply');}}
  });
  await ws.save(entry('lesson',0));
  await ws.save({...await ws.get('one'),title:'Second offline edit'});
  assert.equal((await ws.get('one')).title,'Second offline edit');
  assert.equal((await ws.records())[0].attempted,false);
  online=true;
  await ws.refresh();
  assert.equal((await ws.records())[0].attempted,true);
  await assert.rejects(ws.save({...await ws.get('one'),title:'Must stay frozen'}),/pending Library change/);
  assert.equal((await ws.get('one')).title,'Second offline edit');
  ws.close();
});


test('all four Library readers show accepted content and never mutate shared pending work',async t=>{
  for(const type of ['class','unit','assignment','lesson'])await t.test(type,async()=>{
    const storage=createMemoryClassStorage();
    let online=true,revision=1,commits=0,reads=0,remoteTitle='Original';
    const saved=id=>({...entry(type,revision),id,title:id==='one'?remoteTitle:'Delete later'});
    const transport={
      async manifest(){return {library_revision:revision,entries:['one','two'].map(entry_id=>({entry_id,library_type:type,revision}))};},
      async read(id){reads++;return {revision,type,bytes:await encodeLibraryEntry(saved(id))};},
      async commit(){commits++;throw Error('Reader must not commit');}
    };
    const open=canWrite=>createLibraryWorkspace({accountId:'teacher',type,storage,transport,online:()=>online,canWrite,
      encode:encodeLibraryEntry,decode:decodeLibraryEntry});
    const writer=open(()=>true),reader=open(()=>false);
    t.after(()=>{writer.close();reader.close();});
    await writer.refresh();
    online=false;
    await writer.save({...saved('one'),title:'Unsaved update'});
    await writer.remove(saved('two'));
    await writer.save({...entry(type),id:'new',title:'Unsaved new'});
    const before=await storage.readAll();
    assert.equal(reader.isReadOnly(),true);
    assert.deepEqual((await reader.list()).map(e=>e.title),['Delete later','Original']);
    assert.equal((await reader.get('one')).title,'Original');
    assert.equal((await reader.get('two')).title,'Delete later');
    assert.equal(await reader.get('new'),null);
    assert.ok((await reader.records()).every(rec=>!rec.outbox&&!rec.deleted&&!rec.accepted_bytes));
    await assert.rejects(reader.save(saved('one')),{code:'READ_ONLY'});
    await assert.rejects(reader.remove(saved('two')),{code:'READ_ONLY'});
    await assert.rejects(reader.discard('one'),{code:'READ_ONLY'});
    await reader.refresh();
    online=true;
    const initialReads=reads;
    await reader.refresh();
    assert.equal(reads,initialReads,'unchanged accepted bytes must be reused');
    revision=2;remoteTitle='New accepted revision';
    await reader.refresh();
    assert.equal((await reader.getAccepted('one')).title,'New accepted revision');
    assert.equal((await reader.get('one')).revision,2);
    assert.equal(await reader.get('new'),null);
    assert.equal(commits,0);
    assert.deepEqual(await storage.readAll(),before,'reader cannot change shared records, outbox or metadata');
    assert.equal((await writer.get('one')).title,'Unsaved update');
    assert.equal(await writer.get('two'),null);
  });
});

test('losing Library ownership during commit preserves the attempted outbox for the next editor',async()=>{
  const storage=createMemoryClassStorage();
  let owner=true,commits=0;
  const ws=createLibraryWorkspace({accountId:'teacher',type:'lesson',storage,canWrite:()=>owner,
    encode:encodeLibraryEntry,decode:decodeLibraryEntry,
    transport:{async commit(box){
      commits++;owner=false;
      return {entry_id:box.id,library_type:'lesson',revision:1,save_id:box.save_id};
    }}
  });
  try{
    const outcome=await ws.save(entry());
    const persisted=await storage.readClass('one');
    assert.equal(outcome.status,'pending');
    assert.equal(commits,1);
    assert.equal(persisted.attempted,true);
    assert.equal(persisted.status,'pending');
    assert.equal(persisted.outbox.save_id,outcome.record.outbox.save_id);
    assert.equal(await ws.get('one'),null);
    assert.deepEqual(await ws.list(),[]);
  }finally{ws.close();}
});


test('readers reject unauthorized refresh, validate supplied manifests and recover missing accepted bytes online',async()=>{
  const storage=createMemoryClassStorage();
  const original=entry('lesson',1);
  let online=false,allowed=true,reads=0,commits=0;
  const bytes=await encodeLibraryEntry(original);
  await storage.updateClass('one',()=>({id:'one',type:'lesson',revision:1,bytes,outbox:{save_id:'pending'},accepted_bytes:null}));
  const transport={async manifest(){return {library_revision:1,entries:[{entry_id:'one',library_type:'lesson',revision:1}]};},
    async read(){reads++;return {type:'lesson',revision:1,bytes};},
    async commit(){commits++;throw Error('not allowed');}};
  const reader=createLibraryWorkspace({accountId:'teacher',type:'lesson',storage,transport,online:()=>online,
    authorize:async write=>{assert.equal(write,false);return allowed;},canWrite:()=>false,encode:encodeLibraryEntry,decode:decodeLibraryEntry});
  try{
    await assert.rejects(reader.getAccepted('one'),/unavailable offline/);
    online=true;allowed=false;
    await assert.rejects(reader.refresh(),{code:'ACCOUNT_CHANGED'});
    allowed=true;
    assert.equal((await reader.getAccepted('one')).title,'Original');
    await assert.rejects(reader.refresh({manifest:{library_revision:1,entries:[{entry_id:'one',library_type:'unit',revision:1}]}}),/Invalid Library manifest entry/);
    const manifest=await transport.manifest();
    assert.equal((await reader.refresh({manifest}))[0].title,'Original');
    assert.equal(reads,2);
    assert.equal(commits,0);
    assert.equal((await storage.readClass('one')).outbox.save_id,'pending');
  }finally{reader.close();}
  await assert.rejects(reader.refresh(),{code:'CLOSED'});
});

test('owner can discard a never-accepted offline entry without a server commit',async()=>{
  const storage=createMemoryClassStorage();
  const ws=createLibraryWorkspace({accountId:'teacher',type:'lesson',storage,online:()=>false,encode:encodeLibraryEntry,decode:decodeLibraryEntry});
  try{
    await ws.save(entry());
    await ws.remove(entry());
    assert.equal(await storage.readClass('one'),null);
    assert.deepEqual(await ws.list(),[]);
  }finally{ws.close();}
});

test('owner refresh without flush protects a pending entry and explicit conflict discard reloads accepted data',async()=>{
  let online=true,revision=1,commits=0,reads=0;
  const storage=createMemoryClassStorage();
  const transport={async manifest(){return {library_revision:revision,entries:[{entry_id:'one',library_type:'lesson',revision}]};},
    async read(){reads++;return {type:'lesson',revision,bytes:await encodeLibraryEntry({...entry('lesson',revision),title:'Saved revision '+revision})};},
    async commit(){commits++;throw Object.assign(Error('Conflict'),{status:409});}};
  const ws=createLibraryWorkspace({accountId:'teacher',type:'lesson',storage,transport,online:()=>online,
    encode:encodeLibraryEntry,decode:decodeLibraryEntry});
  try{
    await ws.refresh();await ws.refresh();assert.equal(reads,1);
    online=false;await ws.save({...await ws.get('one'),title:'Pending local'});
    const pending=await storage.readClass('one');
    online=true;revision=2;
    await ws.refresh({flush:false});
    assert.equal(commits,0);assert.equal(reads,1);
    assert.deepEqual(await storage.readClass('one'),pending);
    await ws.refresh();assert.equal(commits,1);
    assert.equal((await storage.readClass('one')).status,'conflict');
    await ws.discard('one');
    assert.equal((await ws.getAccepted('one')).title,'Saved revision 2');
    assert.equal((await storage.readClass('one')).outbox,null);
  }finally{ws.close();}
});
