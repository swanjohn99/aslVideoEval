import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planEvidence, verifyRun, executeTest} from '../../scripts/red-green.mjs';

const manifest = 'tests/red-green/example.json';
const proof = 'tests/red-green/example.test.js';
const declaration = {
  kind: 'behavior', paths: ['web/app.js'], reason: 'Fix incorrect value',
  name: 'correct value', message: 'RED-GREEN: correct value', browser: 'none'
};

test('runtime changes require complete explicit evidence, and new regression files must be declared', () => {
  const plan = (paths, declarations, added = [proof]) => planEvidence(paths, declarations, added);
  assert.throws(() => plan(['web/app.js'], [], []), /Unaccounted/);
  assert.throws(() => plan(['web/app.js', 'web/other.js'], [[manifest, declaration]]), /Unaccounted/);
  assert.throws(() => plan([], [], [proof]), /Undeclared/);
  assert.throws(() => plan(['web/app.js'], [[manifest, declaration]], []), /new regression test/);
  assert.throws(() => plan(['web/app.js'], [[manifest, {...declaration, paths: ['web/*']}]]), /scope/);
  assert.throws(() => plan(['web/app.js'], [[manifest, {...declaration, message: ''}]]), /Invalid behavioral/);
  assert.throws(() => plan(['web/app.js'], [[manifest, {...declaration, kind: 'refactor'}]]), /Invalid non-behavioral/);
  assert.deepEqual(plan(['web/app.js'], [[manifest, declaration]])[0].test, proof);
  const refactor = {kind: 'refactor', paths: ['web/app.js'], reason: 'Extract unchanged helper'};
  assert.equal(plan(['web/app.js'], [[manifest, refactor]], [])[0].kind, 'refactor');
  assert.deepEqual(plan([], [], []), []);
});

test('red-green verifier rejects infrastructure failures, skips and false green results', () => {
  const name = declaration.name, message = declaration.message;
  const event = {type: 'test:fail', name, nesting: 0, code: 'ERR_ASSERTION',
    failureType: 'testCodeFailure', message: message + '\n\n1 !== 2\n'};
  const counts = {tests: 1, passed: 0, failed: 1, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 1};
  const result = {status: 1, events: [event, {type: 'summary', success: false, counts}]};
  assert.doesNotThrow(() => verifyRun(result, declaration, 'red'));
  for (const change of [{code: 'ERR_MODULE_NOT_FOUND'}, {message: 'Wrong reason'}, {name: 'another test'},
    {failureType: 'hookFailed'}, {nesting: 1}]) {
    assert.throws(() => verifyRun({...result, events: [{...event, ...change}, result.events[1]]}, declaration, 'red'), /RED/);
  }
  assert.throws(() => verifyRun({...result, status: 0}, declaration, 'red'), /RED/);
  assert.throws(() => verifyRun({...result, events: [event]}, declaration, 'red'), /RED/);
  assert.throws(() => verifyRun({...result, events: [event, event, result.events[1]]}, declaration, 'red'), /RED/);
  assert.throws(() => verifyRun({...result, events: [event, {...result.events[1], counts: {...counts, skipped: 1}}]}, declaration, 'red'), /RED/);
  const green = {status: 0, events: [{type: 'test:pass', name, nesting: 0},
    {type: 'summary', success: true, counts: {...counts, passed: 1, failed: 0}}]};
  assert.doesNotThrow(() => verifyRun(green, declaration, 'green'));
  assert.throws(() => verifyRun(result, declaration, 'green'), /GREEN/);
  assert.throws(() => verifyRun({...green, events: []}, declaration, 'green'), /GREEN/);
});

