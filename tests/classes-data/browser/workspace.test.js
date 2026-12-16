import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassStore,createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter,lifecycleActionTime} from '../../../web/classes-data/classes-adapter.js';
import {encodeClass,decodeClass} from '../../../web/classes-data/workspace-compression-worker.js';
import {isInactiveClass} from '../../../shared/classes-data/class-projection.js';

const ns={environment:'staging',origin:'https://staging.example',accountId:'teacher-1',fixture:'basic',schema:3};

function course(id,title,extra={}){
  return {
    id,title,publication_state:'draft',starts_at:null,ends_at:null,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[],
    ...extra
  };
}

function memoryGate(active=true){
  return {acquire:async()=>active,release(){},snapshot:()=>({active})};
}

async function prepareSave(rec){
  const save_id=crypto.randomUUID();
  if(rec.marked_for_deletion){
    return {class_id:rec.class_id,base_revision:rec.revision,save_id,action:'delete'};
  }
  const {teacher_bytes,student_bytes,active}=await encodeClass(rec.working);
  return {class_id:rec.class_id,base_revision:rec.revision,save_id,action:'save',active,teacher_bytes,student_bytes};
}

function fakeServer(initialClasses=[],{now=()=>Date.now()}={}){
  const rows=new Map();
  for(const c of initialClasses){
    const rev=c.revision||1;
    const active=isInactiveClass(c,now())?0:1;
    rows.set(c.id,{class_id:c.id,revision:rev,student_revision:c.publication_state==='published'?1:0,active,last_save_id:null,course:structuredClone({...c,revision:rev})});
  }
  const calls=[];
  let nextError=null;
  const transport={
    async readRevisions(){
      calls.push({op:'revisions'});
      return [...rows.values()].map(r=>({class_id:r.class_id,active:r.active,revision:r.revision,student_revision:r.student_revision,updated_at:now()}));
    },
    async readClass(classId){
      calls.push({op:'get',classId});
      if(nextError&&nextError.op==='get'){const e=nextError.error;nextError=null;throw e;}
      const r=rows.get(classId);
      return r?{class_id:r.class_id,active:r.active,revision:r.revision,student_revision:r.student_revision,course:structuredClone(r.course)}:null;
    },
    async commitClass(req){
      calls.push({op:req.action,classId:req.class_id,base_revision:req.base_revision,save_id:req.save_id});
      if(nextError&&(!nextError.classId||nextError.classId===req.class_id)){
        const e=nextError.error;nextError=null;throw e;
      }
      const existing=rows.get(req.class_id);
      if(req.action==='delete'){
        if(!existing)return {class_id:req.class_id,deleted:true,revision:req.base_revision+1,save_id:req.save_id};
        if(existing.revision!==req.base_revision)throw Object.assign(new Error('Class changed'),{code:'WORKSPACE_CHANGED',status:409});
        rows.delete(req.class_id);
        return {class_id:req.class_id,deleted:true,revision:req.base_revision+1,save_id:req.save_id};
      }
      const decoded=await decodeClass(req.teacher_bytes);
      if(existing){
        if(existing.revision===req.base_revision+1&&existing.last_save_id===req.save_id){
          return {class_id:req.class_id,revision:existing.revision,student_revision:existing.student_revision,active:existing.active,save_id:req.save_id};
        }
        if(existing.revision!==req.base_revision)throw Object.assign(new Error('Class changed'),{code:'WORKSPACE_CHANGED',status:409});
      }else if(req.base_revision!==0){
        throw Object.assign(new Error('Class changed'),{code:'WORKSPACE_CHANGED',status:409});
      }
      const revision=req.base_revision+1;
      const active=req.active;
      const student_revision=req.student_bytes?((existing?.student_revision||0)+1):(existing?.student_revision||0);
      rows.set(req.class_id,{class_id:req.class_id,revision,student_revision,active,last_save_id:req.save_id,course:{...decoded,revision}});
      return {class_id:req.class_id,revision,student_revision,active,save_id:req.save_id};
    }
  };
  return {rows,calls,transport,failNext:(error,opts={})=>{nextError={error,...opts};}};
}

