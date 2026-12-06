import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryWorkspaceStorage,createWorkspaceStore} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {encodeWorkspace,decodeWorkspace} from '../../../web/classes-data/workspace-compression-worker.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';

const namespace={environment:'test',origin:'test',accountId:'teacher',fixture:'basic',schema:2};
const empty=(revision=0,classes=[])=>({schema_version:1,teacher_id:'teacher',revision,classes});

function setup({initialNow=1_000_000}={}){
  const activeStorage=createMemoryWorkspaceStorage();
  const inactiveStorage=createMemoryWorkspaceStorage();
  let currentNow=initialNow,isOnline=true,seq=0;
  let remoteActive=empty(),remoteInactive=empty();
  let revChecks=0,readsActive=0,readsInactive=0;
  const sendsActive=[],sendsInactive=[],order=[];
  let failActive=null,failInactive=null,failReadActive=null,failReadInactive=null;

  const transport={
    readRevisions:async()=>{
      revChecks++;order.push('revisions');
      return {
        active:{revision:remoteActive.revision,updated_at:currentNow},
        inactive:{revision:remoteInactive.revision,updated_at:currentNow}
      };
    },
    readWorkspace:async(active=1)=>{
      if(active===1){
        readsActive++;order.push('read:1');
        if(failReadActive)throw failReadActive;
        return structuredClone(remoteActive);
      }
      readsInactive++;order.push('read:0');
      if(failReadInactive)throw failReadInactive;
      return structuredClone(remoteInactive);
    },
    commit:async(req,active=1)=>{
      order.push('commit:'+active);
      if(active===1){
        sendsActive.push(structuredClone(req));
        const err=typeof failActive==='function'?failActive(req):failActive;
        if(err)throw err;
        const decoded=await decodeWorkspace(new Uint8Array(await new Blob(req.parts).arrayBuffer()));
        remoteActive={...decoded,revision:req.base_revision+1};
        return {save_id:req.save_id,revision:remoteActive.revision};
      }
      sendsInactive.push(structuredClone(req));
      const err=typeof failInactive==='function'?failInactive(req):failInactive;
      if(err)throw err;
      const decoded=await decodeWorkspace(new Uint8Array(await new Blob(req.parts).arrayBuffer()));
      remoteInactive={...decoded,revision:req.base_revision+1};
      return {save_id:req.save_id,revision:remoteInactive.revision};
    }
  };

  const make=(opts={})=>createClassesAdapter({
    namespace,
    store:createWorkspaceStore(namespace,{storage:activeStorage}),
    inactiveStore:createWorkspaceStore(namespace,{storage:inactiveStorage}),
    transport,
    prepareSave:async(ws,{base_revision})=>({
      save_id:'save-'+(++seq),
      base_revision,
      parts:await encodeWorkspace({schema_version:ws.schema_version,teacher_id:ws.teacher_id,revision:ws.revision,classes:ws.classes})
    }),
    gate:{acquire:async()=>true,snapshot:()=>({active:true}),release(){}},
    online:()=>isOnline,
    now:()=>currentNow,
    ...opts
  });

  return {
    make,
    counts:()=>({revChecks,readsActive,readsInactive,sendsActive:sendsActive.length,sendsInactive:sendsInactive.length}),
    sendsActive,sendsInactive,order,
    setRemoteActive:ws=>{remoteActive=structuredClone(ws);},
    setRemoteInactive:ws=>{remoteInactive=structuredClone(ws);},
    remoteActive:()=>structuredClone(remoteActive),
    remoteInactive:()=>structuredClone(remoteInactive),
    setOnline:v=>{isOnline=v;},
    setNow:v=>{currentNow=v;},
    failActive:e=>{failActive=e;},
    failInactive:e=>{failInactive=e;},
    failReadActive:e=>{failReadActive=e;},
    failReadInactive:e=>{failReadInactive=e;}
  };
}

const create=(id='c',title='Example',extra={})=>({type:'create',kind:'class',entity:{id,title,...extra}});

