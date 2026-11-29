import test from 'node:test';
import assert from 'node:assert/strict';
import {runGuardedLifecycleApp} from '../web/lifecycle-app-gate.js';
import {libraryType,libraryUrl,legacyLibraryType} from '../web/library-route.js';
import {createActiveAppSession} from '../web/active-app-session.js';

const answer=(body,status=200)=>({status,ok:status>=200&&status<300,json:async()=>body});
const v1={protocol_version:1,writes_available:false};
const v2={protocol_version:2,writes_available:true,
  required_capabilities:{manifest_sha256:true,persistent_uploads:true,single_active_tab:true}};
function locks(){
  const owners=new Set();
  return {request:async(name,_options,callback)=>{
    if(owners.has(name))return callback(null);
    owners.add(name);
    try{return await callback({name});}
    finally{owners.delete(name);}
  }};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('application paths reject protocol one and missing capability endpoints',async()=>{
  let boots=0;
  for(const response of [answer(v1),answer({},404)]) {
    await assert.rejects(runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/studio',
      fetchImpl:async path=>path==='/api/auth/status'?answer({user:{id:'account-1'}}):response}));
  }
  assert.equal(boots,0);
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/login',
    fetchImpl:async()=>{throw new Error('unexpected fetch');}}),'started');
  assert.equal(boots,1);
});

test('v2 blocks duplicate Studio across teacher/student routes and Retry transfers ownership',async()=>{
  let first=0,second=0,blocked=null;
  const lock=locks(),events=[];
  const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
  const mkWindow=()=>({addEventListener:(name,fn)=>events.push(fn),
    location:{reload:()=>{throw Error('Unexpected reload');}}});
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>first++,pathname:'/studio',
    fetchImpl,locks:lock,window:mkWindow()}),'started');
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>second++,pathname:'/student',
    fetchImpl,locks:lock,window:mkWindow(),
    onBlocked:opts=>{blocked=opts;}}),'blocked');
  assert.equal(first,1);assert.equal(second,0);
  events[0]();await tick();
  assert.equal(await blocked.session.acquire('account-1'),true);
  await blocked.onReady();
  assert.equal(second,1);
  blocked.session.release();
});

test('v2 without Web Locks fails closed and never starts controllers',async()=>{
  let boots=0,blocked=null;
  const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
  const result=await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/studio',
    fetchImpl,locks:null,onBlocked:opts=>{blocked=opts;}});
  assert.equal(result,'blocked');
  assert.equal(boots,0);
  assert.equal(blocked.session.snapshot().state,'unsupported');
});

test('maintenance does not boot or acquire a lock',async()=>{
  let boots=0,maintenance=0;
  const fetchImpl=async path=>path==='/api/auth/status'?answer({user:{id:'account-1'}}):answer({...v2,writes_available:false});
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/lms',
    fetchImpl,onMaintenance:()=>maintenance++}),'maintenance');
  assert.equal(boots,0);assert.equal(maintenance,1);
});

test('Classes ownership is exclusive while Studio and Library remain independent',async()=>{
 const lock=locks(),events=[],blocked=[];let boots=0;
 const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
 const window={addEventListener:(name,fn)=>events.push([name,fn]),location:{reload:()=>{}}};
 const start=pathname=>runGuardedLifecycleApp({pathname,initialize:async()=>boots++,fetchImpl,locks:lock,window,onBlocked:entry=>blocked.push(entry)});
 assert.equal(await start('/classes'),'started');assert.equal(await start('/studio'),'started');
 assert.equal(await start('/classes/'),'blocked');assert.equal(await start('/library'),'started');
 assert.equal(boots,3);assert.equal(blocked[0].surface,'Classes');
 for(const [name,fn] of events)if(name==='pagehide')fn();await tick();
 assert.equal(await blocked[0].session.acquire('account-1'),true);blocked[0].session.release();
});
test('Classes fails closed without Web Locks; maintenance still precedes ownership',async()=>{
 let boots=0,blocked=0,maintenance=0;
 const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
 assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/classes',fetchImpl,locks:null,window:{addEventListener(){}},onBlocked:()=>blocked++}),'blocked');
 assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/classes',fetchImpl:async path=>path==='/api/auth/status'?answer({user:{id:'account-1'}}):answer({...v2,writes_available:false}),onMaintenance:()=>maintenance++}),'maintenance');
 assert.equal(boots,0);assert.equal(blocked,1);assert.equal(maintenance,1);
});

test('library URLs are independently bookmarkable and map to the existing library types',()=>{
  for(const [type,url] of [['unit','/library?type=lesson'],['assignment','/library?type=assignment'],
    ['response','/library?type=response'],['composition','/library?type=unit']]){
    assert.equal(libraryUrl(type),url);
    assert.equal(libraryType(url.split('?')[1]),type);
  }
  assert.equal(libraryType(''),'unit');
  assert.equal(legacyLibraryType('#unit-lesson-library'),'unit');
  assert.equal(legacyLibraryType('#assignment-library'),'assignment');
  assert.equal(legacyLibraryType('#teacher-response-library'),'response');
});

test('missing or expired session redirects to login before checking protected policy',async()=>{
  for(const pathname of ['/studio','/student','/classes','/library','/quiz','/lms']){
    const calls=[],redirects=[];
    const result=await runGuardedLifecycleApp({pathname,
      initialize:async()=>assert.fail('Unauthenticated app must not boot'),
      window:{location:{pathname,search:'',hash:'',replace:url=>redirects.push(url)}},
      fetchImpl:async path=>{calls.push(path);return answer({user:null,google_configured:true});},
      createSession:()=>assert.fail('Unauthenticated app must not acquire ownership')});
    assert.equal(result,'sign-in');
    assert.deepEqual(calls,['/api/auth/status']);
    assert.deepEqual(redirects,['/login?next='+encodeURIComponent(pathname)]);
  }
});
test('session revoked during startup redirects instead of showing a lifecycle error',async()=>{
  const calls=[],redirects=[];
  const result=await runGuardedLifecycleApp({pathname:'/library',
    initialize:async()=>assert.fail('Revoked session must not boot'),
    window:{location:{pathname:'/library',search:'?type=assignment',hash:'',replace:url=>redirects.push(url)}},
    fetchImpl:async path=>{calls.push(path);return path==='/api/auth/status'?answer({user:{id:'account-1'}}):answer({},401);}});
  assert.equal(result,'sign-in');
  assert.deepEqual(calls,['/api/auth/status','/api/lifecycle/capabilities']);
  assert.deepEqual(redirects,['/login?next='+encodeURIComponent('/library?type=assignment')]);
});
test('real policy failures remain blocking for authenticated users',async()=>{
  await assert.rejects(runGuardedLifecycleApp({pathname:'/classes',
    initialize:async()=>assert.fail('Unavailable policy must not boot'),
    fetchImpl:async path=>path==='/api/auth/status'?answer({user:{id:'account-1'}}):answer({},503)}),
    /Cannot verify server lifecycle policy/);
});