test('startup hydrates local per-class cache before server checks, skips unchanged downloads, and skips all network when offline',async()=>{
  const storage=createMemoryClassStorage();
  const srv=fakeServer([course('c1','Class 1'),course('c2','Class 2')]);
  const a1=createClassesAdapter({namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,gate:memoryGate(true)});
  await a1.load();
  assert.equal(srv.calls.filter(c=>c.op==='get').length,2);
  a1.close();

  // Second startup: clean reload checks revisions only, zero class downloads
  srv.calls.length=0;
  const a2=createClassesAdapter({namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,gate:memoryGate(true)});
  await a2.load();
  assert.deepEqual(srv.calls,[{op:'revisions'}]);
  assert.equal(a2.snapshot().dashboard.classes_teaching.length,2);
  a2.close();

  // Offline startup: zero network calls, renders cached classes
  srv.calls.length=0;
  const a3=createClassesAdapter({namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,gate:memoryGate(true),online:()=>false});
  await a3.load();
  assert.deepEqual(srv.calls,[]);
  assert.equal(a3.snapshot().dashboard.classes_teaching.length,2);
  a3.close();
});

test('per-class autosave on completed actions saves only the modified class; offline edits queue and sync later',async()=>{
  const storage=createMemoryClassStorage();
  const srv=fakeServer([course('c1','Class 1'),course('c2','Class 2')]);
  let isOnline=true;
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),online:()=>isOnline
  });
  await adapter.load();
  srv.calls.length=0;

  // Online rename of c1 autosaves ONLY c1 (revision 1 -> 2), leaving c2 untouched
  await adapter.edit({type:'rename',target_id:'c1',title:'Class 1 Renamed'});
  assert.equal(srv.calls.length,1);
  assert.equal(srv.calls[0].op,'save');
  assert.equal(srv.calls[0].classId,'c1');
  assert.equal(srv.rows.get('c1').revision,2);
  assert.equal(srv.rows.get('c2').revision,1);
  assert.equal(adapter.snapshot().dirty,false);

  // Offline favorite toggle + edit queues locally with zero network calls
  isOnline=false;
  srv.calls.length=0;
  await adapter.edit({type:'favorite',target_id:'c2',favorite:true});
  assert.equal(srv.calls.length,0);
  assert.equal(adapter.snapshot().dirtyCount,1);
  assert.equal(adapter.snapshot().classStates.c2.dirty,true);
  assert.equal(adapter.snapshot().classStates.c1.dirty,false);

  // Back online -> save() commits only c2
  isOnline=true;
  await adapter.save();
  assert.equal(srv.calls.length,1);
  assert.equal(srv.calls[0].classId,'c2');
  assert.equal(srv.rows.get('c2').course.favorite,true);
  assert.equal(adapter.snapshot().dirty,false);
  adapter.close();
});