test('startup hydrates IndexedDB before server checks, skips unchanged downloads, and skips all network on dirty/pending/offline',async()=>{
  const f=setup();
  let a=f.make();
  await a.load();
  // Initial empty revision 0 requires only revision metadata check, zero BLOB downloads.
  assert.deepEqual(f.counts(),{revChecks:1,readsActive:0,readsInactive:0,sendsActive:0,sendsInactive:0});

  await a.edit(create('c1','Class 1'));
  await a.save();
  assert.deepEqual(f.counts(),{revChecks:1,readsActive:0,readsInactive:0,sendsActive:1,sendsInactive:0});
  a.close();

  // Clean reopen: hydrates local cached workspace BEFORE beforeFresh/revisions, then skips download because revisions match!
  const seen=[];
  let beforeFreshCalls=0;
  a=f.make({onChange:s=>seen.push(s)});
  await a.load({beforeFresh:async()=>{
    beforeFreshCalls++;
    assert.equal(seen.at(-1).dashboard.classes_teaching[0].title,'Class 1');
    return true;
  }});
  assert.equal(beforeFreshCalls,1);
  assert.deepEqual(f.counts(),{revChecks:2,readsActive:0,readsInactive:0,sendsActive:1,sendsInactive:0});

  // Dirty edit + refresh + reopen: ZERO server calls (no beforeFresh, no revisions, no reads)
  await a.edit({type:'rename',target_id:'c1',title:'Unsaved Draft'});
  await a.refresh({beforeFresh:async()=>{beforeFreshCalls++;return true;}});
  a.close();
  a=f.make();
  await a.load({beforeFresh:async()=>{beforeFreshCalls++;return true;}});
  assert.equal(beforeFreshCalls,1);
  assert.deepEqual(f.counts(),{revChecks:2,readsActive:0,readsInactive:0,sendsActive:1,sendsInactive:0});
  assert.equal(a.snapshot().dirty,true);
  assert.equal(a.snapshot().dashboard.classes_teaching[0].title,'Unsaved Draft');

  // Offline save retains pending outbox; reload offline or online does not auto-retry or contact server
  f.setOnline(false);
  await a.save();
  assert.equal(a.snapshot().status,'pending-offline');
  assert.equal(a.snapshot().pending,true);
  a.close();
  f.setOnline(true);
  a=f.make();
  await a.load({beforeFresh:async()=>{beforeFreshCalls++;return true;}});
  assert.equal(beforeFreshCalls,1);
  assert.equal(a.snapshot().pending,true);
  assert.equal(f.counts().sendsActive,1);
  await a.save();
  assert.equal(f.counts().sendsActive,2);
  assert.equal(a.snapshot().dirty,false);
  assert.equal(a.snapshot().dashboard.revision,2);
  a.close();

  // Clean offline reopen makes zero requests and renders cached workspace
  f.setOnline(false);
  a=f.make();
  await a.load({beforeFresh:async()=>assert.fail('must not call beforeFresh offline')});
  assert.equal(a.snapshot().status,'offline');
  assert.equal(a.snapshot().dashboard.classes_teaching[0].title,'Unsaved Draft');
  assert.equal(f.counts().revChecks,2);
});

test('conditional downloads fetch only the workspace whose revision changed; normal Save Workspace never uploads inactive classes',async()=>{
  const f=setup();
  f.setRemoteActive(empty(1,[{id:'a1',title:'Active Class',publication_state:'draft',starts_at:null,ends_at:null,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}]));
  f.setRemoteInactive(empty(2,[{id:'p1',title:'Past Class',publication_state:'published',starts_at:100,ends_at:200,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}]));

  const a=f.make();
  await a.load();
  assert.deepEqual(f.counts(),{revChecks:1,readsActive:1,readsInactive:1,sendsActive:0,sendsInactive:0});
  assert.equal(a.snapshot().dashboard.classes_teaching.length,2);

  // Refresh when nothing changed: zero BLOB downloads
  await a.refresh();
  assert.deepEqual(f.counts(),{revChecks:2,readsActive:1,readsInactive:1,sendsActive:0,sendsInactive:0});

  // Only inactive revision changes on server -> downloads ONLY active=0, skips active=1
  f.setRemoteInactive(empty(3,[
    {id:'p1',title:'Past Class',publication_state:'published',starts_at:100,ends_at:200,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]},
    {id:'p2',title:'Past Class 2',publication_state:'published',starts_at:100,ends_at:300,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}
  ]));
  await a.refresh();
  assert.deepEqual(f.counts(),{revChecks:3,readsActive:1,readsInactive:2,sendsActive:0,sendsInactive:0});
  assert.equal(a.snapshot().dashboard.classes_teaching.length,3);

  // Normal edit & Save Workspace: exclusively saves active=1, never includes/compresses/uploads inactive classes!
  await a.edit({type:'rename',target_id:'a1',title:'Active Updated'});
  await a.save();
  assert.deepEqual(f.counts(),{revChecks:3,readsActive:1,readsInactive:2,sendsActive:1,sendsInactive:0});
  const uploadedActive=await decodeWorkspace(f.sendsActive[0].parts[0]);
  assert.deepEqual(uploadedActive.classes.map(c=>c.id),['a1']);
  assert.equal(uploadedActive.archive_catalog,undefined);
  assert.equal(f.remoteInactive().revision,3);
});

