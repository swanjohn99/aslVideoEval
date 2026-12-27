import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {balance, benchmark, runGroup} from '../scripts/ci-hosted.mjs';

test('only superseded PR runs share cancellable concurrency',()=>{
  const {concurrency}=parse(readFileSync('.github/workflows/pr-acceptance.yml','utf8'));
  assert.equal(concurrency?.group,"pr-acceptance-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}-${{ github.event_name }}");
  assert.equal(concurrency?.['cancel-in-progress'],"${{ github.event_name == 'pull_request' }}");
});
test('stable duration balancing assigns ordered units exactly once',()=>{
  const units=['a','b','c','d'];
  assert.deepEqual(balance(units,{a:7,b:4,c:2},2),[['a'],['b','c','d']]);
  assert.deepEqual(balance(units,{},2),[['a','c'],['b','d']]);
  assert.throws(()=>balance(['a','a'],{},2));
});
test('a failed scanner cannot hide sibling results or produce a passing group',async()=>{
  const result=await runGroup(['a','b','c'],async name=>name==='b'?1:0);
  assert.equal(result.passed,false);
  assert.deepEqual(result.results.map(r=>r.status),[0,1,0]);
  assert.deepEqual(benchmark([{durationMs:20,setupMs:10},{durationMs:30,setupMs:10}],1),
    {before:50,estimated:40,criticalPath:40});
  assert.throws(()=>benchmark([{durationMs:5,setupMs:null}],1));
});