test('selective refresh updates clean classes while preserving dirty class drafts; conflict is isolated per class',async()=>{
  const storage=createMemoryClassStorage();
  const srv=fakeServer([course('c1','Class 1'),course('c2','Class 2')]);
  let isOnline=true;
  const errors=[];
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),online:()=>isOnline,onError:e=>errors.push(e)
  });
  await adapter.load();

  // Make c1 dirty offline
  isOnline=false;
  await adapter.edit({type:'rename',target_id:'c1',title:'Local c1 edit'});

  // Meanwhile another browser updates both c1 and c2 on the server
  srv.rows.get('c1').revision=2;
  srv.rows.get('c1').course.title='Remote c1 edit';
  srv.rows.get('c2').revision=2;
  srv.rows.get('c2').course.title='Remote c2 edit';

  // Come back online and refresh: clean c2 updates automatically, dirty c1 stays preserved!
  isOnline=true;
  srv.calls.length=0;
  await adapter.refresh();
  assert.equal(srv.calls.filter(c=>c.op==='get').map(c=>c.classId).join(','),'c2');
  const byId=Object.fromEntries(adapter.snapshot().dashboard.classes_teaching.map(c=>[c.id,c]));
  assert.equal(byId.c1.title,'Local c1 edit');
  assert.equal(byId.c2.title,'Remote c2 edit');

  // Saving hits 409 on c1 -> conflict isolated to c1; c2 remains editable and autosaveable!
  await adapter.save();
  assert.equal(adapter.snapshot().classStates.c1.status,'conflict');
  assert.equal(adapter.snapshot().classStates.c2.status,'clean');

  // Edit c2 while c1 is in conflict -> succeeds!
  await adapter.edit({type:'rename',target_id:'c2',title:'Edited c2 while c1 conflicted'});
  assert.equal(srv.rows.get('c2').course.title,'Edited c2 while c1 conflicted');
  assert.equal(adapter.snapshot().classStates.c1.status,'conflict');

  // Failed discard of c1 leaves local draft intact
  srv.failNext(new Error('Network down'),{op:'get'});
  await assert.rejects(()=>adapter.discardAndReload('c1'));
  assert.equal(adapter.snapshot().dashboard.classes_teaching.find(c=>c.id==='c1').title,'Local c1 edit');

  // Successful per-class discard of c1 loads remote c1 without touching c2
  await adapter.discardAndReload('c1');
  assert.equal(adapter.snapshot().classStates.c1.status,'clean');
  assert.equal(adapter.snapshot().dashboard.classes_teaching.find(c=>c.id==='c1').title,'Remote c1 edit');
  assert.equal(adapter.snapshot().dashboard.classes_teaching.find(c=>c.id==='c2').title,'Edited c2 while c1 conflicted');
  adapter.close();
});

test('deleting an unsaved new class discards locally; deleting a saved class marks for deletion and cleans up on server',async()=>{
  const storage=createMemoryClassStorage();
  const srv=fakeServer([course('c1','Saved Class')]);
  let isOnline=false;
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),online:()=>isOnline
  });
  isOnline=true;
  await adapter.load();

  // Create new class offline -> unsaved (rev 0), then delete -> discarded locally with zero server calls
  isOnline=false;
  srv.calls.length=0;
  await adapter.edit({type:'create',kind:'class',entity:{id:'new-1',title:'Temp Class'}});
  assert.equal(adapter.snapshot().dashboard.classes_teaching.length,2);
  await adapter.edit({type:'delete',target_id:'new-1'});
  assert.equal(adapter.snapshot().dashboard.classes_teaching.length,1);
  assert.equal(srv.calls.length,0);

  // Delete saved class offline -> marked for deletion locally, hidden from dashboard, saved on reconnect
  await adapter.edit({type:'delete',target_id:'c1'});
  assert.equal(adapter.snapshot().dashboard.classes_teaching.length,0);
  assert.equal(adapter.snapshot().classStates.c1.marked_for_deletion,true);
  assert.equal(srv.rows.has('c1'),true);

  isOnline=true;
  await adapter.save();
  assert.equal(srv.rows.has('c1'),false);
  assert.equal(adapter.snapshot().dirty,false);
  adapter.close();
});

test('read-only second tab shows only saved classes and Teacher Studio view hides drafts',async()=>{
  const storage=createMemoryClassStorage();
  const pubClass=course('c-pub','Published Class',{
    publication_state:'published',starts_at:100,
    units:[
      {id:'u-pub',title:'Pub Unit',publication_state:'published',starts_at:100,ends_at:null,items:[]},
      {id:'u-draft',title:'Draft Unit',publication_state:'draft',starts_at:null,ends_at:null,items:[]}
    ]
  });
  const draftClass=course('c-draft','Draft Class');
  const srv=fakeServer([pubClass,draftClass]);
  let isOnline=true;
  const writer=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),online:()=>isOnline
  });
  await writer.load();

  // Make an unsaved offline edit in writer
  isOnline=false;
  await writer.edit({type:'rename',target_id:'c-pub',title:'Unsaved Title'});

  // Teacher Studio projection uses saved published classes and hides draft classes/units
  const studio=writer.snapshot().studioClasses;
  assert.deepEqual(studio.map(c=>c.id),['c-pub']);
  assert.equal(studio[0].title,'Published Class');
  assert.deepEqual(studio[0].units.map(u=>u.id),['u-pub']);

  // Second tab (read-only) sees saved title, not unsaved local edit, and rejects edits
  const reader=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(false),online:()=>false
  });
  await reader.load();
  assert.equal(reader.snapshot().readOnly,true);
  assert.equal(reader.snapshot().dashboard.classes_teaching.find(c=>c.id==='c-pub').title,'Published Class');
  await assert.rejects(()=>reader.edit({type:'rename',target_id:'c-pub',title:'Blocked'}),{code:'READ_ONLY'});
  isOnline=true;
  await writer.save();
  await reader.refresh();
  assert.equal(reader.snapshot().dashboard.classes_teaching.find(c=>c.id==='c-pub').title,'Unsaved Title');
  assert.equal(reader.snapshot().readOnly,true);

  writer.close();
  reader.close();
});

