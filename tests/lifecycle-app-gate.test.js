import test from 'node:test';
import assert from 'node:assert/strict';
import {runGuardedLifecycleApp} from '../web/lifecycle-app-gate.js';
import {libraryType,libraryUrl,legacyLibraryType} from '../web/library-route.js';
import {isClipResponseAppPath} from '../web/active-app-session.js';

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

test('v2 blocks duplicate Studio across teacher/student routes, clears inherited Studio name on blocked tab, and Retry transfers ownership',async()=>{
  let first=0,second=0,blocked=null,firstCtx=null;
  const lock=locks(),events=[];
  const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
  const mkWindow=(name='')=>({name,addEventListener:(ev,fn)=>events.push(fn),
    location:{reload:()=>{throw Error('Unexpected reload');}}});
  const firstWin=mkWindow('clipresponse-studio');
  assert.equal(await runGuardedLifecycleApp({initialize:async ctx=>{first++;firstCtx=ctx;},pathname:'/studio',
    fetchImpl,locks:lock,window:firstWin}),'started');
  assert.equal(firstCtx?.accountId,'account-1');
  assert.equal(typeof firstCtx?.session?.snapshot,'function');
  assert.equal(firstWin.name,'clipresponse-studio');

  const duplicateWin=mkWindow('clipresponse-studio');
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>second++,pathname:'/student',
    fetchImpl,locks:lock,window:duplicateWin,
    onBlocked:opts=>{blocked=opts;}}),'blocked');
  assert.equal(duplicateWin.name,'','blocked tab must release inherited Studio window.name');
  assert.equal(first,1);assert.equal(second,0);

  const unrelatedWin=mkWindow('other-name');
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>second++,pathname:'/student',
    fetchImpl,locks:lock,window:unrelatedWin,
    onBlocked:()=>{}}),'blocked');
  assert.equal(unrelatedWin.name,'other-name');

  events[0]();await tick();
  assert.equal(firstWin.name,'');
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

test('Classes startup is independent of the Studio lifecycle gate',async()=>{
  for(const pathname of ['/classes','/classes/']){
    assert.equal(isClipResponseAppPath(pathname),false);
    let boots=0;
    assert.equal(await runGuardedLifecycleApp({pathname,initialize:async()=>boots++,
      fetchImpl:async()=>assert.fail('Do not fetch Studio policy for Classes'),
      createSession:()=>assert.fail('Do not acquire a Studio or legacy Classes lock')}),'started');
    assert.equal(boots,1);
  }
});
test('Library checks policy without acquiring a Studio lock',async()=>{
  let boots=0;
  const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
  assert.equal(await runGuardedLifecycleApp({pathname:'/library',initialize:async()=>boots++,
    fetchImpl,createSession:()=>assert.fail('Library must not acquire Studio lock')}),'started');
  assert.equal(boots,1);
});

test('library URLs are independently bookmarkable and map to the existing library types',()=>{
  for(const [type,url] of [['class','/library?type=class'],['unit','/library?type=lesson'],
    ['assignment','/library?type=assignment'],['response','/library?type=feedback'],['composition','/library?type=unit']]){
    assert.equal(libraryUrl(type),url);
    assert.equal(libraryType(url.split('?')[1]),type);
  }
  assert.equal(libraryType(''),'unit');
  assert.equal(legacyLibraryType('#unit-lesson-library'),'unit');
  assert.equal(legacyLibraryType('#assignment-library'),'assignment');
  assert.equal(legacyLibraryType('#teacher-response-library'),null);
});

test('missing or expired session redirects to login before checking protected policy',async()=>{
  for(const pathname of ['/studio','/student','/library','/quiz','/lms']){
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
  await assert.rejects(runGuardedLifecycleApp({pathname:'/studio',
    initialize:async()=>assert.fail('Unavailable policy must not boot'),
    fetchImpl:async path=>path==='/api/auth/status'?answer({user:{id:'account-1'}}):answer({},503)}),
    /Cannot verify server lifecycle policy/);
});

test('public login shell checks auth only, even when served at an application URL', async t => {
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  const nodes = Object.fromEntries(['auth','landing-nav','google-sign-in','microsoft-sign-in','auth-message']
    .map(id => [id, {hidden:true, textContent:'', classList:{toggle(){}}}]));
  const calls = [], redirects = [];
  globalThis.document = {
    getElementById:id=>nodes[id],
    body:{classList:{add(){}}}
  };
  // Legacy deployments can serve the public shell at a protected-looking URL.
  globalThis.location = {
    pathname:'/lms/',search:'?next=%2Fclasses',hash:'#login-card',
    replace:url=>redirects.push(url)
  };
  t.mock.method(globalThis,'fetch',async path=>{
    calls.push(path);
    if(path==='/api/auth/status')return answer({
      user:null,google_configured:true,microsoft_configured:false
    });
    return answer({},503);
  });
  try {
    await import('../web/cloud-portal.js?public-login-regression');
    await tick();
    assert.deepEqual(calls,['/api/auth/status']);
    assert.equal(nodes.auth.hidden,false);
    assert.equal(nodes['landing-nav'].hidden,false);
    assert.equal(nodes['google-sign-in'].hidden,false);
    assert.equal(nodes['google-sign-in'].href,'/api/auth/google/start?next=%2Fclasses');
    assert.equal(nodes['microsoft-sign-in'].hidden,true);
    assert.equal(nodes['auth-message'].textContent,'');
    assert.deepEqual(redirects,[]);
  } finally {
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
    if(previousLocation===undefined)delete globalThis.location;
    else globalThis.location=previousLocation;
  }
});
