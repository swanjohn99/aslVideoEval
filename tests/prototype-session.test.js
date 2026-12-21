import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'prototype-start-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const cwd = join(dir, 'work');
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8', stdio:'pipe'}).trim();
  execFileSync('git', ['init','-qb','main',cwd]);
  git('config','user.name','Test');
  git('config','user.email','test@example.invalid');
  const edit = (path, value) => writeFileSync(join(cwd,path),value);
  function commit(name, path = name) {
    edit(path,name);
    git('add',path);
    git('commit','-qm',name);
    return git('rev-parse','HEAD');
  }
  const base = commit('base');
  git('branch','prototype');
  git('clone','--bare','.', '../remote');
  git('remote','add','origin','../remote');
  git('switch','prototype');
  function advance(path) {
    git('switch','main');
    const sha = commit('upstream',path);
    git('push','origin','main');
    git('switch','prototype');
    return sha;
  }
  const start = (...args) => spawnSync(process.execPath,[resolve('scripts/prototype-session.mjs'),...args],{cwd,encoding:'utf8'});
  return {git, edit, commit, base, advance, start, cwd};
}

test('prototype startup is available without installing dependencies', () => {
  assert.equal(JSON.parse(readFileSync('package.json')).scripts['prototype:start'],'node scripts/prototype-session.mjs');
});

test('startup fast-forwards, is idempotent and preserves local work on divergence', t => {
  const {advance, git, start, commit} = setup(t);
  const main = advance();
  assert.equal(start().status,0);
  assert.equal(git('rev-parse','HEAD'),main);
  assert.equal(start().status,0);
  assert.equal(git('rev-parse','HEAD'),main);
  const local = commit('experiment');
  git('switch','main');
  const next = commit('second');
  git('push','origin','main');
  git('switch','prototype');
  assert.equal(start().status,0);
  assert.equal(git('rev-parse','HEAD^1'),local);
  assert.equal(git('rev-parse','HEAD^2'),next);
  assert.equal(start('--check').status,0);
});

test('preflight and push reject stale main even when remote tracking refs are stale', t => {
  const {advance, git, start, commit, base} = setup(t);
  assert.equal(start().status,0);
  commit('experiment');
  advance();
  git('update-ref','refs/remotes/origin/main',base);
  assert.match(start('--check').stderr,/main.*changed|stale/i);
  assert.throws(() => git('push','origin','prototype'));
  assert.equal(git('ls-remote','origin','refs/heads/prototype').split(/\s/)[0],base);
});

test('conflicts leave both histories and worktree intact', t => {
  const {git, start, commit, advance, cwd} = setup(t);
  const local = commit('local','base');
  advance('base');
  assert.match(start().stderr,/conflict/i);
  assert.equal(git('rev-parse','HEAD'),local);
  assert.equal(git('status','--porcelain'),'');
  assert.equal(existsSync(join(cwd,'.git/MERGE_HEAD')),false);
});

test('frozen, dirty, wrong branch and unreachable remotes fail closed', t => {
  const {git, start, base, edit} = setup(t);
  git('switch','main');
  assert.match(start().stderr,/exact prototype/i);
  git('switch','prototype');
  edit('pending','work');
  assert.match(start().stderr,/clean/i);
  git('add','pending');
  git('commit','-qm','save');
  git('tag','prototype-accepted/'+base,base);
  git('push','origin','--tags');
  assert.match(start().stderr,/frozen/i);
  git('remote','set-url','origin','../missing');
  assert.notEqual(start().status,0);
});
