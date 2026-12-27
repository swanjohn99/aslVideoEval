import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const runner = resolve('scripts/prototype-worktrees.mjs');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ci-tools-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const cwd = join(root,'repo');
  const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
  execFileSync('git',['init','-qb','main',cwd]);
  git('config','user.name','Test');
  git('config','user.email','test@example.invalid');
  mkdirSync(join(cwd,'.github/workflows'),{recursive:true});
  mkdirSync(join(cwd,'scripts'));
  writeFileSync(join(cwd,'scripts/base.js'),'// base\n');
  const workflow = '.github/workflows/pr-acceptance.yml';
  copyFileSync(workflow,join(cwd,workflow));
  git('add','.');
  git('commit','-qm','initial');
  const base = git('rev-parse','HEAD');
  git('branch','prototype');
  git('switch','-qc','ci-prototype');
  git('clone','--bare','.',join(root,'origin.git'));
  git('remote','add','origin',join(root,'origin.git'));
  git('fetch','origin');
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (key === 'CI' || key.startsWith('GITHUB_')) delete env[key];
  }
  const run = (path,...args) => spawnSync(process.execPath,[runner,...args],{cwd:path,env,encoding:'utf8'});
  const ok = result => assert.equal(result.status,0,result.stderr);
  return {cwd,git,run,ok,base,task:join(root,'repo-ci-proto-42')};
}

test('CI worktrees publish only to ci-prototype and preserve unmerged work', t => {
  const {cwd,git,run,ok,base,task} = fixture(t);
  ok(run(cwd,'ci-work','42'));
  assert.equal(git('-C',task,'branch','--show-current'),'ci-proto/42');
  assert.notEqual(run(task,'check').status,0);
  assert.notEqual(run(task,'ci-integrate','42').status,0);
  writeFileSync(join(task,'scripts/tool.mjs'),'export const answer = 42;\n');
  assert.notEqual(run(cwd,'ci-integrate','42').status,0);
  git('-C',task,'add','.');
  git('-C',task,'commit','-qm','feature');
  assert.notEqual(run(cwd,'ci-cleanup','42').status,0);
  ok(run(task,'ci-check'));
  ok(run(cwd,'ci-integrate','42'));
  assert.equal(git('rev-parse','origin/ci-prototype'),git('rev-parse','ci-proto/42'));
  assert.equal(git('rev-parse','origin/prototype'),base);
  assert.equal(git('rev-parse','origin/main'),base);
  ok(run(cwd,'ci-cleanup','42'));
  assert.equal(existsSync(task),false);
});

test('broken tooling blocks publication and a corrected ticket can retry', t => {
  const {cwd,git,run,ok,base,task} = fixture(t);
  ok(run(cwd,'ci-work','42'));
  writeFileSync(join(task,'scripts/broken.js'),'const = ;\n');
  git('-C',task,'add','.');
  git('-C',task,'commit','-qm','broken');
  assert.notEqual(run(cwd,'ci-integrate','42').status,0);
  assert.equal(git('rev-parse','origin/ci-prototype'),base);
  writeFileSync(join(task,'scripts/broken.js'),'const fixed = true;\n');
  git('-C',task,'commit','-qam','repair');
  ok(run(cwd,'ci-integrate','42'));
});

test('CI branch checks reject unregistered tickets and malformed workflows', t => {
  const {cwd,git,run,base} = fixture(t);
  git('switch','-qc','ci-proto/87');
  assert.notEqual(run(cwd,'ci-check').status,0);
  git('switch','-q','ci-prototype');
  writeFileSync(join(cwd,'.github/workflows/new.yml'),'jobs: [\n');
  assert.notEqual(run(cwd,'ci-check').status,0);
  assert.equal(git('rev-parse','origin/ci-prototype'),base);
});

test('CI experimental refs never qualify for receipt reuse', async () => {
  const {experimentalRef} = await import('../scripts/preflight-receipt.mjs');
  for (const ref of ['ci-prototype','ci-proto/42']) assert.equal(experimentalRef(ref),true);
  for (const ref of ['main','feature/tooling']) assert.equal(experimentalRef(ref),false);
});

test('the production verifier declines a CI branch before reading receipt claims', t => {
  const {cwd} = fixture(t);
  const event = join(cwd,'event.json');
  const output = join(cwd,'result');
  writeFileSync(event,JSON.stringify({pull_request:{head:{ref:'ci-prototype'},base:{ref:'main'}}}));
  execFileSync(process.execPath,[resolve('scripts/preflight-receipt.mjs'),'verify'],{
    cwd,env:{...process.env,GITHUB_EVENT_NAME:'pull_request',GITHUB_EVENT_PATH:event,GITHUB_OUTPUT:output}
  });
  assert.match(readFileSync(output,'utf8'),/^skip_heavy=false$/m);
});
