import {validateAction,validatePreferenceCommand,requestHash,verifyCommitRequest} from '../../../shared/classes-data/contracts.js';
import {definitionRevision,validateWorkspace} from '../../../shared/classes-data/model.js';
import {encodeDocument,splitDescriptor} from '../../../shared/classes-data/codec.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceStore,namespaceKey} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {renderWorkspace,searchWorkspace,applyCommand} from '../../../web/classes-data/render-model.js';

const namespace={environment:'test',origin:'https://example.test',accountId:'teacher',fixture:'basic',schema:1};
const itemDefaults={starts_at:null,ends_at:null,description:null,asset_id:null};
const assignmentDefaults={...itemDefaults,group_id:'a',version:1,predecessor_id:null,due_at:null,grace_days:0,closes_at:null,close_origin:null,submission_student_ids:[]};
assignmentDefaults.definition_revision=await definitionRevision({...assignmentDefaults,type:'assignment'});
const base=(revision=1,title='Original')=>({schema_version:1,teacher_id:'teacher',revision,archive_catalog_revision:0,classes:[
  {id:'c',title,revision,publication_state:'draft',starts_at:null,ends_at:null,timezone:'UTC',deadline_time:'23:59',tags:['ASL'],favorite:false,units:[
    {id:'u',title:'Unit',publication_state:'draft',starts_at:null,ends_at:null,items:[{...itemDefaults,id:'l',type:'lesson',title:'Lesson',publication_state:'draft'},{...assignmentDefaults,id:'a',type:'assignment',title:'Assignment',publication_state:'draft'}]}]}]});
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
function harness({storage=disk(),gate=lockPool()(),comparisonGeneration=null,onChange=()=>{}}={}){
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
      receipt={save_id:request.save_id,request_hash:request.request_hash,committed_revision:current.revision,generation_id:'g'+current.revision,accepted_at:1796438266277};
      if(lost){lost=false;throw Error('response lost');}return receipt;
    }
  };
  const prepareSave=async(snapshot,options)=>({request:{save_id:'save'+ ++id,request_hash:'hash'+id,root_descriptor:{payload:JSON.stringify(snapshot)},...options},chunks:[{chunk_id:'chunk',gzip:new Uint8Array([1,2])}]});
  const adapter=createClassesAdapter({namespace,store,transport,prepareSave,gate,comparisonGeneration,onChange,online:()=>!offline});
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
  const events=[];const h=harness({onChange:s=>events.push(s)});await h.adapter.load();await h.adapter.edit(rename('Saved'));
  h.headFailure(true);
  const pending=await h.adapter.save();
  assert.equal(pending.status,'acknowledgment-pending');assert.equal(pending.serverConfirmed,true);
  assert.equal(pending.lastServerSave.accepted_at,1796438266277);assert.equal(pending.lastServerSave.committed_revision,2);
  assert.ok(events.some(s=>s.status==='sending'&&!s.serverConfirmed));
  assert.ok(events.some(s=>s.status==='acknowledgment-pending'&&s.serverConfirmed));
  assert.ok((await h.store.hydrate()).outbox.receipt);
  h.advance(base(3,'Newer device'));h.headFailure(false);
  const recovered=await h.adapter.refresh();
  assert.equal(recovered.dashboard.classes_teaching[0].name,'Newer device');
  assert.equal(recovered.serverConfirmed,false);assert.equal(recovered.lastServerSave.committed_revision,2);
  assert.equal((await h.store.hydrate()).meta.last_server_save.accepted_at,1796438266277);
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

