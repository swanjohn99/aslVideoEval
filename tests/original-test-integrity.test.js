import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareOriginal, originalCommands} from '../scripts/original-test-integrity.mjs';

test('original test and helper remain unchanged while candidate application changes, additions and deletions are used', t => {
  const root = mkdtempSync(join(tmpdir(), 'original-test-fixture-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'repo'), target = join(root, 'original');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, {cwd: repo, stdio: ['ignore', 'pipe', 'pipe']}).toString().trim();
  git('init');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  for (const dir of ['web', 'tests', 'scripts']) mkdirSync(join(repo, dir));
  const put = (file, contents) => writeFileSync(join(repo, file), contents);
  put('web/value.cjs', 'module.exports = 1;');
  put('web/removed.cjs', '');
  put('tests/expected.cjs', 'module.exports = 1;');
  const originalTest = "require('node:assert/strict').equal(require('../web/value.cjs'), require('./expected.cjs'));";
  put('tests/check.test.cjs', originalTest);
  put('package.json', '{"scripts":{"test":"node --test tests/check.test.cjs"}}');
  put('scripts/runner.cjs', 'original');
  git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  // The outer node:test process marks its children with NODE_TEST_CONTEXT.
  // Nested --test must start a fresh runner rather than silently skip files.
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const runTest = cwd => spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/check.test.cjs'],
    {cwd, encoding: 'utf8', env});
  const baseline = runTest(repo);
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
  assert.match(baseline.stdout, /^# pass 1$/m);
  put('web/value.cjs', 'module.exports = 2;');
  put('web/new.cjs', 'new');
  rmSync(join(repo, 'web/removed.cjs'));
  put('tests/expected.cjs', 'module.exports = 2;');
  put('tests/check.test.cjs', "require('node:assert/strict').equal(require('../web/value.cjs'), 2);");
  put('tests/added.test.cjs', '// new');
  put('package.json', '{"scripts":{"test":"true"}}');
  put('scripts/runner.cjs', 'candidate');
  git('add', '.'); git('commit', '-m', 'candidate');
  prepareOriginal(repo, base, target);
  const read = file => readFileSync(join(target, file), 'utf8');
  assert.equal(read('tests/check.test.cjs'), originalTest);
  assert.equal(read('tests/expected.cjs'), 'module.exports = 1;');
  assert.equal(read('scripts/runner.cjs'), 'original');
  assert.equal(JSON.parse(read('package.json')).scripts.test, 'node --test tests/check.test.cjs');
  assert.equal(read('web/value.cjs'), 'module.exports = 2;');
  assert.equal(read('web/new.cjs'), 'new');
  assert.equal(existsSync(join(target, 'web/removed.cjs')), false);
  assert.equal(existsSync(join(target, 'tests/added.test.cjs')), false);
  const original = runTest(target);
  const candidate = runTest(repo);
  assert.equal(candidate.status, 0, candidate.stdout + candidate.stderr);
  assert.match(candidate.stdout, /^# pass 1$/m);
  assert.equal(original.status, 1, original.stdout + original.stderr);
  assert.match(original.stdout, /^# fail 1$/m);
  assert.match(original.stdout, /2 !== 1/);
});

test('base job selection retains original commands and rejects missing, conditional or unsupported commands', () => {
  const workflow = {jobs: {browser: {steps: [
    {uses: 'actions/checkout@v4'}, {run: 'npm ci'},
    {run: 'npx playwright install --with-deps chromium'}, {run: 'npm run test:library:shared'}
  ]}}};
  assert.deepEqual(originalCommands(workflow, 'browser'), [
    'npx playwright install --with-deps chromium', 'npm run test:library:shared'
  ]);
  assert.throws(() => originalCommands(workflow, 'offline'), /Missing/);
  assert.throws(() => originalCommands(workflow, 'gate'), /Unknown/);
  workflow.jobs.browser.steps[3].if = 'false';
  assert.throws(() => originalCommands(workflow, 'browser'), /Unsupported/);
  delete workflow.jobs.browser.steps[3].if;
  workflow.jobs.browser.steps[3].run = 'true';
  assert.throws(() => originalCommands(workflow, 'browser'), /Unsupported/);
});
