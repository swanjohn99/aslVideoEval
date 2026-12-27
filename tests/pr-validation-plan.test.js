import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import * as planner from '../scripts/preflight-plan.mjs';

const script = resolve('scripts/preflight-plan.mjs');
const docs = 'README.md';
const help = 'help-articles/start.md';
const code = 'web/app.css';
const bundle = 'web/help-content.json';

function history(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'validation-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  function put(path, content = 'example\n') {
    mkdirSync(dirname(join(cwd, path)), {recursive: true});
    writeFileSync(join(cwd, path), content);
    git('add', '--', path);
  }
  function commit() {
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  put('initial');
  const old = commit();
  put('scripts/preflight-plan.mjs', readFileSync(script));
  const base = commit();
  const run = (target = base, env = {}) => spawnSync(process.execPath,
    [script, '--report', target, git('rev-parse', 'HEAD')],
    {cwd, env: {...process.env, ...env}, encoding: 'utf8'});
  return {git, put, commit, run, old, base};
}

function report(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.trim(), 'expected a machine-readable PR validation report');
  const data = JSON.parse(result.stdout);
  assert.match(result.stderr, /report only/i);
  assert.ok(data.paths.every(entry => entry.reason && entry.path));
  return data;
}

test('local and hosted reports use the whole committed PR', t => {
  const {put, commit, run, base} = history(t);
  put(docs);
  commit();
  assert.deepEqual(report(run()).checks, ['docs']);
  put(code);
  commit();
  put(help);
  const head = commit();
  const data = report(run());
  assert.deepEqual(data.checks, ['docs', 'full', 'help']);
  assert.deepEqual(data, report(run(base, {GITHUB_ACTIONS: 'true'})));
  assert.equal(data.base, base);
  assert.equal(data.head, head);
  assert.equal(data.mergeBase, base);
});

function classify(names, before = '100644', after = '100644') {
  return planner.classifyPaths(names.map(path => ({path, before, after}))).checks;
}

test('independent expected check sets include content obligations', () => {
  for (const [paths, expected] of [
    [[docs], ['docs']], [[help], ['help']], [[code], ['full']],
    [[docs, help], ['docs', 'help']], [[docs, code], ['docs', 'full']],
    [[help, code], ['full', 'help']], [[docs, help, code], ['docs', 'full', 'help']],
    [[bundle], ['full', 'help']], [[bundle, help], ['full', 'help']]
  ]) assert.deepEqual(classify(paths), expected);
});

test('protected, hidden, nested and unknown paths and unsafe modes require full checks', () => {
  for (const path of ['AGENTS.md', 'PROTOTYPE.md', 'docs/testing-strategy.md', 'docs/notes.md',
    '.github/workflows/pr-acceptance.yml', 'help-articles/.hidden.md', 'help-articles/a/b.md',
    'scripts/preflight-plan.mjs', 'package.json', 'tests/file.js', 'README.md\nother']) {
    assert.deepEqual(classify([path]), ['full']);
  }
  for (const mode of ['120000', '100755', '160000']) {
    assert.deepEqual(classify([docs], '100644', mode), ['docs', 'full']);
    assert.deepEqual(classify([help], mode, '000000'), ['full', 'help']);
  }
});

test('all subsets are order independent, idempotent and monotone', () => {
  const universe = [code, docs, help, bundle, 'unknown'];
  for (let mask = 0; mask < 2 ** universe.length; mask++) {
    const paths = universe.filter((_, i) => mask & (1 << i));
    const expected = classify(paths);
    assert.deepEqual(classify([...paths].reverse().concat(paths)), expected);
    for (const extra of universe) {
      const next = classify([...paths, extra]);
      assert.ok(expected.every(check => next.includes(check)));
    }
  }
});

test('moves retain both paths and deletion retains the article obligation', t => {
  const {git, put, commit, run} = history(t);
  put(code);
  put(help);
  const first = commit();
  git('mv', code, docs);
  git('rm', '-q', help);
  const second = commit();
  const data = report(run(first));
  assert.deepEqual(data.paths.map(entry => entry.path), [docs, help, code]);
  assert.deepEqual(data.checks, ['docs', 'full', 'help']);
  git('mv', docs, code);
  commit();
  assert.deepEqual(report(run(second)).checks, ['docs', 'full']);
});

test('base policy ignores candidate rewrites and rejects missing policy or invalid history', t => {
  const {put, commit, run, old} = history(t);
  put('scripts/preflight-plan.mjs', 'throw Error("candidate policy executed");');
  put(docs);
  commit();
  assert.deepEqual(report(run()).checks, ['docs', 'full']);
  for (const base of [old, 'f'.repeat(40), '--help']) {
    const result = run(base);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /unavailable/i);
  }
});

test('Git preserves unusual names and reports executable changes', t => {
  const {git, put, commit, run} = history(t);
  put(docs);
  const base = commit();
  git('update-index', '--chmod=+x', docs);
  const name = process.platform === 'win32' ? 'a space.md' : 'a\tline\nREADME.md';
  put(name);
  commit();
  const data = report(run(base));
  assert.deepEqual(data.checks, ['docs', 'full']);
  assert.ok(data.paths.some(entry => entry.path === name));
  assert.equal(data.paths.find(entry => entry.path === docs).after, '100755');
});
