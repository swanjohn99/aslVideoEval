import test from 'node:test';
import assert from 'node:assert/strict';
import {runGuardedLifecycleApp} from '../web/lifecycle-app-gate.js';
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
      fetchImpl:async()=>response}));
  }
  assert.equal(boots,0);
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/login',
    fetchImpl:async()=>{throw new Error('unexpected fetch');}}),'started');
  assert.equal(boots,1);
});

test('v2 blocks duplicate account tab before initializing the second app and Retry transfers ownership',async()=>{
  let first=0,second=0,blocked=null;
  const lock=locks(),events=[];
  const fetchImpl=async path=>path==='/api/lifecycle/capabilities'?answer(v2):answer({user:{id:'account-1'}});
  const mkWindow=()=>({addEventListener:(name,fn)=>events.push(fn),
    location:{reload:()=>{throw Error('Unexpected reload');}}});
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>first++,pathname:'/studio',
    fetchImpl,locks:lock,window:mkWindow()}),'started');
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>second++,pathname:'/classes',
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
  const result=await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/quiz',
    fetchImpl,locks:null,onBlocked:opts=>{blocked=opts;}});
  assert.equal(result,'blocked');
  assert.equal(boots,0);
  assert.equal(blocked.session.snapshot().state,'unsupported');
});

test('maintenance does not boot or acquire a lock',async()=>{
  let boots=0,maintenance=0;
  const fetchImpl=async()=>answer({...v2,writes_available:false});
  assert.equal(await runGuardedLifecycleApp({initialize:async()=>boots++,pathname:'/lms',
    fetchImpl,onMaintenance:()=>maintenance++}),'maintenance');
  assert.equal(boots,0);assert.equal(maintenance,1);
});
