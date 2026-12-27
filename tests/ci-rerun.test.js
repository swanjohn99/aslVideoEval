import test from 'node:test';
import assert from 'node:assert/strict';
import {collect,summarize} from '../scripts/ci-timing.mjs';

test('carried jobs with replacement IDs predate retry creation and consume no new time',async()=>{
  const at=s=>new Date(1700000000000+s*1000).toISOString();
  const rows=await collect({id:42,run_attempt:2,created_at:at(0)},async attempt=>({
    total_count:2,jobs:[
      {name:'build',id:attempt*10,created_at:at(attempt===1?0:10),started_at:at(1),completed_at:at(4),conclusion:'success'},
      {name:'lint',id:attempt*10+1,created_at:at(attempt*5),started_at:at(attempt*5+1),completed_at:at(attempt*5+3),conclusion:attempt===1?'failure':'success'}
    ]}));
  assert.equal(rows[1].carried,1);
  assert.equal(rows[1].runnerMs,2000);
  assert.equal(summarize(rows)[0].runnerMedian,7000);
});