test('per-class gzip encodeClass/decodeClass roundtrips losslessly and ambiguous save retries exact save_id',async()=>{
  const c=course('c1','Roundtrip Class');
  const encoded=await encodeClass(c);
  assert.equal(encoded.active,1);
  assert.equal(encoded.student_bytes,null);
  const decoded=await decodeClass(encoded.teacher_bytes);
  assert.deepEqual(decoded,c);

  const pub=course('c2','Published Class',{publication_state:'published',starts_at:1000,ends_at:2000,favorite:true,tags:['secret']});
  const encodedPub=await encodeClass(pub,3000);
  assert.equal(encodedPub.active,0);
  assert.ok(encodedPub.student_bytes instanceof Uint8Array&&encodedPub.student_bytes.byteLength>0);
  const studentJson=await new Response(new Blob([encodedPub.student_bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  assert.equal(studentJson.id,'c2');
  assert.equal('favorite' in studentJson,false);
  assert.equal('tags' in studentJson,false);

  const storage=createMemoryClassStorage();
  const srv=fakeServer([c]);
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),autosave:false,onError:()=>{}
  });
  await adapter.load();
  await adapter.edit({type:'rename',target_id:'c1',title:'Retry Title'});

  // Fail first commit with network error, then retry with same save_id
  srv.failNext(new Error('Timeout'));
  await adapter.save();
  assert.equal(adapter.snapshot().classStates.c1.status,'pending');
  const firstSaveId=srv.calls.at(-1).save_id;

  await adapter.save();
  assert.equal(srv.calls.at(-1).save_id,firstSaveId);
  assert.equal(adapter.snapshot().classStates.c1.status,'clean');
  assert.equal(srv.rows.get('c1').course.title,'Retry Title');
  adapter.close();
});

test('adapter tracks accepted student counts across revisions, roster load, and student removal',async()=>{
  const storage=createMemoryClassStorage();
  const srv=fakeServer([course('c1','ASL 101')]);
  let members=[{id:'m1',email:'alice@example.edu',user_id:'u1',created_at:10},{id:'m2',email:'bob@example.edu',user_id:'u2',created_at:20}];
  const transport={
    ...srv.transport,
    async readRevisions(){
      return (await srv.transport.readRevisions()).map(item=>({...item,member_count:members.length}));
    },
    async readInvitation(classId){
      return {path:'/invite?code='+'a'.repeat(32),url:'https://school.example/invite?code='+'a'.repeat(32),class_id:classId};
    },
    async readMembers(){return {class_id:'c1',members:[...members]};},
    async removeMembers(_classId,ids){
      const drop=new Set(ids);
      const before=members.length;
      members=members.filter(m=>!drop.has(m.id));
      return {class_id:'c1',removed:before-members.length,members:[...members]};
    }
  };
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport,prepareSave,
    gate:memoryGate(true),autosave:true,onError:()=>{}
  });
  await adapter.load();
  assert.equal(adapter.snapshot().classStates.c1.memberCount,2);

  const invitation=await adapter.readInvitation('c1');
  assert.equal(invitation.path,'/invite?code='+'a'.repeat(32));

  const loaded=await adapter.loadMembers('c1');
  assert.deepEqual(loaded.map(m=>m.email),['alice@example.edu','bob@example.edu']);
  assert.equal(adapter.snapshot().classStates.c1.memberCount,2);

  const removal=await adapter.removeMembers('c1',['m1']);
  assert.equal(removal.removed,1);
  assert.equal(adapter.snapshot().classStates.c1.memberCount,1);

  members=[...members,{id:'m3',email:'cara@example.edu',user_id:'u3',created_at:30}];
  await adapter.refresh();
  assert.equal(adapter.snapshot().classStates.c1.memberCount,2);
  adapter.close();
});