test('teacher commands and created or copied snapshots conform to PR 1',async()=>{
  const h=harness();await h.adapter.load();
  for(const command of [
    {type:'create',kind:'class',entity:{id:'new-c',title:'New class'}},
    {type:'create',kind:'unit',target_id:'new-c',entity:{id:'new-u',title:'New unit'}},
    {type:'create',kind:'assignment',target_id:'new-u',entity:{id:'new-a',title:'New assignment'}},
    {type:'copy',target_id:'c',new_id:'copy'},
    {type:'patch',target_id:'a',fields:{due_at:1000}},
    {type:'roster',target_id:'a',fields:{student_ids:['student']}},
    {type:'lifecycle',target_id:'c',operation:'publish_all'},
    {type:'delete',target_id:'l'}
  ])await h.adapter.edit(command);
  const state=await h.store.hydrate();await validateWorkspace(state.working);
  for(const action of state.journal.flatMap(e=>e.actions))validateAction(action);
  assert.deepEqual(state.journal.flatMap(e=>e.actions).map(a=>a.kind),['schedule','roster','publish_all','delete']);
  assert.throws(()=>applyCommand(base(),{type:'roster',target_id:'c',fields:{student_ids:[]}}),{code:'INVALID_EDIT'});
});
test('shared chunk uploads skip staged descriptors and preserve a canonical request',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Encoded'));
  const state=await h.store.hydrate();
  const document=await encodeDocument(new TextEncoder().encode(JSON.stringify(state.working)),{teacher_id:'teacher',doc_id:'workspace',kind:'manifest'});
  const {root}=await splitDescriptor(document.descriptor,'candidate');
  const chunks=[];for await(const chunk of document.chunks)chunks.push(chunk);
  const request={protocol_version:1,save_id:'canonical',base_revision:1,reviewed_revision:null,root_descriptor:root,actions:[]};
  request.request_hash=await requestHash(request);await verifyCommitRequest(request);
  await h.store.freezeSave(async()=>({request,chunks}));
  h.transport.readSave=async()=>({state:'staging',staged_chunk_ids:chunks.map(c=>c.descriptor.chunk_id)});
  h.transport.commit=async value=>{await verifyCommitRequest(value);throw Error('retry later');};
  // Reload to recover the durable command through the adapter's normal seam.
  h.adapter.close();const reopened=harness({storage:h.storage});
  reopened.transport.readSave=h.transport.readSave;reopened.transport.commit=h.transport.commit;
  await reopened.adapter.load();assert.equal(reopened.counts().reads,0);
  await reopened.adapter.save();assert.equal(reopened.counts().stages,0);
  assert.deepEqual((await reopened.store.hydrate()).outbox.request,request);
});
test('student preferences use the separate shared revisioned command',async()=>{
  const h=harness();await h.adapter.load();let received;
  h.transport.writeStudentPreferences=async command=>{validatePreferenceCommand(command);received=command;return {preference_revision:3,values:command.values};};
  await h.adapter.studentPreferences({expected_preference_revision:2,values:{favorite:true}});
  assert.equal(received.expected_preference_revision,2);
  await assert.rejects(h.adapter.studentPreferences({expected_revision:2,values:{}}),{code:'INVALID_DOCUMENT'});
});
test('shared ContractError details retain immutable comparison metadata',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Mine'));
  h.transport.commit=async()=>{throw Object.assign(Error('changed'),{code:'WORKSPACE_CHANGED',details:{current_revision:1,comparison:{generation_id:'g1'}}});};
  assert.equal((await h.adapter.save()).conflict.current_revision,1);
  assert.equal((await h.adapter.openComparison()).generation_id,'g1');
});

test('server confirmation is published before snapshot refresh and survives reload',async()=>{
  const events=[];const h=harness({onChange:s=>events.push(s)});await h.adapter.load();await h.adapter.edit(rename('Confirmed'));
  const read=h.transport.readManifest;h.transport.readManifest=async()=>{
    assert.equal(events.at(-1).serverConfirmed,true);assert.equal(events.at(-1).status,'acknowledgment-pending');return read();
  };
  const saved=await h.adapter.save();assert.equal(saved.status,'saved');assert.equal(saved.lastServerSave.committed_revision,2);
  h.adapter.close();const reopened=harness({storage:h.storage});reopened.advance(base(2,'Confirmed'));await reopened.adapter.load();
  assert.equal(reopened.adapter.snapshot().lastServerSave.accepted_at,1796438266277);
  await reopened.adapter.edit(rename('New draft'));assert.equal(reopened.adapter.snapshot().dirty,true);assert.equal(reopened.adapter.snapshot().serverConfirmed,false);
});

