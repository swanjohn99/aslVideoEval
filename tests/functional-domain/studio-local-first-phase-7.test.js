import test from 'node:test';
import assert from 'node:assert/strict';
import {loadStudioStart, pendingDestination, createRecovery} from '../../web/studio-startup.js';
import {createStudioConnectivity} from '../../web/studio-connectivity.js';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {createPlaybackManager} from '../../web/playback-manager.js';

for(const teacher of [true,false])for(const empty of [false,true]){
  test((teacher?'Teacher':'Student')+' can render '+(empty?'synchronized empty':'populated')+' cache with held network',async()=>{
    const storage=new CloudflareStorage(), gate=Promise.withResolvers();
    storage.view=teacher?'teaching':'participating';
    const store={hydrate:async options=>{
      if(teacher)assert.equal(options.acceptedOnly,true);
      return {courses:empty?[]:[{id:'c',title:'Class',publication_state:'published',units:[]}],assets:[],lastSyncedAt:1};
    },sync:()=>gate.promise,readOperationalMetadata:async()=>({revision:7,state:{session:{}}})};
    storage.teacherClassStore=storage.studentClassStore=store;
    storage.request=()=>gate.promise;
    if(teacher)storage.prefetchTeacherWorkspaceMetadata();
    const start=await loadStudioStart(storage,false);
    assert.equal(start.cached,true);
    assert.equal(start.data[teacher?'classes_teaching':'classes_participating'].length,empty?0:1);
    const workspace=await storage.loadWorkspace({localOnly:true});
    assert.equal(workspace.revision,teacher?7:0);
    storage.channel?.close();
  });
}
test('first launch offline is distinct from synchronized empty',async()=>{
  const start=await loadStudioStart({view:'teaching',loadTeacherClassBlobs:async({sync})=>{
    assert.equal(sync,false);return {classes_teaching:[]};
  }},true);
  assert.equal(start.cached,false);
});
test('independent recovery coalesces events and preserves trailing work',async()=>{
  const gate=Promise.withResolvers(), began=Promise.withResolvers(), runs=[];
  const resume=createRecovery(async()=>{runs.push(1);began.resolve();await gate.promise;});
  const done=resume();resume();await began.promise;
  resume();resume();
  await createRecovery(async()=>{runs.push(2);})();
  assert.deepEqual(runs,[1,2]);
  gate.resolve();await done;
  assert.deepEqual(runs,[1,2,1]);
});

