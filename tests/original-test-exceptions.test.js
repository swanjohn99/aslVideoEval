import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {selectApproval, applyApproval} from '../scripts/original-test-exceptions.mjs';
import {prepareOriginal} from '../scripts/original-test-integrity.mjs';

const context = {ownerId: 42, head: 'a'.repeat(40), base: 'b'.repeat(40)};
const approval = {head: context.head, base: context.base, paths: ['tests/a.test.js'], reason: 'Owner changed a rule'};
const comment = (value = approval, extra = {}) => ({
  id: 1, user: {id: 42, type: 'User'}, author_association: 'OWNER',
  body: 'ORIGINAL-TEST-EXCEPTION ' + JSON.stringify(value), ...extra
});

test('only the owner can approve exact base/head; latest owner comment controls approval', () => {
  assert.equal(selectApproval([], context), null);
  assert.equal(selectApproval([comment(approval, {user: {id: 99, type: 'User'}})], context), null);
  assert.equal(selectApproval([comment(approval, {user: {id: 42, type: 'Bot'}})], context), null);
  assert.equal(selectApproval([comment(approval, {author_association: 'MEMBER'})], context), null);
  assert.deepEqual(selectApproval([comment()], context), {...approval, commentId: 1});
  assert.throws(() => selectApproval([comment()], {...context, head: 'c'.repeat(40)}), /Stale ORIGINAL-TEST-EXCEPTION/);
  assert.throws(() => selectApproval([comment()], {...context, base: 'd'.repeat(40)}), /Stale ORIGINAL-TEST-EXCEPTION/);
  assert.equal(selectApproval([comment(), comment(approval, {id: 2, body: 'ORIGINAL-TEST-EXCEPTION REVOKE'})], context), null);
  assert.throws(() => selectApproval([comment(), comment({...approval, head: 'c'.repeat(40)}, {id: 2})], context), /Stale ORIGINAL-TEST-EXCEPTION/);
});

test('approval rejects wildcards, traversal, helpers, workflow changes, duplicate paths and missing reasons', () => {
  for (const paths of [[], ['tests/*.test.js'], ['tests/../a.test.js'],
    ['tests/helpers/a.js'], ['.github/workflows/pr-acceptance.yml'], ['package.json'],
    ['tests/a.test.js', 'tests/a.test.js']]) {
    assert.throws(() => selectApproval([comment({...approval, paths})], context), /Invalid/);
  }
  assert.throws(() => selectApproval([comment({...approval, reason: ''})], context), /Invalid/);
  assert.throws(() => selectApproval([comment(approval, {body: 'ORIGINAL-TEST-EXCEPTION invalid'})], context), SyntaxError);
});

test('real Git merge fixture replaces only approved existing test files, never helpers or the rest of the suite', t => {
  const root = mkdtempSync(join(tmpdir(), 'test-exception-fixture-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'repo'), target = join(root, 'original');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  git('init', '-b', 'main');
  git('config', '--local', 'core.autocrlf', 'false');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  for (const dir of ['tests', 'web']) mkdirSync(join(repo, dir));
  const put = (path, value) => writeFileSync(join(repo, path), value);
  for (const path of ['tests/a.test.js', 'tests/b.test.js', 'tests/removed.test.js', 'tests/skip.test.js', 'tests/helper.js', 'web/app.js']) put(path, 'old\n');
  git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-b', 'feature');
  for (const path of ['tests/a.test.js', 'tests/b.test.js', 'tests/helper.js', 'tests/new.test.js', 'web/app.js']) put(path, 'new\n');
  put('tests/skip.test.js', 'test.skip("x", fn);\n');
  rmSync(join(repo, 'tests/removed.test.js'));
  git('add', '.'); git('commit', '-m', 'feature');
  const head = git('rev-parse', 'HEAD');
  git('checkout', 'main'); git('merge', '--no-ff', 'feature', '-m', 'candidate');
  prepareOriginal(repo, base, target);
  const read = path => readFileSync(join(target, path), 'utf8');
  const value = {...approval, head, base};
  assert.deepEqual(applyApproval(repo, base, target, null), []);
  assert.equal(read('tests/a.test.js'), 'old\n');
  for (const path of ['tests/new.test.js', 'tests/removed.test.js', 'tests/skip.test.js']) {
    assert.throws(() => applyApproval(repo, base, target, {...value, paths: ['tests/a.test.js', path]}), /Exception/);
    assert.equal(read('tests/a.test.js'), 'old\n', 'No partial overlay on invalid approval');
  }
  assert.throws(() => applyApproval(repo, base, target, {...value, head: context.head}), /match/);
  assert.deepEqual(applyApproval(repo, base, target, value), ['tests/a.test.js']);
  assert.equal(read('tests/a.test.js'), 'new\n');
  for (const path of ['tests/b.test.js', 'tests/removed.test.js', 'tests/helper.js']) assert.equal(read(path), 'old\n');
  assert.equal(read('web/app.js'), 'new\n');
});
