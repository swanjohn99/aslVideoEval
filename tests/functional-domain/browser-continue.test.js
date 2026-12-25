import test from 'node:test';
import assert from 'node:assert/strict';
import {runBrowserCli} from '../../scripts/browser-test-runner.mjs';

const selection=['--aggregate','--suite=captions,media,accessibility'];
const keepGoing='--continue-on-failure';

function run(options,results){
  const calls=[],lines=[];
  const status=runBrowserCli([...selection,...options],{
    env:{},
    log:line=>lines.push(line),
    spawn(suite){
      calls.push(suite.name);
      return results[calls.length-1];
    }
  });
  return {status,calls,lines};
}

test('default browser execution stops on the first failed suite',()=>{
  const {status,calls,lines}=run(['--verbose'],[{status:7}]);
  assert.equal(status,7);
  assert.deepEqual(calls,['captions']);
  assert.equal(lines.at(-1),'Browser suites: 0 passed, 1 failed, 2 not run.');
});

test('continue-on-failure runs later suites in order and preserves the first failure',()=>{
  for(const options of [[keepGoing],[keepGoing,'--verbose','--headed']]){
    const {status,calls,lines}=run(options,[{status:7},{status:2},{status:0}]);
    assert.deepEqual(calls,['captions','media','accessibility']);
    assert.equal(status,7);
    assert.deepEqual(lines.filter(line=>line.startsWith('Browser suites:')),
      ['Browser suites: 1 passed, 2 failed, 0 not run.']);
    assert.ok(lines.some(line=>line.includes('captions (exit 7)')));
    assert.ok(lines.some(line=>line.includes('media (exit 2)')));
  }
});

test('continued runs still stop on signals and launch errors',()=>{
  const {status,calls,lines}=run([keepGoing],[{status:0},{status:null,signal:'SIGINT'}]);
  assert.equal(status,1);
  assert.deepEqual(calls,['captions','media']);
  assert.equal(lines.at(-1),'Browser suites: 1 passed, 1 failed, 1 not run.');
  const error=new Error('Cannot launch');
  assert.throws(()=>run([keepGoing],[{error,status:null}]),error);
});

test('continued runs preserve success, listing and invalid option handling',()=>{
  const {status,lines}=run([keepGoing],[{status:0},{status:0},{status:0}]);
  assert.equal(status,0);
  assert.equal(lines.at(-1),'Browser suites: 3 passed, 0 failed, 0 not run.');
  assert.deepEqual(run([keepGoing,'--list'],[]).calls,[]);
  assert.throws(()=>run([keepGoing+'=false'],[]),/does not accept a value/);
  assert.throws(()=>runBrowserCli(['--aggregate','--target=staging',keepGoing,'--list']),/local aggregate/);
  assert.throws(()=>runBrowserCli(['--script','never.cjs',keepGoing,'--list']),/local aggregate/);
});