test('inactive classes remain read-only for edits and child deletions but can be deleted online and offline',async()=>{
  const nowValue=1_000_000;
  const inactiveOnline=course('c-past-1','Past Class Online',{
    publication_state:'published',
    starts_at:100_000,
    ends_at:500_000,
    units:[{id:'u-past-1',title:'Past Unit',publication_state:'published',starts_at:100_000,ends_at:500_000,items:[]}]
  });
  const inactiveOffline=course('c-past-2','Past Class Offline',{
    publication_state:'published',
    starts_at:100_000,
    ends_at:500_000,
    units:[]
  });
  const storage=createMemoryClassStorage();
  const srv=fakeServer([inactiveOnline,inactiveOffline],()=>nowValue);
  let isOnline=true;
  const adapter=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(true),online:()=>isOnline,now:()=>nowValue,onError:()=>{}
  });
  await adapter.load();

  const rendered=adapter.snapshot().dashboard.classes_teaching;
  assert.equal(rendered.find(c=>c.id==='c-past-1').read_only,true);
  assert.equal(rendered.find(c=>c.id==='c-past-1').inactive,true);

  // Edits and descendant deletions on inactive classes stay blocked
  await assert.rejects(()=>adapter.edit({type:'rename',target_id:'c-past-1',title:'Blocked'}),{code:'READ_ONLY'});
  await assert.rejects(()=>adapter.edit({type:'delete',target_id:'u-past-1'}),{code:'READ_ONLY'});

  // Read-only second tab cannot delete an inactive class
  const reader=createClassesAdapter({
    namespace:ns,store:createClassStore(ns,{storage}),transport:srv.transport,prepareSave,
    gate:memoryGate(false),online:()=>true,now:()=>nowValue,onError:()=>{}
  });
  await reader.load();
  await assert.rejects(()=>reader.edit({type:'delete',target_id:'c-past-1'}),{code:'READ_ONLY'});
  reader.close();

  // Deleting an inactive class online removes it locally and on the server
  await adapter.edit({type:'delete',target_id:'c-past-1'});
  assert.equal(srv.rows.has('c-past-1'),false);
  assert.equal(adapter.snapshot().dashboard.classes_teaching.some(c=>c.id==='c-past-1'),false);

  // Deleting an inactive class offline marks it for deletion and cleans up on reconnect
  isOnline=false;
  await adapter.edit({type:'delete',target_id:'c-past-2'});
  assert.equal(adapter.snapshot().dashboard.classes_teaching.some(c=>c.id==='c-past-2'),false);
  assert.equal(adapter.snapshot().classStates['c-past-2'].marked_for_deletion,true);
  assert.equal(srv.rows.has('c-past-2'),true);

  isOnline=true;
  await adapter.save();
  assert.equal(srv.rows.has('c-past-2'),false);
  assert.equal(adapter.snapshot().dirty,false);
  adapter.close();
});


test('lifecycle action clock uses the server online and an estimate offline',async()=>{
  let online=true,calls=0;
  const deps={online:()=>online,now:()=>123,readServerTime:async()=>{calls++;return 456;}};
  for(const operation of ['publish','publish_all','close'])assert.equal(await lifecycleActionTime({type:'lifecycle',operation},deps),456);
  assert.equal(await lifecycleActionTime({type:'replace'},deps),456);
  assert.equal(await lifecycleActionTime({type:'patch'},deps),123);
  assert.equal(calls,4);
  online=false;
  assert.equal(await lifecycleActionTime({type:'lifecycle',operation:'publish'},deps),123);
  assert.equal(calls,4);
  online=true;
  await assert.rejects(()=>lifecycleActionTime({type:'lifecycle',operation:'close'},{...deps,readServerTime:async()=>{throw Error('unavailable');}}),/unavailable/);
});
