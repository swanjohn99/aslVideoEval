import test from 'node:test';
import assert from 'node:assert/strict';
import {collect, summarize, localRun} from '../scripts/ci-timing.mjs';

const at = s => new Date(1700000000000+s*1000).toISOString();
const run = {id:1,run_attempt:2,created_at:at(0),head_sha:'a'.repeat(40)};
const jobs = Array.from({length:101},(_,id)=>({id,name:'static ('+id+')',created_at:at(1),
  started_at:at(2),completed_at:at(5),conclusion:id?'success':'failure',steps:[]}));
test('all pages and retries count once with overlapping jobs',async()=>{
  const rows = await collect(run,async(a,p)=>({total_count:101,jobs:jobs.slice((p-1)*100,p*100)}));
  assert.equal(rows.length,2);
  assert.equal(rows[0].runnerMs,303000);
  assert.equal(rows[0].wallMs,5000);
  assert.equal(rows[0].firstFailureMs,5000);
  assert.equal(rows[0].groups[0].queueMs,1000);
  const [summary] = summarize([...rows,...rows]);
  assert.equal(summary.samples,1);
  assert.equal(summary.runnerMedian,606000);
  assert.equal(summary.retries,1);
});
test('partial pages and missing timestamps cannot improve baseline',async()=>{
  const rows = await collect(run,async()=>({total_count:4,jobs:[
    {id:1,name:'secret/path',conclusion:'cancelled'}, {id:2,name:'browser',conclusion:'skipped'}]}));
  assert.equal(rows[0].complete,false);
  assert.equal(summarize(rows)[0].samples,0);
  assert.ok(!JSON.stringify(rows).includes('secret/path'));
});
test('local timing differentiates developer time and runner time',()=>{
  const row = localRun({id:2,wallMs:4,checks:{lint:{passed:true,durationMs:3},tests:{passed:true,durationMs:3}}});
  assert.equal(row.runnerMs,6);
  assert.equal(row.wallMs,4);
  assert.equal(summarize([row])[0].p95,4);
});
