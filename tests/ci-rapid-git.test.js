import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const runner=resolve('scripts/ci-rapid.mjs');
const proof=resolve('scripts/ci-rapid-proof.mjs');
const criterion={
  id:'718-close',given:'A new booking rule',when:'Evaluate the configured end time',
  then:'The boundary instant is rejected',preserve:'Earlier bookings still allowed',
  method:'node',evidence:'Rule rejects at the exact end time',paths:['rule.js','config/rapid/718.json'],
  tests:['tests/booking.test.js']
};
function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),'ci-rapid-git-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const put=(file,content)=>writeFileSync(join(cwd,file),content);
  const commit=message=>{git('add','-A');git('commit','-qm',message);return git('rev-parse','HEAD');};
  git('init','-qb','main');
  git('config','user.name','Fixture');
  git('config','user.email','test@example.invalid');
  mkdirSync(join(cwd,'scripts'));
  mkdirSync(join(cwd,'tests'));
  mkdirSync(join(cwd,'config','rapid'),{recursive:true});
  mkdirSync(join(cwd,'docs'));
  copyFileSync(runner,join(cwd,'scripts','ci-rapid.mjs'));
  copyFileSync(proof,join(cwd,'scripts','ci-rapid-proof.mjs'));
  put('package.json','{"type":"module"}\n');
  put('package-lock.json','{}\n');
  const base=commit('reviewed runner');
  const manifest=criteria=>put('config/rapid/718.json',JSON.stringify({version:1,ticket:718,criteria}));
  const run=(reviewed,env={})=>{
    const result=spawnSync(process.execPath,[runner,base,reviewed],{
      cwd,encoding:'utf8',env:{...process.env,...env},timeout:60000,maxBuffer:2*1024*1024
    });
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    return JSON.parse(result.stdout);
  };
  return {base,commit,git,put,manifest,run};
}

test('a newly declared rule executes on its actual revision and keeps mixed changes visible',{timeout:120000},t=>{
  const {base,commit,put,manifest,run,git}=fixture(t);
  manifest([criterion]);
  put('rule.js','export const permits = (now, until) => now < until;\n');
  put('README.md','# Booking policy\n');
  put('tests/booking.test.js',`import test from 'node:test';
import {outcome} from '../scripts/ci-rapid-proof.mjs';
import {permits} from '../rule.js';
test('[718-close] runs at the boundary',t=>{
  outcome(t,permits(5,5),false,'denied at the closing instant');
  outcome(t,permits(4,5),true,'prior instant remains eligible');
});\n`);
  const reviewed=commit('new outcome and mapped test');
  assert.match(run(base).reviewRequired.join(),/missing reviewed manifest/);
  const healthy=run(reviewed);
  assert.equal(healthy.complete,true,JSON.stringify(healthy));
  assert.equal(healthy.head,reviewed);
  assert.deepEqual(healthy.classification,['docs','full']);
  assert.equal(healthy.criteria[0].status,'passed');

  // Each branch is green alone. Their combined stale assumptions break the outcome.
  git('switch','-qc','wrong-unit');
  put('rule.js','export const permits = (now, until) => now * 10 < until * 10;\n');
  const first=commit('convert caller units');
  assert.equal(run(reviewed).complete,true);
  git('switch','-qc','unit-padding',reviewed);
  put('rule.js','export const permits = (now, until) => now < until && now < 10;\n');
  const second=commit('cap maximum supported time');
  assert.equal(run(reviewed).complete,true);

  // Simulate the resolved merge on a disposable combined checkout.
  assert.throws(()=>git('merge','--no-commit',first));
  put('rule.js','export const permits = (now, until) => now * 10 < until * 10 && now * 10 < 10;\n');
  const combined=commit('combine the changes');
  assert.ok(combined!==reviewed && combined!==first && combined!==second);
  const broken=run(reviewed);
  assert.equal(broken.head,combined);
  assert.equal(broken.criteria[0].status,'failed');
  assert.ok(!broken.complete);

  manifest([]);
  commit('remove reviewed criterion');
  const removed=run(reviewed);
  assert.match(removed.reviewRequired.join(),/removed 718-close/);
  assert.ok(!removed.complete);
});