import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {teacherClassNamespace,createMemoryClassStorage,createClassStore} from '../../web/classes-data/workspace-store.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createTeacherFeedbackStore} from '../../web/teacher-feedback-controller.js';
import {createStudentResponseStore} from '../../web/classes-data/student-response-store.js';
import {runGuardedLifecycleApp} from '../../web/lifecycle-app-gate.js';
import {boundedFetch} from '../../web/studio-connectivity.js';
import {buildClassesOffline} from '../../scripts/classes-offline-build.mjs';
import {realpath,mkdtemp,cp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {studioAssets} from '../../web/studio-shell-assets.js';
import {installStudioWorker} from '../../web/studio-shell.js';
import {runInNewContext} from 'node:vm';

const ownerGate=active=>({acquire:async()=>active,snapshot:()=>({active}),release(){}});
const accountId='user';
for(const owner of [true,false])test('Classes hydrates with revisions held, owner='+owner,async t=>{
  const namespace=teacherClassNamespace({accountId});
  const store=createClassStore(namespace,{storage:createMemoryClassStorage()});
  await store.installCleanClass('c',{id:'c',title:'Saved',units:[]},{revision:1});
  await store.setSyncMeta({last_synced_at:5});
  const barrier=Promise.withResolvers(),started=Promise.withResolvers();
  const adapter=createClassesAdapter({namespace,store,gate:ownerGate(owner),backgroundAutosave:true,
    transport:{readRevisions(){started.resolve();return barrier.promise;}}});
  t.after(()=>{adapter.close();barrier.resolve([]);});
  const result=await adapter.load();
  await started.promise;
  assert.equal(result.initialized,true);
  assert.equal(result.dashboard.classes_teaching[0].title,'Saved');
  if(owner)await adapter.setOrganizerPreferences('teaching',{sort:'title'});
  else await assert.rejects(adapter.edit({type:'favorite',target_id:'c'}),{code:'READ_ONLY'});
});

const encode=entry=>new TextEncoder().encode(JSON.stringify(entry));
const decode=bytes=>JSON.parse(new TextDecoder().decode(bytes));
for(const type of ['class','unit','lesson','assignment','response']){
  test(type+' Library hydrates with manifest held and recognizes empty revision zero',async t=>{
    const storage=createMemoryClassStorage(),gate=Promise.withResolvers(),started=Promise.withResolvers();
    const workspace=createLibraryWorkspace({accountId,type,storage,encode,decode,transport:{
      manifest(){started.resolve();return gate.promise;}
    }});
    t.after(()=>workspace.close());
    assert.equal((await workspace.catalog()).initialized,false);
    await storage.updateMeta(meta=>({...meta,library_revision:0}));
    assert.equal((await workspace.catalog()).initialized,true);
    await storage.updateClass('x',()=>({id:'x',type,revision:1,bytes:encode({id:'x',library_type:type,title:'Cached'})}));
    const sync=workspace.refreshCatalog();
    await started.promise;
    assert.equal((await workspace.catalog()).entries[0].title,'Cached');
    gate.resolve({library_revision:1,entries:[]});
    assert.equal((await sync).entries.length,0);
  });
}

test('missing assignment and lesson links resolve only in the requested class after refresh',()=>{
  for(const field of ['assignment','unit_lesson']){
    const params=new URLSearchParams({class:'c',unit:'u',[field]:'x'});
    const classes=[{id:'c',units:[{id:'u',assignments:[{id:'x'}]}]}];
    const lessons=[{id:'x',unit_id:'u',class_id:'c'}];
    assert.equal(pendingDestination(params,[],lessons),null);
    assert.equal(pendingDestination(params,classes,lessons).itemId,'x');
    params.set('class','other');
    assert.equal(pendingDestination(params,classes,lessons),null);
  }
});

test('online hint, focus and visibility share a probe, retries stop after teardown',async()=>{
  const win=new EventTarget(),nav={onLine:false};
  win.document=new EventTarget();
  let calls=0,online=0;
  const held=Promise.withResolvers();
  const status=createStudioConnectivity({window:win,navigator:nav,fetcher:()=>{
    calls++;return calls===1?held.promise:Promise.resolve({ok:true});
  }});
  const a=status.mount(),b=status.mount();
  win.addEventListener('still-studio-online',()=>online++);
  nav.onLine=true;
  for(const name of ['online','focus','pageshow'])win.dispatchEvent(new Event(name));
  win.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls,1);
  held.reject(new TypeError('server unreachable'));
  assert.equal(await status.probe(),false);
  assert.equal(status.isOffline(),true);
  assert.equal(await status.probe(),true);
  assert.equal(online,1);
  for(const code of [401,403,409,422])status.reportFailure({status:code});
  assert.equal(status.isOffline(),false);
  a();a();b();
  status.reportFailure({name:'TimeoutError'});
  win.dispatchEvent(new Event('online'));
  assert.equal(calls,2);
});

test('cancelled request releases its caller even if transport never settles',async()=>{
  const controller=new AbortController();
  const result=boundedFetch(()=>new Promise(()=>{}),'/test',{signal:controller.signal});
  controller.abort();
  await assert.rejects(result,{name:'AbortError'});
});

test('Studio recovery starts every domain while another is stalled, then stops on logout',async()=>{
  const storage=new CloudflareStorage(),calls=[],held=Promise.withResolvers();
  let notify;
  const domain=name=>({recover:()=>{calls.push(name);if(name==='student')return held.promise;},close(){}});
  storage.user={id:accountId};
  storage.studentResponseStore=domain('student');
  storage.getTeacherFeedbackStore=()=>domain('feedback');
  storage.getCommentController=teacher=>domain(teacher?'teacher':'participant');
  const connectivity={subscribe(fn){notify=fn;fn(true);return ()=>{notify=null;};}};
  storage.startStudioRecovery(connectivity);
  storage.startStudioRecovery(connectivity);
  await Promise.resolve();
  assert.deepEqual(calls,['student','participant','teacher','feedback']);
  notify(false);
  await Promise.resolve();
  storage.setUser(null);
  assert.equal(notify,null);
  held.resolve();
  await Promise.resolve();
  assert.equal(calls.filter(x=>x==='student').length,1);
  storage.channel?.close();
});

