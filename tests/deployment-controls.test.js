import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {verifyDeploymentControls, selectPrototype, requireMainEnvironment} from '../scripts/deployment-policy.mjs';

const sha = 'a'.repeat(40);
test('trusted policy rejects nested helpers, hooks, actions, locks and transitive executable imports', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'deployment-controls-'));
  t.after(() => rmSync(cwd, {recursive:true,force:true}));
  const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init');
  git('config','user.name','Synthetic deployment fixture');
  git('config','user.email','fixture@example.invalid');
  const write = (path, text) => {mkdirSync(dirname(join(cwd,path)),{recursive:true});writeFileSync(join(cwd,path),text);};
  write('web/app.js','export const version = 1;');
  git('add','.'); git('commit','-m','Synthetic baseline');
  const baseline = git('rev-parse','HEAD');
  for (const path of ['scripts/nested/helper.mjs','package.json','package-lock.json',
    'slide-recorder/package-lock.json','.github/workflows/deploy-prototype.yml',
    'scripts/deployment-policy.mjs','shared/lifecycle-contracts.js','web/lifecycle-contracts.js',
    'cloudflare/protected-release-assets.js','web/.babelrc','web/nested/package.json']) {
    write(path,'unapproved executable input'); git('add','.'); git('commit','-m','Changed ' + path);
    assert.throws(() => verifyDeploymentControls(cwd,baseline,git('rev-parse','HEAD')),/Unapproved deployment/);
    git('reset','--hard',baseline);
  }
  write('web/app.js','export const version = 2;');git('add','.');git('commit','-m','Application candidate');
  assert.equal(verifyDeploymentControls(cwd,baseline,git('rev-parse','HEAD')).baseline,baseline);
  write('package.json','untracked hook');
  assert.throws(() => verifyDeploymentControls(cwd,baseline,git('rev-parse','HEAD')),/must be clean/);
});

test('prototype selection rejects stale and foreign events and retry branches', () => {
  const run={event:'push',head_branch:'prototype',head_sha:sha,head_repository:{full_name:'owner/repo'}};
  assert.equal(selectPrototype({workflow_run:run},'workflow_run','owner/repo',sha),sha);
  for(const changed of [{head_sha:'b'.repeat(40)},{head_branch:'main'},{event:'pull_request'},{head_repository:{full_name:'other/repo'}}])
    assert.throws(() => selectPrototype({workflow_run:{...run,...changed}},'workflow_run','owner/repo',sha),/Stale or foreign/);
  assert.equal(selectPrototype({ref:'refs/heads/main'},'workflow_dispatch','owner/repo',sha),sha);
  assert.equal(selectPrototype({ref:'main',inputs:{expected_sha:sha}},'workflow_dispatch','owner/repo',sha),sha);
  assert.throws(() => selectPrototype({ref:'main',inputs:{expected_sha:'b'.repeat(40)}},'workflow_dispatch','owner/repo',sha),/moved after the owner cycle/);
  assert.throws(() => selectPrototype({ref:'refs/heads/prototype'},'workflow_dispatch','owner/repo',sha),/main-owned/);
});

test('credentials require the independent main-only environment policy', () => {
  const policy={protected_branches:false,custom_branch_policies:true};
  const main={name:'main',type:'branch'};
  requireMainEnvironment('prototype',policy,[main]);
  for (const branches of [[],[main,{name:'prototype',type:'branch'}],[{name:'*',type:'branch'}],[{name:'main',type:'tag'}]])
    assert.throws(() => requireMainEnvironment('prototype',policy,branches),/restricted exclusively/);
  assert.throws(() => requireMainEnvironment('prototype',null,[main]),/restricted exclusively/);
});
