import test from 'node:test';
import assert from 'node:assert/strict';
import {scan,compare} from '../scripts/quality/workflow.mjs';
const valid='name: Fixture\non: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n';
test('real pinned actionlint validates and rejects malformed workflows',()=>{assert.deepEqual(scan(valid),[]);assert.ok(scan(valid.replace('runs-on: ubuntu-latest','runs-on: ubuntu-latest\n    bogus: true')).length);});
test('individual identities prevent offsets, detect reintroductions and scanner failure',()=>{assert.equal(compare(['a'],['b']).new.length,1);assert.equal(compare([],['a']).new.length,1);assert.equal(compare(['a'],['a']).new.length,0);assert.throws(()=>scan(valid,'/missing-actionlint'),/failed/);});