test('changing account fences a delayed teacher projection',async()=>{
  const storage=new CloudflareStorage(),gate=Promise.withResolvers();
  storage.teacherClassStore={hydrate:()=>gate.promise};
  const first=storage.loadTeacherClassBlobs({sync:false});
  storage.teacherClassStore=null;
  gate.resolve({lastSyncedAt:40,courses:[],assets:[]});
  await assert.rejects(first,{name:'AbortError'});
  assert.equal(storage.lastTeacherProjection,null);
  storage.channel?.close();
});

test('late student read cannot roll an accepted response back',async()=>{
  const held=Promise.withResolvers(),started=Promise.withResolvers(),storage=createMemoryClassStorage();
  const store=createStudentResponseStore({accountId,storage,channelFactory:null,transport:{
    readResponse(){started.resolve();return held.promise;}
  }});
  const read=store.getResponse('a',{refresh:true});await started.promise;
  await storage.updateClass('a',()=>({server:{student_revision:3},pending_patches:[{client_request_id:'new'}]}));
  held.resolve({student_revision:1});
  const result=await read;
  assert.equal(result.server.student_revision,3);
  assert.equal(result.pending_patches[0].client_request_id,'new');
  store.close();
});

test('teacher submissions and feedback reopen locally and disappear after removal',async()=>{
  const storage=createMemoryClassStorage();
  const open=()=>createTeacherFeedbackStore({storage,accountId,channelFactory:null});
  const first=open();
  const args={classId:'c',assignmentId:'a',studentId:'s',teacherRevision:2};
  await first.syncServerState({...args,submission:{student_revision:2,submitted_data:{comments:[{id:'mine'}]}}});
  await first.syncServerState({...args,submission:{student_revision:1,submitted_data:{comments:[]}}});
  first.close();
  const second=open();
  assert.equal((await second.cachedResponses('c','a')).get('s').submittedComments[0].id,'mine');
  assert.equal((await second.cachedResponses('other','a')).size,0);
  await second.pruneResponses('c','a',new Set());
  assert.equal((await second.cachedResponses('c','a')).size,0);
  second.close();
});

test('Library reload retries the same operation after a lost acknowledgement and retains conflicts',async()=>{
  const storage=createMemoryClassStorage(),attempts=[];
  const open=online=>createLibraryWorkspace({accountId,type:'lesson',storage,encode,decode,online:()=>online,
    transport:{commit:async box=>{
      attempts.push(box.save_id);
      if(attempts.length===1)throw new TypeError('ack lost');
      throw Object.assign(Error('Newer edit'),{status:409});
    }}});
  const first=open(false);
  await first.save({id:'x',title:'My changes',revision:0,library_type:'lesson'});
  first.close();
  const next=open(true);
  await next.recover();await next.recover();await next.recover();
  assert.equal(attempts.length,2);
  assert.equal(attempts[0],attempts[1]);
  const catalog=await next.catalog();
  assert.equal(catalog.pending[0].status,'conflict');
  assert.equal(catalog.entries[0].title,'My changes');
  next.close();
});

test('a valid cached grant plays immediately, later authoritative denial invalidates playback',async()=>{
  const held=Promise.withResolvers(),revoked=Promise.withResolvers(),blob=new Blob(['data']);
  const manager=createPlaybackManager({getAccountId:()=>accountId,authorize:()=>held.promise,
    loadGrant:async info=>({...info,issuedAt:Date.now()-1000,expiresAt:Date.now()+60000}),
    verifyOfflineGrant:async()=>true,download:()=>assert.fail('unexpected download'),
    store:{readBlob:async()=>blob,saveLocal:()=>assert.fail('duplicate save')}});
  manager.onInvalidate(revoked.resolve);
  const asset={id:'video',version:'1'};
  assert.equal(await manager.resolveBlob(asset),blob);
  held.resolve({allowed:false});
  assert.equal((await revoked.promise).reason,'revoked');
  await assert.rejects(manager.resolveBlob(asset),{code:'REVOKED'});
  manager.destroy();
});

