import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceStore} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {encodeWorkspace,decodeWorkspace} from '../../../web/classes-data/workspace-compression-worker.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
const namespace={environment:'test',origin:'test',accountId:'teacher',fixture:'basic',schema:2};
const empty=()=>({schema_version:1,teacher_id:'teacher',revision:0,classes:[],archive_catalog:[]});
function setup(){
  let durable,reads=0,sends=[],remote=empty(),failure=null,readFailure=null;
  const storage={read:async()=>structuredClone(durable),update:async fn=>{durable=structuredClone(fn(durable));return structuredClone(durable);}};
  const transport={readWorkspace:async()=>{reads++;if(readFailure)throw readFailure;return structuredClone(remote);},commit:async req=>{sends.push(structuredClone(req));if(failure)throw failure;return {save_id:req.save_id,revision:req.base_revision+1};}};
  const make=()=>createClassesAdapter({namespace,store:createWorkspaceStore(namespace,{storage}),transport,
    prepareSave:async(ws,{base_revision})=>({save_id:'save-id',base_revision,parts:await encodeWorkspace(ws)}),
    gate:{acquire:async()=>true,snapshot:()=>({active:true}),release(){}},online:()=>true});
  return {make,reads:()=>reads,sends,remote:ws=>{remote=ws;},fail:e=>{failure=e;},failRead:e=>{readFailure=e;}};
}
const create={type:'create',kind:'class',entity:{id:'c',title:'Example'}};
test('dirty refresh and reopen never fetch a workspace; acknowledgement does not fetch either',async()=>{
  const f=setup();let a=f.make();await a.load();await a.edit(create);await a.refresh();assert.equal(f.reads(),1);a.close();
  a=f.make();await a.load();assert.equal(f.reads(),1);assert.equal(a.snapshot().dirty,true);
  await a.save();assert.equal(f.reads(),1);assert.equal(a.snapshot().dirty,false);assert.equal(a.snapshot().dashboard.revision,1);
});
test('conflict retains draft; only explicit discard loads remote',async()=>{
  const f=setup(),a=f.make();await a.load();await a.edit(create);
  f.fail(Object.assign(Error('conflict'),{code:'WORKSPACE_CHANGED',status:409}));await a.save();
  assert.equal(a.snapshot().status,'conflict');assert.equal(a.snapshot().dashboard.classes_teaching.length,1);
  await a.refresh();assert.equal(f.reads(),1);f.remote({...empty(),revision:2});await a.discardAndReload();
  assert.equal(a.snapshot().dashboard.revision,2);assert.equal(a.snapshot().dirty,false);
});
test('ambiguous save retries exact bytes and ID',async()=>{
  const f=setup(),a=f.make();await a.load();await a.edit(create);f.fail(Error('network'));await a.save();
  assert.equal(a.snapshot().pending,true);f.fail(null);await a.save();assert.deepEqual(f.sends[0],f.sends[1]);
});
test('browser compresses one complete JSON and decodes it losslessly',async()=>{
  const ws=applyCommand(empty(),create).workspace;const parts=await encodeWorkspace(ws);
  assert.equal(parts.length,1);assert.deepEqual(await decodeWorkspace(parts[0]),ws);
});
test('close and assignment cutoff are applied locally',()=>{
  let ws=applyCommand(empty(),create).workspace;ws=applyCommand(ws,{type:'create',kind:'unit',target_id:'c',entity:{id:'u',title:'Unit'}}).workspace;
  ws=applyCommand(ws,{type:'create',kind:'assignment',target_id:'u',entity:{id:'a',title:'Assignment'}}).workspace;
  ws=applyCommand(ws,{type:'lifecycle',target_id:'a',operation:'close'},{now:()=>100}).workspace;
  assert.equal(ws.classes[0].units[0].items[0].closes_at,100);
  assert.equal(ws.classes[0].units[0].items[0].close_origin,'manual_close');
});

test('failed discard never erases a local draft',async()=>{
  const f=setup(),a=f.make();await a.load();await a.edit(create);f.failRead(Error('offline'));
  await assert.rejects(a.discardAndReload(),/offline/);assert.equal(a.snapshot().dirty,true);assert.equal(a.snapshot().dashboard.classes_teaching.length,1);
});
