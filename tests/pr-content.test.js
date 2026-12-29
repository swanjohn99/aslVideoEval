import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {prepareOriginal} from '../scripts/original-test-integrity.mjs';
import {buildReceipt, verifyReceipt} from '../scripts/preflight-receipt.mjs';

const planner = resolve('scripts/preflight-plan.mjs');
const article = 'help-articles/start.md';
const bundle = 'web/help-content.json';
const suite = 'tests/functional-domain/help-center.test.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pr-content-'));
  t.after(() => rmSync(root, {force: true, recursive: true}));
  const cwd = join(root, 'candidate');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  function put(path, content) {
    mkdirSync(dirname(join(cwd, path)), {recursive: true});
    writeFileSync(join(cwd, path), content);
  }
  function commit() {
    git('add', '-A');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', 'commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  for (const path of ['scripts/preflight-plan.mjs', 'scripts/build-help.mjs', 'shared/help-center.js']) {
    put(path, readFileSync(path));
  }
  put('package.json', JSON.stringify({type: 'module', scripts: {'help:check': 'node scripts/build-help.mjs --check'}}));
  put(article, '## Start\nOriginal.\n');
  put(bundle, '');
  const build = () => execFileSync(process.execPath, ['scripts/build-help.mjs'], {cwd});
  build();
  put(suite, 'console.log("focused Help passed");\n');
  put('scripts/helper.js', 'export default "base";\n');
  put('guide file.md', '# Getting Started\n');
  const base = commit();
  function run(head, env = {}) {
    const result = spawnSync(process.execPath, [planner, '--check-content', base, head],
      {cwd, encoding: 'utf8', env: {...process.env, ...env}});
    return {status: result.status, log: result.stdout + result.stderr};
  }
  return {cwd, root, put, commit, base, run, build, git};
}

test('broken docs links fail even alongside code and a full receipt', t => {
  const {put, commit, run, base, git} = fixture(t);
  put('README.md', '[Missing](missing.md)\n');
  put('web/app.js', 'export default 1;\n');
  const head = commit();
  const context = {base, head, tree: git('rev-parse', 'HEAD^{tree}'), lockHash: 'a', workflowHash: 'b', expectedJobs: ['tests']};
  const receipt = buildReceipt({...context, checks: {tests: {passed: true}}});
  assert.ok(verifyReceipt(receipt, context).valid);
  const result = run(head, {PREFLIGHT_VERIFIED: 'true', GITHUB_ACTIONS: 'true'});
  assert.notEqual(result.status, 0, 'broken local link must block content validation');
  assert.match(result.log, /missing\.md/);
});

test('docs validate changed whitespace, repository boundaries and Markdown fragments', t => {
  const {put, commit, run} = fixture(t);
  for (const [content, expected] of [
    ['Space \n', /trailing whitespace/i],
    ['[Outside](../outside.md)\n', /outside\.md/],
    ['[Anchor](guide%20file.md#absent)\n', /absent/],
    ['[Link][bad]\n\n[bad]: deleted.md\n', /deleted\.md/]
  ]) {
    put('README.md', content);
    const result = run(commit());
    assert.notEqual(result.status, 0);
    assert.match(result.log, expected);
  }
});

test('docs and Help pass locally and hosted without producing full evidence', t => {
  const {put, commit, run, build, base} = fixture(t);
  put('README.md', '[Guide](guide%20file.md#getting-started) [External](https://example.org)\n' +
    '~~~md\n[Example](absent.md)\n~~~\n');
  put(article, '## Start\nUpdated.\n');
  build();
  const head = commit();
  for (const env of [{}, {GITHUB_ACTIONS: 'true'}]) {
    const result = run(head, env);
    assert.equal(result.status, 0, result.log);
    assert.match(result.log, /focused Help passed/);
    assert.doesNotMatch(result.log, /preflight-receipt/);
    assert.match(result.log, /"checks":\["docs","full","help"\]/);
  }
  assert.equal(verifyReceipt({mode: 'content', schema: 1, base, head}, {base, head}).valid, false);
});

test('stale sources, mixed changes and hand-edited bundles fail without repair', t => {
  const {put, commit, run, cwd} = fixture(t);
  const readBundle = () => readFileSync(join(cwd, bundle), 'utf8');
  put(article, '## Start\nChanged.\n');
  for (const change of [() => {}, () => put('web/app.css', 'body {}\n'), () => {
    put(article, '## Start\nOriginal.\n');
    rmSync(join(cwd, 'web/app.css'));
    put(bundle, '{}\n');
  }]) {
    change();
    const before = readBundle();
    const result = run(commit());
    assert.notEqual(result.status, 0);
    assert.match(result.log, /Stale help content/);
    assert.equal(readBundle(), before);
  }
});

test('focused test failures and stale head arguments cannot pass', t => {
  const {put, commit, run, base, build} = fixture(t);
  put(article, '## Start\nNew.\n');
  build();
  put(suite, 'throw Error("focused test failed");\n');
  const result = run(commit());
  assert.notEqual(result.status, 0);
  assert.match(result.log, /focused test failed/);
  assert.notEqual(run(base).status, 0);
});

test('mixed original replay pairs candidate Help inputs and output with base tests and helpers', t => {
  const {put, commit, base, cwd, root, build} = fixture(t);
  put(article, '## Start\nMixed change.\n');
  build();
  put('web/app.css', 'body {}\n');
  put(suite, 'throw Error("candidate test");\n');
  put('scripts/helper.js', 'export default "candidate";\n');
  commit();
  const replay = join(root, 'original');
  prepareOriginal(cwd, base, replay);
  execFileSync(process.execPath, ['scripts/build-help.mjs', '--check'], {cwd: replay});
  for (const path of [article, bundle, 'web/app.css']) {
    assert.deepEqual(readFileSync(join(replay, path)), readFileSync(join(cwd, path)));
  }
  assert.match(readFileSync(join(replay, 'scripts/helper.js'), 'utf8'), /"base"/);
  assert.match(readFileSync(join(replay, suite), 'utf8'), /focused Help passed/);
});
