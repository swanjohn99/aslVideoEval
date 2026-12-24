import {removeSnapshot} from '../../scripts/remove-snapshot.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {sourceHash, validateClassifications} from '../../scripts/coverage/browser-only.mjs';
import {runBrowserBehaviors} from '../../scripts/coverage/browser-behaviors.mjs';
import * as originalIntegrity from '../../scripts/original-test-integrity.mjs';

const browserBehaviorsScript = resolve('scripts/coverage/browser-behaviors.mjs');
const baseSource = 'export const label = "ok";\n// line 2\n// line 3\n';
const file = 'web/browser-only.js';
const proof = {
  file: 'tests/example-browser.test.js',
  name: 'candidate module keeps expected behavior',
  behavior: 'Verifies the overlaid module preserves expected behavior'
};

function createOverlayFixture(t, candidateSource) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'original-browser-overlay-'));
  t.after(() => removeSnapshot(root, target));
  const repo = join(root, 'repo');
  const target = join(root, 'original');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, {cwd: repo, stdio: ['ignore', 'pipe', 'pipe']}).toString().trim();
  git('init');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  for (const dir of ['web', 'tests', 'scripts/coverage', 'scripts/quality']) {
    mkdirSync(join(repo, dir), {recursive: true});
  }
  const put = (rel, contents) => writeFileSync(join(repo, rel), contents);
  for (const rel of [
    'scripts/coverage/browser-behaviors.mjs',
    'scripts/coverage/browser-only.mjs',
    'scripts/coverage/refactor.mjs',
    'scripts/coverage/report.mjs',
    'scripts/coverage/run.mjs',
    'scripts/remove-snapshot.mjs',
    'scripts/coverage/scope.mjs',
    'scripts/quality/module-scope.mjs'
  ]) {
    copyFileSync(resolve(rel), join(repo, rel));
  }
  const entry = {
    file,
    sha256: sourceHash(baseSource),
    lines: [1, 3],
    reason: 'Native DOM behavior only',
    tests: [proof]
  };
  put('package.json', '{"type":"module"}');
  put(file, baseSource);
  put('scripts/coverage/browser-only.json', JSON.stringify([entry], null, 2));
  put(proof.file, [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {label} from '../web/browser-only.js';",
    `test(${JSON.stringify(proof.name)}, () => assert.equal(label, 'ok'));`
  ].join('\n'));
  git('add', '.');
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');

  put(file, candidateSource);
  put('scripts/coverage/browser-only.json', JSON.stringify([{...entry, sha256: sourceHash(candidateSource), lines: [1]}], null, 2));
  git('add', '.');
  git('commit', '-m', 'candidate');

  originalIntegrity.prepareOriginal(repo, base, target);
  symlinkSync(resolve('node_modules'), join(target, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  return {repo, target, entry};
}

function runCli(cwd, args = []) {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  return spawnSync(process.execPath, ['scripts/coverage/browser-behaviors.mjs', ...args], {
    cwd, encoding: 'utf8', env
  });
}

test('overlaid candidate edits pass mapped base browser behaviors under overlay mode while strict mode still rejects stale hashes', t => {
  // Shortened and modified candidate file (line 3 no longer exists and SHA-256 differs from base).
  const {target} = createOverlayFixture(t, 'export const label = "ok";\n');

  assert.throws(() => runBrowserBehaviors(target), /Stale browser-only classification: web\/browser-only\.js/);
  assert.doesNotThrow(() => runBrowserBehaviors(target, {originalOverlay: true}));

  const strictCli = runCli(target);
  assert.notEqual(strictCli.status, 0);
  assert.match(strictCli.stderr, /Stale browser-only classification: web\/browser-only\.js/);

  const overlayCli = runCli(target, ['--original-overlay']);
  assert.equal(overlayCli.status, 0, overlayCli.stdout + overlayCli.stderr);
  assert.match(overlayCli.stdout, /Verified browser mappings: tests\/example-browser\.test\.js/);
});

test('overlaid behavioral regression still fails mapped base browser behaviors under overlay mode', t => {
  const {target} = createOverlayFixture(t, 'export const label = "broken";\n');

  assert.throws(() => runBrowserBehaviors(target, {originalOverlay: true}), /Mapped browser test failed: tests\/example-browser\.test\.js/);

  const overlayCli = runCli(target, ['--original-overlay']);
  assert.notEqual(overlayCli.status, 0);
  assert.match(overlayCli.stderr, /Mapped browser test failed: tests\/example-browser\.test\.js/);
});

test('overlay mode still validates manifest schema and test files, and CLI rejects unknown flags', t => {
  const {target, entry} = createOverlayFixture(t, 'export const label = "ok";\n');

  assert.throws(() => validateClassifications([{...entry, sha256: 'not-a-sha'}], target, {originalOverlay: true}), /Stale|Invalid/);
  assert.throws(() => validateClassifications([{...entry, tests: [{...proof, file: 'tests/missing.test.js'}]}], target, {originalOverlay: true}), /ENOENT|Invalid browser test path/);
  assert.throws(() => validateClassifications([{...entry, file: 'web/classes-data/assignment-splits.js'}], target, {originalOverlay: true}), /critical/);

  const badFlag = spawnSync(process.execPath, [browserBehaviorsScript, '--skip'], {encoding: 'utf8'});
  assert.notEqual(badFlag.status, 0);
  assert.match(badFlag.stderr, /Usage: browser-behaviors\.mjs \[--original-overlay\]/);
});

test('originalExecutionCommand appends --original-overlay only for the exact mapped-browser command', () => {
  assert.equal(typeof originalIntegrity.originalExecutionCommand, 'function');
  assert.equal(
    originalIntegrity.originalExecutionCommand('node scripts/coverage/browser-behaviors.mjs'),
    'node scripts/coverage/browser-behaviors.mjs --original-overlay'
  );
  assert.equal(originalIntegrity.originalExecutionCommand('npm run test:library:shared'), 'npm run test:library:shared');
  assert.equal(originalIntegrity.originalExecutionCommand('node --test tests/studio-tab.test.js'), 'node --test tests/studio-tab.test.js');
});
