import test from 'node:test';
import assert from 'node:assert/strict';
import {pilot} from '../scripts/ci-worker.mjs';
const head='a'.repeat(40),base='b'.repeat(40);
const request={repository:'swanjohn99/aslVideoEval',head,base};
const trusted={authenticate:()=>true,current:async()=>request,simulate:async()=>true};
test('reject unsupported commands, authentication failure and offline execution',async()=>{
  for(const [options,input] of [[{},request],[trusted,{...request,command:'custom'}],
    [{...trusted,authenticate:()=>false},request],[trusted,{...request,head:'main'}]]){
    const result=await pilot(options).submit(input);
    assert.equal(result.hosted,true);
    assert.equal(result.observed,false);
  }
});
test('identical requests share an observation and never grant acceptance',async()=>{
  let runs=0;
  const worker=pilot({...trusted,simulate:async()=>{runs++;return true;}});
  const results=await Promise.all([worker.submit(request),worker.submit({...request})]);
  assert.equal(runs,1);
  assert.ok(results.every(r=>r.observed && r.hosted));
});
test('expiry, crash and stale revision fall back without retaining failed work',async()=>{
  for(const options of [{ttl:0},{simulate:async()=>{throw Error();}},{current:async()=>({...request,base:head})}]){
    const worker=pilot({...trusted,...options});
    const result=await worker.submit(request);
    assert.ok(result.hosted && !result.observed);
    assert.equal(worker.pending(),0);
  }
});
