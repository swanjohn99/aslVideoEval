import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import * as cycle from '../../scripts/prototype-cycle.mjs';

const expected = 'a'.repeat(40);
const main = 'b'.repeat(40);
const acceptedTag = 'prototype-accepted/' + expected;
const retiredTag = 'prototype-retired/' + expected;

function fixture({tip = expected, accepted = expected} = {}) {
  const updates = [];
  const api = {
    head: async () => tip,
    tag: async name => name === acceptedTag ? accepted : expected,
    update: async refs => { updates.push(refs); }
  };
  return {api, updates};
}

test('retiring an active freeze atomically preserves both heads and the accepted tag', async () => {
  assert.equal(typeof cycle.retirePrototypeFreeze, 'function', 'Owner cycle must support retiring a failed freeze');
  const {api, updates} = fixture();
  assert.equal(await cycle.retirePrototypeFreeze(expected, main, api), retiredTag);
  assert.deepEqual(updates, [[
    {name: 'refs/heads/main', beforeOid: main, afterOid: main},
    {name: 'refs/heads/prototype', beforeOid: expected, afterOid: expected},
    {name: 'refs/tags/' + acceptedTag, beforeOid: expected, afterOid: expected},
    {name: 'refs/tags/' + retiredTag, beforeOid: '0'.repeat(40), afterOid: expected}
  ]]);
});

test('retirement rejects a missing SHA, a moved prototype, and a mismatched accepted tag without updating refs', async () => {
  assert.equal(typeof cycle.retirePrototypeFreeze, 'function', 'Owner cycle must support retiring a failed freeze');
  const invalid = fixture();
  const moved = fixture({tip: main});
  const mismatched = fixture({accepted: main});
  await assert.rejects(cycle.retirePrototypeFreeze('', main, invalid.api), /exact.*SHA/i);
  await assert.rejects(cycle.retirePrototypeFreeze(expected, main, moved.api), /prototype.*moved/i);
  await assert.rejects(cycle.retirePrototypeFreeze(expected, main, mismatched.api), /accepted tag.*match/i);
  assert.deepEqual([invalid.updates, moved.updates, mismatched.updates], [[], [], []]);
});

test('local prototype startup accepts retirement only when its ref points to the frozen tip', t => {
  const directory = mkdtempSync(join(tmpdir(), 'prototype-retirement-'));
  const work = join(directory, 'work');
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const startup = resolve('scripts/prototype-session.mjs');
  execFileSync('git', ['init', '-qb', 'main', work]);
  const git = (...args) => execFileSync('git', args, {cwd: work, encoding: 'utf8', stdio: 'pipe'}).trim();
  git('config', 'user.name', 'Prototype retirement test');
  git('config', 'user.email', 'retirement@example.invalid');
  writeFileSync(join(work, 'base.txt'), 'base');
  git('add', 'base.txt');
  git('commit', '-qm', 'Base');
  const older = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'Prototype snapshot');
  const frozen = git('rev-parse', 'HEAD');
  git('branch', 'prototype');
  git('clone', '--bare', '.', '../remote');
  git('remote', 'add', 'origin', '../remote');
  git('switch', 'prototype');
  const tag = 'refs/tags/prototype-retired/' + frozen;
  git('push', 'origin', frozen + ':refs/tags/prototype-accepted/' + frozen);
  git('push', 'origin', older + ':' + tag);
  const start = () => spawnSync(process.execPath, [startup], {cwd: work, encoding: 'utf8'});
  const mismatched = start();
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /frozen|retirement/i);

  git('push', 'origin', ':' + tag);
  git('push', 'origin', frozen + ':' + tag);
  const retired = start();
  assert.equal(retired.status, 0, retired.stderr);
  assert.equal(git('rev-parse', 'HEAD'), frozen);
});