test('browser-controlled archival saves inactive FIRST before removing from active, prevents data loss on failure, and enforces read-only past classes',async()=>{
  const f=setup({initialNow:10_000});
  const a=f.make();
  await a.load();
  await a.edit(create('c-stay','Current Class'));
  await a.edit(create('c-end','Ending Class'));
  await a.edit({type:'lifecycle',target_id:'c-end',operation:'publish'});
  await a.save();
  assert.equal(f.counts().sendsActive,1);assert.equal(f.counts().sendsInactive,0);

  // Close the published class (ends_at <= now -> inactive/past)
  await a.edit({type:'lifecycle',target_id:'c-end',operation:'close'});
  // Past class immediately becomes read-only for mutations, but copy is still allowed
  await assert.rejects(a.edit({type:'rename',target_id:'c-end',title:'Should Fail'}),{code:'READ_ONLY'});

  // Simulate failure on inactive upload (active=0): active workspace must NOT be saved or stripped!
  f.failInactive(Error('temporary D1 error'));
  f.order.length=0;
  await a.save();
  assert.equal(f.counts().sendsInactive,1);
  assert.equal(f.counts().sendsActive,1); // active NOT saved while inactive failed!
  assert.equal(f.remoteActive().classes.length,2); // c-end NOT lost!
  assert.equal(a.snapshot().dashboard.classes_teaching.some(c=>c.id==='c-end'),true);

  // Retry Save Workspace once network recovers: retries exact inactive outbox FIRST, then saves active WITHOUT c-end!
  f.failInactive(null);
  f.order.length=0;
  await a.save();
  assert.deepEqual(f.order,['commit:0','commit:1']);
  assert.deepEqual(f.sendsInactive[0],f.sendsInactive[1]); // exact retry save_id & bytes
  assert.deepEqual(f.remoteInactive().classes.map(c=>c.id),['c-end']);
  assert.deepEqual(f.remoteActive().classes.map(c=>c.id),['c-stay']);
  assert.equal(f.remoteInactive().revision,1);
  assert.equal(f.remoteActive().revision,2);

  // Archived class remains visible, read-only, searchable, and copyable into a new draft active class
  const pastView=a.snapshot().dashboard.classes_teaching.find(c=>c.id==='c-end');
  assert.equal(pastView.read_only,true);
  assert.equal(pastView.status,'past');
  await assert.rejects(a.edit({type:'delete',target_id:'c-end'}),{code:'READ_ONLY'});
  await a.edit({type:'copy',target_id:'c-end',new_id:'c-copy',title:'Ending Class Copy'});
  const copyView=a.snapshot().dashboard.classes_teaching.find(c=>c.id==='c-copy');
  assert.equal(copyView.publication_state,'draft');
  assert.equal(copyView.read_only,false);
  await a.save();
  // Normal save of the new draft copy never touches inactive!
  assert.equal(f.counts().sendsInactive,2);
  assert.deepEqual(f.remoteActive().classes.map(c=>c.id),['c-stay','c-copy']);
});