test('uncached offline video never downloads',async()=>{
  const manager=createPlaybackManager({getAccountId:()=>accountId,isOffline:()=>true,
    loadGrant:async info=>({...info,issuedAt:Date.now()-1000,expiresAt:Date.now()+60000}),
    verifyOfflineGrant:async()=>true,authorize:()=>assert.fail(),download:()=>assert.fail(),
    store:{readBlob:async()=>null,saveLocal:()=>assert.fail()}});
  await assert.rejects(manager.resolveBlob({id:'x',version:'v'}),{code:'OFFLINE_NOT_CACHED'});
  manager.destroy();
});

test('expired account cannot use embedded identity',async()=>{
  let redirected=false;
  const result=await runGuardedLifecycleApp({pathname:'/studio',offlineUser:{id:accountId},
    window:{localStorage:{getItem:()=>accountId,removeItem(){}},location:{replace(){redirected=true;}}},
    fetchImpl:async()=>({status:401}),initialize:()=>assert.fail('unauthorized startup')});
  assert.equal(result,'sign-in');assert.ok(redirected);
});

test('built shell installs actual module and worker dependencies, ignores APIs and rotates release',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phase-seven-')));
  t.after(()=>rm(root,{force:true,recursive:true}));
  await cp('web',root,{recursive:true});
  await cp('shared',join(root,'shared'),{recursive:true});
  async function install(page){
    const listeners={},paths=[],keys=[];
    const cache={addAll:async requests=>paths.push(...requests.map(req=>req.url.replace('https://example.org',''))),
      match:async path=>({ok:true,url:'https://example.org'+path,headers:new Headers({'Content-Type':'text/html'})})};
    const self={location:{origin:'https://example.org'},addEventListener:(name,fn)=>{listeners[name]=fn;}};
    const caches={delete:async()=>true,open:async key=>{keys.push(key);return cache;}};
    const script=page==='studio'?null:await readFile(join(root,page+'-offline-sw.js'),'utf8');
    if(page==='studio'){
      const release=await readFile(join(root,'release-id.js'),'utf8');
      cache.match=async path=>({ok:true,url:'https://example.org'+path,headers:new Headers({
        'Content-Type':'text/html','X-ClipResponse-Release':release.trim()})});
      installStudioWorker({...self,caches},release.trim(),studioAssets);
    }else runInNewContext(script,{self,caches,URL,Request:class{constructor(url){this.url=url;}}});
    let ready;
    listeners.install({waitUntil:p=>{ready=p;}});
    await ready;
    listeners.fetch({request:{method:'GET',url:'https://example.org/api/auth/status'},respondWith:()=>assert.fail()});
    assert.ok(paths.includes('/'+page));
    for(const path of ['/media-sync-worker.js','/cached-player.css','/classes-data/workspace-compression-worker.js'])
      assert.ok(paths.includes(path),path);
    if(page==='studio')assert.ok(paths.includes('/app.js')&&paths.includes('/unit-discussion.js'));
    assert.ok(!paths.some(path=>path.startsWith('/api/')));
    return keys[0];
  }
  await buildClassesOffline(root);
  await writeFile(join(root,'release-id.js'),'release-a');
  await install('library');await install('classes');
  await cp(join(root,'index.html'),join(root,'classes.html'));
  const dependencies=await buildClassesOffline(root);
  assert.deepEqual(studioAssets,dependencies);
  const before=await install('studio');
  await writeFile(join(root,'release-id.js'),'release-b');
  assert.notEqual(await install('studio'),before);
});

import {deferStudioUpdate} from '../../web/studio-startup.js';
import {studioConnectivity} from '../../web/studio-connectivity.js';
import {createStudioLiveSync} from '../../web/studio-live-sync.js';
import {pendingInstructionSources,buildInstructionMediaTarget} from '../../web/classes-data/instructional-media-sync.js';
import {saveComposerDraft,loadComposerDraft} from '../../web/studio-draft-state.js';
import {createStudioNavigation} from '../../web/studio-navigation.js';
import {createActiveAppSession} from '../../web/active-app-session.js';