test('publish immediately initializes missing start timestamps and never resets existing starts',()=>{
  const now=Date.UTC(2026,11,4,23,11,42,123);
  for(const id of ['c','u','l','a']){
    const select=w=>id==='c'?w.classes[0]:id==='u'?w.classes[0].units[0]:w.classes[0].units[0].items[id==='l'?0:1];
    const original=base();
    const published=applyCommand(original,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace;
    assert.equal(select(published).starts_at,now);
    const draft=applyCommand(published,{type:'lifecycle',target_id:id,operation:'draft'}).workspace;
    const republished=applyCommand(draft,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now+60000}).workspace;
    assert.equal(select(republished).starts_at,now);
    select(original).starts_at=now+86400000;
    assert.equal(select(applyCommand(original,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace).starts_at,now+86400000);
  }
  const w=applyCommand(base(),{type:'lifecycle',target_id:'c',operation:'publish_all'},{now:()=>now}).workspace;
  const c=w.classes[0],u=c.units[0];
  assert.ok([c,u,...u.items].every(n=>n.starts_at===now));
});

test('dirty reload and ordinary refresh perform no workspace network reads',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Local draft'));
  h.advance(base(2,'Other device'));const before=h.counts();
  assert.equal((await h.adapter.refresh()).status,'dirty');assert.deepEqual(h.counts(),before);
  h.adapter.close();const reopened=harness({storage:h.storage});reopened.advance(base(2,'Other device'));
  await reopened.adapter.load();assert.equal(reopened.counts().reads,0);
  assert.equal(reopened.adapter.snapshot().dashboard.classes_teaching[0].name,'Local draft');
  assert.equal(reopened.adapter.snapshot().dirty,true);
});
test('discard downloads latest snapshot and atomically replaces local draft',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Local draft'));
  h.advance(base(2,'Other device'));const before=h.counts();
  const result=await h.adapter.discardAndReload();
  assert.equal(result.status,'clean');assert.equal(result.dirty,false);
  assert.equal(result.dashboard.classes_teaching[0].name,'Other device');
  const stored=await h.store.hydrate();
  assert.equal(stored.working.revision,2);assert.deepEqual(stored.working,stored.server_base.snapshot);
  assert.deepEqual(stored.journal,[]);assert.equal(stored.outbox,null);
  assert.equal(h.counts().reads,before.reads+2);assert.equal(h.counts().commits,before.commits);
});
test('failed or offline discard preserves local changes and journal',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Keep me'));
  const before=await h.store.hydrate();h.offline(true);
  await assert.rejects(h.adapter.discardAndReload(),{code:'OFFLINE'});
  h.offline(false);h.transport.readWorkspace=async()=>{throw Error('download failed');};
  await assert.rejects(h.adapter.discardAndReload(),/download failed/);
  assert.deepEqual(await h.store.hydrate(),before);
});
test('discard protects unresolved saves but allows a definitive conflict',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Mine'));
  h.offline(true);await h.adapter.save();h.offline(false);
  assert.equal(h.adapter.snapshot().canDiscard,false);
  await assert.rejects(h.adapter.discardAndReload(),{code:'SAVE_PENDING'});
  h.advance(base(2,'Other'));h.conflict(true);await h.adapter.refresh();
  assert.equal(h.adapter.snapshot().canDiscard,true);
  await h.adapter.discardAndReload();
  assert.equal((await h.store.hydrate()).outbox,null);
  assert.equal(h.adapter.snapshot().dashboard.classes_teaching[0].name,'Other');
});
test('clean ordinary refresh still loads a newer revision',async()=>{
  const h=harness();await h.adapter.load();h.advance(base(2,'Newer'));
  assert.equal((await h.adapter.refresh()).dashboard.classes_teaching[0].name,'Newer');
});

test('startup hydrates before status and never contacts server for dirty or pending data',async()=>{
  const h=harness();await h.adapter.load();await h.adapter.edit(rename('Draft'));
  h.offline(true);await h.adapter.save();h.adapter.close();
  const reopened=harness({storage:h.storage});let checks=0;
  const state=await reopened.adapter.load({beforeFresh:async()=>{checks++;return true;}});
  assert.equal(state.pending,true);assert.equal(state.dashboard.classes_teaching[0].name,'Draft');
  assert.equal(checks,0);assert.deepEqual(reopened.counts(),{commits:0,reads:0,stages:0});
  await reopened.adapter.save();assert.equal(reopened.counts().commits,1);
});
test('clean cached workspace is rendered before status; offline reload makes no requests',async()=>{
  const h=harness();await h.adapter.load();h.adapter.close();
  const events=[];const reopened=harness({storage:h.storage,onChange:s=>events.push(s)});
  await reopened.adapter.load({beforeFresh:async()=>{
    assert.equal(events.at(-1).dashboard.classes_teaching[0].name,'Original');return true;
  }});
  reopened.adapter.close();
  const offline=harness({storage:h.storage});offline.offline(true);
  const state=await offline.adapter.load({beforeFresh:async()=>assert.fail('status called offline')});
  assert.equal(state.status,'offline');assert.equal(state.dashboard.classes_teaching[0].name,'Original');
  assert.deepEqual(offline.counts(),{commits:0,reads:0,stages:0});
});
