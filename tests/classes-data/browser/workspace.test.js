import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceStore,namespaceKey} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {renderWorkspace,searchWorkspace,applyCommand} from '../../../web/classes-data/render-model.js';

const namespace={environment:'test',origin:'https://example.test',accountId:'teacher',fixture:'basic',schema:1};
const base=(revision=1,title='Original')=>({schema_version:1,teacher_id:'teacher',revision,archive_catalog_revision:0,classes:[
  {id:'c',title,revision,publication_state:'draft',tags:['ASL'],favorite:false,units:[
    {id:'u',title:'Unit',publication_state:'draft',items:[{id:'l',type:'lesson',title:'Lesson',publication_state:'draft'},{id:'a',type:'assignment',title:'Assignment',publication_state:'draft'}]}]}]});
const head=revision=>({revision,generation_id:'g'+revision});
function disk(){
  let value,fail=false;
  return {read:async()=>structuredClone(value),update:async fn=>{
    const next=fn(structuredClone(value));
    if(fail){fail=false;throw Object.assign(new Error('quota'),{name:'QuotaExceededError'});}
    value=structuredClone(next);return structuredClone(value);
  },fail(){fail=true;}};
}
function lockPool(){
  let held=false;
  return ()=>{let active=false;return {
    async acquire(){if(held)return false;held=active=true;return true;},
    snapshot:()=>({active}),release(){if(active)held=false;active=false;}
  };};
}
function harness({storage=disk(),gate=lockPool()(),comparisonGeneration=null}={}){
  let current=base(),id=0,offline=false,headFailure=false,lost=false,conflict=false,commits=0,reads=0,stages=0,receipt=null;
  const generations=new Map([['g1',current]]);
  const store=createWorkspaceStore(namespace,{storage});
  const transport={
    async readManifest(){reads++;if(offline||headFailure)throw Error('network');return head(current.revision);},
    async readWorkspace(h){reads++;return structuredClone(generations.get(h.generation_id));},
    async readGeneration(id){reads++;return head(generations.get(id).revision);},
    async readSave(id){reads++;return receipt?.save_id===id?{receipt}:null;},
    async stageChunk(){stages++;},
    async commit(request){
      commits++;
      if(conflict)throw Object.assign(Error('conflict'),{code:'WORKSPACE_CHANGED',current_revision:current.revision,generation_id:'g'+current.revision});
      const snapshot=JSON.parse(request.root_descriptor.payload);current={...snapshot,revision:current.revision+1};
      generations.set('g'+current.revision,current);
      receipt={save_id:request.save_id,request_hash:request.request_hash,committed_revision:current.revision,generation_id:'g'+current.revision};
      if(lost){lost=false;throw Error('response lost');}return receipt;
    }
  };
  const prepareSave=async(snapshot,options)=>({request:{save_id:'save'+ ++id,request_hash:'hash'+id,root_descriptor:{payload:JSON.stringify(snapshot)},...options},chunks:[{chunk_id:'chunk',gzip:new Uint8Array([1,2])}]});
  const adapter=createClassesAdapter({namespace,store,transport,prepareSave,gate,comparisonGeneration,online:()=>!offline});
  return {adapter,store,transport,storage,prepareSave,counts:()=>({commits,reads,stages}),offline:v=>offline=v,headFailure:v=>headFailure=v,lost:v=>lost=v,conflict:v=>conflict=v,
    advance(v){current=v;generations.set('g'+v.revision,v);}};
}
const rename=title=>({type:'rename',target_id:'c',title});
test('namespace isolates account, fixture, environment and schema',()=>{
  for(const [key,value] of Object.entries(namespace))assert.notEqual(namespaceKey(namespace),namespaceKey({...namespace,[key]:value+'x'}));
  assert.throws(()=>namespaceKey({...namespace,accountId:''}),{code:'INVALID_NAMESPACE'});
});
test('atomic local durability, quota rollback, and reload',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Local'));
  h.storage.fail();await assert.rejects(h.adapter.edit(rename('Lost')),{name:'QuotaExceededError'});
  const persisted=await h.store.hydrate();
  assert.equal(persisted.working.classes[0].title,'Local');assert.equal(persisted.journal.length,1);
  h.adapter.close();const reopened=harness({storage:h.storage});await reopened.adapter.load();
  assert.equal(reopened.adapter.snapshot().dashboard.classes_teaching[0].name,'Local');
  assert.equal(reopened.adapter.snapshot().dirty,true);
});
test('offline save freezes bytes; receipt recovery does not commit twice',async()=>{
  const h=harness();await h.adapter.load();h.offline(true);await h.adapter.edit(rename('Offline'));
  assert.equal((await h.adapter.save()).status,'pending-offline');
  const frozen=(await h.store.hydrate()).outbox;
  await assert.rejects(h.adapter.edit(rename('Blocked')),{code:'SAVE_PENDING'});
  h.offline(false);h.lost(true);
  assert.equal((await h.adapter.refresh()).status,'pending');
  assert.deepEqual((await h.store.hydrate()).outbox.request,frozen.request);
  assert.equal((await h.adapter.refresh()).status,'saved');
  assert.equal(h.counts().commits,1);assert.equal(h.counts().stages,1);
});
test('persist accepted receipt when head check fails; recover latest not historical',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Saved'));
  h.headFailure(true);
  assert.equal((await h.adapter.save()).status,'acknowledgment-pending');
  assert.ok((await h.store.hydrate()).outbox.receipt);
  h.advance(base(3,'Newer device'));h.headFailure(false);
  const recovered=await h.adapter.refresh();
  assert.equal(recovered.dashboard.classes_teaching[0].name,'Newer device');
  assert.equal(h.counts().commits,1);
});
test('freshness check failure allows draft, later target deletion is detected',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('First'));await h.adapter.save();
  h.headFailure(true);await h.adapter.edit(rename('Local after failure'));
  assert.equal(h.adapter.snapshot().needs_freshness_check,true);
  h.headFailure(false);await h.adapter.refresh();
  assert.equal(h.adapter.snapshot().dashboard.classes_teaching[0].name,'Local after failure');
  const h2=harness();await h2.adapter.load();await h2.adapter.edit(rename('First'));await h2.adapter.save();
  h2.advance({...base(3),classes:[]});
  await assert.rejects(h2.adapter.edit(rename('Deleted')),{code:'TARGET_DELETED'});
});
test('only one editable tab; comparison never takes ownership or tracks latest',async()=>{
  const gate=lockPool(),storage=disk();
  const a=harness({storage,gate:gate()}),b=harness({storage,gate:gate()});
  await a.adapter.load();await a.adapter.edit(rename('Private draft'));await b.adapter.load();
  assert.equal(b.adapter.snapshot().dashboard.classes_teaching[0].name,'Original');
  await assert.rejects(b.adapter.edit(rename('No')),{code:'READ_ONLY'});
  const c=harness({gate:gate(),comparisonGeneration:'g1'});await c.adapter.load();c.advance(base(2,'New'));
  await c.adapter.refresh();assert.equal(c.adapter.snapshot().dashboard.classes_teaching[0].name,'Original');
  a.adapter.close();await assert.rejects(c.adapter.edit(rename('No')),{code:'READ_ONLY'});
});
test('comparison-confirmed edits use a new frozen command and exact reviewed revision',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Mine'));h.advance(base(2,'Other'));h.conflict(true);
  assert.equal((await h.adapter.save()).status,'conflict');
  const first=(await h.store.hydrate()).outbox.request;
  await h.adapter.openComparison();await h.adapter.beginReview(2);
  await h.adapter.edit(rename('Merged manually'));await assert.rejects(h.adapter.save(),{code:'REVIEW_REQUIRED'});
  h.conflict(false);h.lost(true);await h.adapter.saveAnyway(2);
  const second=(await h.store.hydrate()).outbox.request;
  assert.notEqual(second.save_id,first.save_id);assert.equal(second.reviewed_revision,2);
  assert.equal((await h.adapter.refresh()).status,'saved');
});
test('sign-out fences a late response and releases ownership',async()=>{
  const h=harness();let resolve;
  h.transport.readManifest=()=>new Promise(r=>resolve=r);
  const loading=h.adapter.load();
  while(!resolve)await new Promise(r=>setTimeout(r,0));
  h.adapter.close();resolve(head(1));
  await assert.rejects(loading,{code:'STALE_SESSION'});
  assert.equal(h.adapter.snapshot().dashboard,null);
});
test('cached search, projection and reorder make no data calls',async()=>{
  const h=harness();await h.adapter.load();const before=h.counts();
  assert.equal(h.adapter.search('ASL').length,1);
  assert.equal(h.adapter.search('Lesson')[0].units.get('u').items.has('l'),true);
  await h.adapter.edit({type:'reorder',target_id:'u',ids:['a','l']});
  assert.deepEqual(h.adapter.snapshot().dashboard.classes_teaching[0].units[0].content_items.map(i=>i.id),['a','l']);
  assert.deepEqual(h.counts(),before);
});
test('new entities always draft; protected fields and unknown commands fail closed',()=>{
  const result=applyCommand(base(),{type:'create',kind:'unit',target_id:'c',entity:{id:'new',title:'New',publication_state:'published'}}).workspace;
  assert.equal(result.classes[0].units[1].publication_state,'draft');
  assert.throws(()=>applyCommand(base(),{type:'patch',target_id:'c',fields:{publication_state:'published'}}),{code:'INVALID_EDIT'});
  assert.throws(()=>applyCommand(base(),{type:'unmapped'}),{code:'UNSUPPORTED_COMMAND'});
});
test('archive catalog preserves tags, mixed order and replacement-title search',()=>{
  const workspace={...base(),archive_catalog:[{...base().classes[0],id:'archive',archived_at:1,tags:['History'],units:[{id:'arch-u',title:'Old',items:[{id:'old',type:'assignment',title:'Prompt',replacement_children:[{id:'replacement',type:'assignment',title:'New prompt'}]}]}]}]};
  const courses=renderWorkspace(workspace).classes_teaching;
  assert.equal(searchWorkspace(courses,'History')[0].course.id,'archive');
  assert.ok(searchWorkspace(courses,'New prompt')[0].units.get('arch-u').items.has('replacement'));
});