test('composer draft and timestamp survive a deferred update and stay account scoped',()=>{
  const values=new Map(),local={setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)};
  saveComposerDraft(local,accountId,'lesson',{body:'typed',timestampMs:5250});
  assert.ok(deferStudioUpdate({discussion:{hasPendingWork:()=>true},players:[]}));
  assert.equal(loadComposerDraft(local,accountId,'lesson').timestamp,5.25);
  assert.equal(loadComposerDraft(local,accountId,'lesson').body,'typed');
  assert.equal(loadComposerDraft(local,'other','lesson'),null);
});

test('recording defers reconciliation until capture stops',()=>{
  let recording=true;
  const discussion={isRecording:()=>recording};
  assert.ok(deferStudioUpdate({discussion,players:[]}));
  recording=false;
  assert.equal(deferStudioUpdate({discussion,players:[]}),false);
});
test('playing discussion video blocks destructive replacement',()=>{
  const player={paused:false,currentTime:17,playbackRate:0.5};
  assert.ok(deferStudioUpdate({players:[player]}));
  player.paused=true;
  assert.equal(deferStudioUpdate({players:[player]}),false);
});
test('remembered submission is restored only in its role and current assignment',()=>{
  const nav=createStudioNavigation(),context={classId:'c',unitId:'u'};
  const submissions=['first','chosen'].map(id=>({id,assignment_id:'a'}));
  nav.remember('teacher',context,'assignments',{itemId:'a',submissionId:'chosen'});
  assert.equal(nav.resolve('teacher',context,'assignments',['a'],submissions).submissionId,'chosen');
  assert.equal(nav.resolve('student',context,'assignments',['a'],submissions).submissionId,'first');
  assert.equal(nav.resolve('teacher',context,'assignments',['b'],submissions).submissionId,null);
});
test('only a matching previously authorized account can reopen Studio offline',async()=>{
  studioConnectivity.reportFailure(new TypeError('unreachable'));
  try{
    const win=new EventTarget();
    win.localStorage={getItem:()=>accountId};
    const options={window:win,pathname:'/studio',offlineUser:{id:accountId},createSession:()=>ownerGate(true),
      fetchImpl:async()=>{throw new Error('requires verification');},initialize:async gate=>assert.equal(gate.accountId,accountId)};
    assert.equal(await runGuardedLifecycleApp(options),'started');
    win.dispatchEvent(new Event('pagehide'));
    await assert.rejects(runGuardedLifecycleApp({...options,offlineUser:{id:'other'}}),/requires verification/);
  }finally{studioConnectivity.reportSuccess();}
});
test('timed evaluation cannot claim an attempt offline',async()=>{
  const storage=new CloudflareStorage();
  storage.lifecycle={json:()=>assert.fail('attempt must not be issued')};
  studioConnectivity.reportFailure(new TypeError('unreachable'));
  try{
    await assert.rejects(storage.request('/api/assignments/a/evaluation-attempts',{method:'POST',body:'{}'}),{code:'OFFLINE'});
  }finally{studioConnectivity.reportSuccess();storage.channel?.close();}
});
test('an expired session at reconnect does not wake pending work',async()=>{
  const win=new EventTarget();
  const connectivity=createStudioConnectivity({window:win,navigator:{onLine:true},fetcher:async()=>({ok:true,json:async()=>({user:null})})});
  const stop=connectivity.watchAccount(accountId);
  let expired=0;
  win.addEventListener('still-sign-in-required',()=>expired++);
  connectivity.reportFailure(new TypeError());
  assert.equal(await connectivity.probe(),false);
  assert.equal(expired,1);
  stop();
});
test('blocked duplicate tab waits for the owner to release before dispatch',async()=>{
  const held=new Set(),released=Promise.withResolvers();
  const locks={async request(key,options,fn){
    if(held.has(key))return fn(null);
    held.add(key);
    try{await fn({name:key});}finally{held.delete(key);released.resolve();}
  }};
  const first=createActiveAppSession({locks}),second=createActiveAppSession({locks});
  assert.ok(await first.acquire(accountId));
  assert.equal(await second.acquire(accountId),false);
  first.release();await released.promise;
  assert.ok(await second.acquire(accountId));
  second.release();
});
test('passive sync receives a trailing manual request without overlapping probes',async()=>{
  const gate=Promise.withResolvers(),again=Promise.withResolvers();
  let calls=0;
  const live=createStudioLiveSync({getTarget:()=>({role:'teacher',mode:'event_only'}),
    fetchImpl:async()=>{if(++calls===1)await gate.promise;else again.resolve();return {status:304};}});
  live.start();
  const a=live.trigger('focus');void live.trigger('visibility');void live.trigger('manual');
  assert.equal(calls,1);
  gate.resolve();await a;await again.promise;
  assert.equal(calls,2);
  live.stop();
});
test('a read-only Library cannot recover another tab’s pending mutation',async()=>{
  const storage=createMemoryClassStorage();
  const options={accountId,type:'lesson',storage,encode,decode,transport:{commit:()=>assert.fail()}};
  const owner=createLibraryWorkspace({...options,online:()=>false});
  await owner.save({id:'x',title:'Pending',revision:0,library_type:'lesson'});
  const reader=createLibraryWorkspace({...options,canWrite:()=>false});
  await reader.recover();
  assert.deepEqual((await reader.catalog()).entries,[]);
  assert.equal((await owner.catalog()).pending.length,1);
  reader.close();owner.close();
});
test('stalled Library entry does not block another receipt or a local edit',async()=>{
  const storage=createMemoryClassStorage(),held=Promise.withResolvers(),second=Promise.withResolvers();
  let online=false;
  const workspace=createLibraryWorkspace({accountId,type:'lesson',storage,encode,decode,online:()=>online,
    transport:{commit:async box=>{
      if(box.id==='a')await held.promise;else second.resolve();
      return {entry_id:box.id,save_id:box.save_id,revision:1,library_type:'lesson'};
    }}});
  for(const id of ['a','b'])await workspace.save({id,title:id,revision:0,library_type:'lesson'});
  online=true;
  const recovery=workspace.recover();
  await second.promise;
  await workspace.save({id:'c',title:'Third',revision:0,library_type:'lesson'},{backgroundCommit:true});
  assert.equal((await workspace.get('c')).title,'Third');
  held.resolve();await recovery;
  workspace.close();
});
test('student pending starts resume without opening either assignment',async()=>{
  const storage=createMemoryClassStorage(),calls=[];
  for(const id of ['a','b'])await storage.updateClass(id,()=>({pending_start:{class_id:'c',assignment_version:1}}));
  const store=createStudentResponseStore({storage,accountId,channelFactory:null,transport:{
    markStarted:async row=>{calls.push(row.assignment_id);return {started_at:1};}
  }});
  await store.recover();await store.recover();
  assert.deepEqual(calls.sort(),['a','b']);
  store.close();
});
for(const workspace of ['classes','lesson'])test(workspace+' discovers missed instructional acceptance without replaying deleted work',async()=>{
  const source={accountId,workspace,documentId:'doc',nodeId:'n'};
  const draft={target:buildInstructionMediaTarget(source),attachments:{token:{studioIntent:{source}}}};
  const storage={user:{id:accountId},mediaSession:{store:{listDrafts:async()=>[draft]}}};
  assert.deepEqual(await pendingInstructionSources(storage,workspace),[source]);
  draft.studentDraft={persistedTokens:['token']};
  assert.deepEqual(await pendingInstructionSources(storage,workspace),[]);
});
test('a fresh grant from another account cannot authorize offline video',async()=>{
  const manager=createPlaybackManager({getAccountId:()=>accountId,isOffline:()=>true,
    loadGrant:async info=>({...info,accountId:'other',issuedAt:Date.now()-1000,expiresAt:Date.now()+60000}),
    verifyOfflineGrant:async()=>true,authorize:()=>assert.fail(),download:()=>assert.fail(),
    store:{readBlob:()=>assert.fail('no bytes before permission'),saveLocal:()=>assert.fail()}});
  await assert.rejects(manager.resolveBlob({id:'x',version:'v'}),{code:'OFFLINE_GRANT_EXPIRED'});
  manager.destroy();
});
