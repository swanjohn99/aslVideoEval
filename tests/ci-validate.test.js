import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildPlan, executePlan, eventBase} from '../scripts/validate.mjs';

const base = 'b'.repeat(40);
const head = 'a'.repeat(40);
const clean = {base, head, branch:'feature', current:true, npm:true, node:22, env:{}, dependencies:true};
const plan = options => buildPlan({...clean, ...options});

test('only an exact prototype or a registered ticket gets a reduced local route', () => {
  for (const branch of ['', 'proto/64', 'ci-proto/64', 'prototype-x']) {
    assert.equal(plan({branch}).scope, 'full');
  }
  assert.deepEqual(plan({branch:'prototype'}).commands, ['preflight']);
  assert.deepEqual(plan({branch:'proto/64', registered:true}).commands, ['prototype:check']);
  assert.deepEqual(plan({branch:'ci-proto/64', registered:true}).commands, ['ci:check']);
  assert.equal(plan({branch:'prototype', env:{CI:'true'}}).scope, 'full');
  assert.equal(plan({branch:'ci-prototype', env:{GITHUB_EVENT_NAME:'merge_group'}}).scope, 'full');
});

test('trusted event base requires the checked out revision', () => {
  const env = {GITHUB_ACTIONS:'true', GITHUB_EVENT_NAME:'pull_request', GITHUB_SHA:head};
  const event = {pull_request:{base:{sha:base}, head:{sha:head}}};
  assert.equal(eventBase(env,event,head),base);
  assert.equal(eventBase(env,event,base),null);
  assert.equal(eventBase({...env,GITHUB_EVENT_NAME:'merge_group'}, {merge_group:{head_sha:head,base_sha:base}},head),base);
});

test('stale, dirty and missing tools block validation, focused modes remain local', () => {
  for (const change of [{current:false},{dirty:true},{npm:false},{node:18},{base:null},{head:null},
    {mode:'quick',env:{CI:'true'}},{branch:'prototype',mode:'vpi'}]) {
    assert.ok(plan(change).failures.length);
  }
  assert.deepEqual(plan({mode:'quick',dirty:true}).commands, ['preflight -- --quick']);
  assert.deepEqual(plan({mode:'vpi'}).commands, ['preflight:setup','preflight -- --vpi '+base]);
  assert.deepEqual(plan({}).commands,['preflight:setup','preflight -- '+base]);
});

test('failed checks stop execution and cannot fall back to a passing route', () => {
  const calls = [];
  const result = executePlan(plan({}), command => {calls.push(command); return 1;});
  assert.deepEqual(calls,['preflight:setup']);
  assert.equal(result.status,'failed');
  assert.ok(result.outstanding.length);
  assert.equal(executePlan(plan({npm:false}), () => assert.fail()).status,'blocked');
});

test('CLI uses the target planner, detects dirty files and rejects forged worktree registration', t => {
  const cwd = mkdtempSync(join(tmpdir(),'validate-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const git = (...args) => execFileSync('git',args,{cwd,stdio:'pipe'}).toString().trim();
  git('init','-b','proto/641');
  git('config','user.name','Fixture');
  git('config','user.email','fixture@example.invalid');
  git('config','commit.gpgsign','false');
  writeFileSync(join(cwd,'package.json'),'{}');
  writeFileSync(join(cwd,'package-lock.json'),'{}');
  mkdirSync(join(cwd,'scripts'));
  copyFileSync(new URL('../scripts/preflight-plan.mjs',import.meta.url),join(cwd,'scripts/preflight-plan.mjs'));
  git('add','.');
  git('commit','-m','base');
  git('update-ref','refs/remotes/origin/main','HEAD');
  writeFileSync(join(cwd,'change.js'),'export default 1;');
  git('add','.');
  git('commit','-m','code');
  git('config','branch.proto/641.prototypeTask',JSON.stringify({path:'other',base:git('rev-parse','HEAD')}));
  const cli = fileURLToPath(new URL('../scripts/validate.mjs', import.meta.url));
  const run = () => JSON.parse(execFileSync(process.execPath,[cli,'--plan'],{cwd,stdio:'pipe',
    env:{...process.env, npm_execpath:cli, CI:'',GITHUB_ACTIONS:'',GITHUB_EVENT_NAME:'',GITHUB_REF:'',GITHUB_EVENT_PATH:''}}));
  const report = run();
  assert.equal(report.scope,'full');
  assert.equal(report.status,'planned');
  assert.deepEqual(report.classification.checks,['full']);
  writeFileSync(join(cwd,'untracked'),'x');
  assert.equal(run().dirty,true);
});
