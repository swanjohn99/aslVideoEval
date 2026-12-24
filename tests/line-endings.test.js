import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

function temporary(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'git-eol-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  return cwd;
}

function git(cwd, ...args) {
  return execFileSync('git', args, {cwd, encoding: 'utf8'});
}

test('fresh checkouts keep LF and preserve binary bytes under both autocrlf settings', t => {
  for (const setting of ['true', 'false']) {
    const cwd = temporary(t);
    git(cwd, '-c', 'core.autocrlf=' + setting, 'clone', '-q', '--shared', process.cwd(), '.');
    const attributes = git(cwd, 'check-attr', 'text', 'eol', '--', 'package.json', 'sample.mp4');
    assert.ok(attributes.includes('package.json: eol: lf'), 'RED-GREEN: default checkout requires LF');
    assert.match(attributes, /sample\.mp4: text: unset/);
    const inventory = git(cwd, 'ls-files', '--eol', '-z').split('\0').filter(Boolean);
    const media = inventory.filter(row => /\.(jpg|webm|mp4)$/i.test(row));
    for (const row of media) {
      const path = row.slice(row.indexOf('\t') + 1);
      assert.match(row, /attr\/-text/);
      assert.equal(git(cwd, 'hash-object', '--no-filters', '--', path), git(cwd, 'rev-parse', 'HEAD:' + path), path);
    }
    git(cwd, '-c', 'core.autocrlf=' + setting, 'add', '--renormalize', '.');
    const changes = git(cwd, 'diff', '--cached', '--name-only');
    t.diagnostic('autocrlf=' + setting + ', tracked=' + inventory.length + ', media=' + media.length + ', migration=' + (changes || 'empty'));
    assert.equal(changes, '');
    const check = runCheck(cwd);
    assert.equal(check.status, 0, check.stderr);
  }
});

function runCheck(cwd) {
  return spawnSync(process.execPath, [resolve('scripts/check-line-endings.mjs')], {cwd, encoding: 'utf8'});
}

test('rejects CRLF in the index and mixed endings in the worktree', t => {
  const cwd = temporary(t);
  git(cwd, 'init', '-q');
  writeFileSync(join(cwd, 'bad file.md'), 'a\r\n');
  git(cwd, '-c', 'core.autocrlf=false', 'add', 'bad file.md');
  writeFileSync(join(cwd, 'bad file.md'), 'a\n');
  writeFileSync(join(cwd, '.gitattributes'), '* text=auto eol=lf\n');
  writeFileSync(join(cwd, 'mixed.js'), 'a\nb\r\n');
  git(cwd, '-c', 'core.safecrlf=false', 'add', 'mixed.js');
  const check = runCheck(cwd);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /bad file\.md/);
  assert.match(check.stderr, /mixed\.js/);
});

test('respects binary detection, explicit -text and CRLF checkout exceptions', t => {
  const cwd = temporary(t);
  git(cwd, 'init', '-q');
  writeFileSync(join(cwd, '.gitattributes'), '* text=auto eol=lf\n*.cmd text eol=crlf\n*.bin -text\n');
  writeFileSync(join(cwd, 'data'), '\0\r\n');
  writeFileSync(join(cwd, 'raw.bin'), 'abc\r\n');
  writeFileSync(join(cwd, 'run.cmd'), 'abc\r\n');
  git(cwd, 'add', '.');
  const check = runCheck(cwd);
  assert.equal(check.status, 0, check.stderr);
});
