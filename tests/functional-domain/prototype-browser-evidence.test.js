import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {verifyControls} from '../../scripts/prototype-policy.mjs';

const classification = 'scripts/coverage/browser-only.json';
const browserSource = 'web/app.js';
const original = 'start();\nbrowserOnlyOne();\nunit();\nbrowserOnlyTwo();\nend();\n';
const shifted = 'inserted();\nstart();\nbrowserOnlyOne();\nunit();\nchanged();\nend();\n';
const digest = source => createHash('sha256').update(source).digest('hex');
const proof = {file: 'tests/browser/example.test.js', name: 'checks native behavior', behavior: 'Opens and checks the panel.'};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'prototype-coverage-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: 'pipe'}).trim();
  const write = (file, content) => writeFileSync(join(root, file), content);
  git('init', '-qb', 'main');
  git('config', 'user.email', 'coverage@example.invalid');
  git('config', 'user.name', 'Coverage test');
  for (const dir of ['scripts/coverage', 'web', 'tests/browser']) mkdirSync(join(root, dir), {recursive: true});
  const entry = (source, lines, fields = {}) => ({
    file: browserSource, sha256: digest(source), lines, reason: 'Native browser entry point.', tests: [proof], ...fields
  });
  const publishEvidence = (...entries) => write(classification, JSON.stringify(entries));
  write('package.json', JSON.stringify({scripts: {
    'prototype:start': 'node scripts/prototype-session.mjs',
    'preflight': 'node scripts/preflight.mjs',
    'preflight:setup': 'node scripts/preflight-setup.mjs'
  }}));
  write(browserSource, original);
  write(proof.file, '// Browser proof fixture.\n');
  publishEvidence(entry(original, [2, 4]));
  git('add', '.');
  git('commit', '-qm', 'Reviewed main');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  return {root, base, entry, publishEvidence, write};
}

test('prototype remaps only previously approved browser lines that remain unchanged', t => {
  const {root, base, entry, publishEvidence, write} = fixture(t);
  assert.equal(verifyControls(root), base);
  write(browserSource, shifted);
  assert.throws(() => verifyControls(root), /stale browser evidence/i);
  publishEvidence(entry(shifted, [3]));
  assert.equal(verifyControls(root), base);
});

test('prototype rejects broader browser exclusions, source mismatches, and different proof metadata', t => {
  const {root, entry, publishEvidence, write} = fixture(t);
  write(browserSource, shifted);
  for (const value of [
    entry(shifted, [1, 3]),
    entry(shifted, [3, 5]),
    entry(original, [3]),
    entry(shifted, [3], {tests: [{...proof, name: 'a different test'}]}),
    entry(shifted, [3], {reason: 'Different purpose'})
  ]) {
    publishEvidence(value);
    assert.throws(() => verifyControls(root), /browser evidence/i);
  }
});

test('prototype cannot remove reviewed classifications or modify the browser coverage runner', t => {
  const {root, entry, publishEvidence, write} = fixture(t);
  publishEvidence();
  assert.throws(() => verifyControls(root), /browser evidence/i);
  publishEvidence(entry(original, [2, 4]));
  write('scripts/coverage/browser-behaviors.mjs', '// Unreviewed runner.\n');
  assert.throws(() => verifyControls(root), /protected prototype control changed/i);
});