test('real Node runner proves the identical regression fails on old behavior and passes on corrected behavior', t => {
  const root = mkdtempSync(join(tmpdir(), 'red-green-fixture-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const old = join(root, 'old'), updated = join(root, 'updated');
  const path = 'regression.test.mjs';
  const source = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport value from './value.mjs';\ntest('correct value', () => assert.equal(value, 2, 'RED-GREEN: correct value'));\n";
  for (const [dir, value] of [[old, 1], [updated, 2]]) {
    mkdirSync(dir);
    writeFileSync(join(dir, path), source);
    writeFileSync(join(dir, 'value.mjs'), 'export default ' + value + ';');
  }
  assert.doesNotThrow(() => verifyRun(executeTest(old, path), declaration, 'red'));
  assert.doesNotThrow(() => verifyRun(executeTest(updated, path), declaration, 'green'));
  assert.throws(() => verifyRun(executeTest(updated, path), declaration, 'red'), /RED/);
  rmSync(join(old, 'value.mjs'));
  assert.throws(() => verifyRun(executeTest(old, path), declaration, 'red'), /RED/);
  writeFileSync(join(old, path), "import test from 'node:test'; test.skip('correct value', () => {});");
  assert.throws(() => verifyRun(executeTest(old, path), declaration, 'red'), /RED/);
});

test('complete Git runner proves committed behavior in fresh worktrees and leaves the caller untouched', t => {
  const root = mkdtempSync(join(tmpdir(), 'red-green-git-fixture-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const put = (path, source) => writeFileSync(join(root, path), source);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Red-green fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  mkdirSync(join(root, 'web'));
  put('package.json', '{"name":"red-green-fixture","version":"1.0.0","type":"module"}');
  put('package-lock.json', '{"name":"red-green-fixture","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"red-green-fixture","version":"1.0.0"}}}');
  put('web/app.js', 'export default 1;\n');
  git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(root, 'tests/red-green'), {recursive: true});
  put('web/app.js', 'export default 2;\n');
  for (const [id, setup] of [
    ['a', "writeFileSync('scratch-marker', 'temporary');"],
    ['b', "assert.equal(existsSync('scratch-marker'), false, 'proof leaked state');"]
  ]) {
    const name = 'correct value ' + id, message = 'RED-GREEN: ' + name;
    put('tests/red-green/' + id + '.json', JSON.stringify({...declaration, name, message}));
    put('tests/red-green/' + id + '.test.js', [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import {writeFileSync, existsSync} from 'node:fs';",
      "import value from '../../web/app.js';",
      'test(' + JSON.stringify(name) + ', () => { ' + setup +
        ' assert.equal(value, 2, ' + JSON.stringify(message) + '); });'
    ].join('\n'));
  }
  git('add', '.'); git('commit', '-m', 'candidate');
  // Uncommitted application changes must not influence either proof.
  put('web/app.js', 'export default 99;\n');
  const runner = fileURLToPath(new URL('../../scripts/red-green.mjs', import.meta.url));
  const env = {...process.env, npm_config_offline: 'true'};
  delete env.GITHUB_STEP_SUMMARY;
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [runner, base], {
    cwd: root, env, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /2 behavioral proofs, 0 declared non-behavioral cases/);
  assert.match(result.stdout, /GREEN: identical test passed on candidate — tests\/red-green\/b.test.js/);
  assert.equal(readFileSync(join(root, 'web/app.js'), 'utf8'), 'export default 99;\n');
  assert.equal(existsSync(join(root, 'scratch-marker')), false);
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1);
});

test('no-application-change CLI needs no npm installation or red-green declaration', t => {
  const root = mkdtempSync(join(tmpdir(), 'red-green-noop-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']}).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Red-green fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, 'README.md'), 'before');
  git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'README.md'), 'after');
  git('add', '.'); git('commit', '-m', 'documentation only');
  const env = {...process.env};
  delete env.GITHUB_STEP_SUMMARY;
  const runner = fileURLToPath(new URL('../../scripts/red-green.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [runner, base], {cwd: root, env, encoding: 'utf8', timeout: 30000});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /0 behavioral proofs, 0 declared non-behavioral cases/);
  assert.doesNotMatch(result.stdout, /npm ci/);
});