test('archival handles inactive 409 conflict by reloading latest inactive and merging without losing remote archived classes',async()=>{
  const f=setup({initialNow:10_000});
  const a=f.make();
  await a.load();
  await a.edit(create('c-end','Ending Class'));
  await a.edit({type:'lifecycle',target_id:'c-end',operation:'publish'});
  await a.save();
  await a.edit({type:'lifecycle',target_id:'c-end',operation:'close'});

  // Another device archived 'p-other' into inactive revision 1 before our archival attempt
  let conflictOnce=true;
  f.setRemoteInactive(empty(1,[{id:'p-other',title:'Remote Past',publication_state:'published',starts_at:10,ends_at:20,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}]));
  f.failInactive(()=>{
    if(conflictOnce){conflictOnce=false;return Object.assign(Error('conflict'),{code:'WORKSPACE_CHANGED',status:409});}
    return null;
  });

  await a.save();
  assert.deepEqual(f.remoteInactive().classes.map(c=>c.id),['p-other','c-end']);
  assert.equal(f.remoteInactive().revision,2);
  assert.deepEqual(f.remoteActive().classes,[]);
  assert.equal(f.remoteActive().revision,2);
});

test('clean online sync automatically transfers classes that ended by clock progression',async()=>{
  const f=setup({initialNow:10_000});
  const a=f.make();
  await a.load();
  await a.edit(create('c-timed','Timed Class',{starts_at:5_000,ends_at:20_000}));
  await a.edit({type:'lifecycle',target_id:'c-timed',operation:'publish'});
  await a.save();
  assert.deepEqual(f.remoteActive().classes.map(c=>c.id),['c-timed']);
  assert.deepEqual(f.remoteInactive().classes,[]);

  // Advance clock past ends_at and refresh online cleanly
  f.setNow(25_000);
  await a.refresh();
  assert.deepEqual(f.remoteInactive().classes.map(c=>c.id),['c-timed']);
  assert.deepEqual(f.remoteActive().classes,[]);
  assert.equal(a.snapshot().dashboard.classes_teaching[0].read_only,true);
});

test('conflict retains draft; only explicit discard loads remote; failed discard never erases draft',async()=>{
  const f=setup(),a=f.make();await a.load();await a.edit(create());
  f.failActive(Object.assign(Error('conflict'),{code:'WORKSPACE_CHANGED',status:409}));await a.save();
  assert.equal(a.snapshot().status,'conflict');assert.equal(a.snapshot().dashboard.classes_teaching.length,1);
  await a.refresh();assert.equal(f.counts().readsActive,0);
  f.failReadActive(Error('offline'));
  await assert.rejects(a.discardAndReload(),/offline/);
  assert.equal(a.snapshot().dirty,true);assert.equal(a.snapshot().dashboard.classes_teaching.length,1);
  f.failReadActive(null);f.setRemoteActive(empty(2));
  await a.discardAndReload();
  assert.equal(a.snapshot().dashboard.revision,2);assert.equal(a.snapshot().dirty,false);
});

test('ambiguous save retries exact bytes and ID',async()=>{
  const f=setup(),a=f.make();await a.load();await a.edit(create());f.failActive(Error('network'));await a.save();
  assert.equal(a.snapshot().pending,true);f.failActive(null);await a.save();assert.deepEqual(f.sendsActive[0],f.sendsActive[1]);
});

test('browser compresses one complete JSON and decodes it losslessly',async()=>{
  const ws=applyCommand(empty(),create()).workspace;const parts=await encodeWorkspace(ws);
  assert.equal(parts.length,1);assert.deepEqual(await decodeWorkspace(parts[0]),ws);
});

test('close and assignment cutoff are applied locally',()=>{
  let ws=applyCommand(empty(),create()).workspace;ws=applyCommand(ws,{type:'create',kind:'unit',target_id:'c',entity:{id:'u',title:'Unit'}}).workspace;
  ws=applyCommand(ws,{type:'create',kind:'assignment',target_id:'u',entity:{id:'a',title:'Assignment'}}).workspace;
  ws=applyCommand(ws,{type:'lifecycle',target_id:'a',operation:'close'},{now:()=>100}).workspace;
  assert.equal(ws.classes[0].units[0].items[0].closes_at,100);
  assert.equal(ws.classes[0].units[0].items[0].close_origin,'manual_close');
});
