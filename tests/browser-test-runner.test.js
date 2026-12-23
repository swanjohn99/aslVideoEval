import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {
  SUITES,
  buildChildEnv,
  parseBrowserCliArgs,
  resolveSuitePlan,
  runBrowserCli,
} from '../scripts/browser-test-runner.mjs';

test('parseBrowserCliArgs parses visibility, slow-mo formats, debug, target and suite filters', () => {
  assert.deepEqual(parseBrowserCliArgs(['--aggregate']), {
    aggregate: true,
    nodeTestFiles: [],
    script: null,
    headed: null,
    debug: false,
    slowMo: null,
    target: 'local',
    suites: [],
    list: false,
  });

  const headed = parseBrowserCliArgs(['--node-test', 'tests/a.test.js', 'tests/b.test.js', '--headed', '--slow-mo=500']);
  assert.deepEqual(headed.nodeTestFiles, ['tests/a.test.js', 'tests/b.test.js']);
  assert.equal(headed.headed, true);
  assert.equal(headed.slowMo, 500);

  const spaced = parseBrowserCliArgs(['--aggregate', '--slow-mo', '250', '--target', 'staging', '--suite', 'staging-roles']);
  assert.equal(spaced.slowMo, 250);
  assert.equal(spaced.target, 'staging');
  assert.deepEqual(spaced.suites, ['staging-roles']);

  const debug = parseBrowserCliArgs(['--aggregate', '--headed', '--debug', '--target=prototype', '--list']);
  assert.equal(debug.headed, true);
  assert.equal(debug.debug, true);
  assert.equal(debug.target, 'prototype');
  assert.equal(debug.list, true);

  const multiSuite = parseBrowserCliArgs(['--aggregate', '--suite=classroom,accessibility', '--suite=sync']);
  assert.deepEqual(multiSuite.suites, ['classroom', 'accessibility', 'sync']);
});

test('parseBrowserCliArgs rejects conflicting, malformed and ambiguous flags', () => {
  for (const args of [
    ['--aggregate', '--headed', '--headless'],
    ['--aggregate', '--headless', '--debug'],
    ['--aggregate', '--slow-mo=-1'],
    ['--aggregate', '--slow-mo=abc'],
    ['--aggregate', '--slow-mo'],
    ['--aggregate', '--target=prod'],
    ['--aggregate', '--unknown'],
    ['--node-test', 'tests/a.test.js', '--suite=classroom'],
    ['--node-test', '--headed'],
    ['--aggregate', '--script', 'scripts/test-caption-layout.cjs'],
    [],
  ]) {
    assert.throws(() => parseBrowserCliArgs(args), undefined, 'Expected error for: ' + args.join(' '));
  }
});

test('buildChildEnv normalizes headless defaults, CLI overrides and validates inherited env', () => {
  const base = {PATH: 'x'};
  const defaultEnv = buildChildEnv(parseBrowserCliArgs(['--aggregate']), base);
  assert.equal(defaultEnv.HEADED, undefined);
  assert.equal(defaultEnv.BROWSER_SLOW_MO, undefined);
  assert.equal(defaultEnv.CLIPRESPONSE_BROWSER_TARGET, 'local');

  const headedEnv = buildChildEnv(parseBrowserCliArgs(['--aggregate', '--headed', '--slow-mo=500']), base);
  assert.equal(headedEnv.HEADED, '1');
  assert.equal(headedEnv.BROWSER_SLOW_MO, '500');

  const debugEnv = buildChildEnv(parseBrowserCliArgs(['--aggregate', '--debug']), base);
  assert.equal(debugEnv.PWDEBUG, '1');
  assert.equal(debugEnv.HEADED, '1');

  const overrideHeadless = buildChildEnv(
    parseBrowserCliArgs(['--aggregate', '--headless']),
    {HEADED: '1', PWDEBUG: '1'}
  );
  assert.equal(overrideHeadless.HEADED, '0');
  assert.equal(overrideHeadless.PWDEBUG, '0');

  assert.throws(() => buildChildEnv(parseBrowserCliArgs(['--aggregate']), {HEADED: 'maybe'}), /HEADED/);
  assert.throws(() => buildChildEnv(parseBrowserCliArgs(['--aggregate']), {BROWSER_SLOW_MO: 'fast'}), /BROWSER_SLOW_MO/);
});

test('resolveSuitePlan separates local, staging and prototype targets and excludes destructive staging stress', () => {
  const localPlan = resolveSuitePlan(parseBrowserCliArgs(['--aggregate']));
  assert.ok(localPlan.length >= 10);
  assert.ok(localPlan.every(suite => suite.targets.includes('local')));

  const stagingPlan = resolveSuitePlan(parseBrowserCliArgs(['--aggregate', '--target=staging']));
  assert.deepEqual(stagingPlan.map(suite => suite.name), ['staging-roles']);
  assert.equal(
    SUITES.some(suite => suite.name.includes('stress') || [...(suite.args ?? []), ...(suite.files ?? [])].some(item => item.includes('staging-stress'))),
    false
  );

  const prototypePlan = resolveSuitePlan(parseBrowserCliArgs(['--aggregate', '--target=prototype']));
  assert.deepEqual(prototypePlan.map(suite => suite.name), ['prototype-roles']);

  assert.throws(
    () => resolveSuitePlan(parseBrowserCliArgs(['--node-test', 'tests/shared-library-browser.test.js', '--target=staging'])),
    /only supports --target=local/
  );
  assert.throws(
    () => resolveSuitePlan(parseBrowserCliArgs(['--aggregate', '--target=prototype', '--suite=classroom'])),
    /cannot run against --target=prototype/
  );
  assert.throws(
    () => resolveSuitePlan(parseBrowserCliArgs(['--aggregate', '--target=staging', '--suite=staging-stress'])),
    /Unknown browser suite/
  );
});

test('runBrowserCli lists suites without launching and propagates options and non-zero exits to child processes', async t => {
  const logs = [];
  let spawned = 0;
  const listStatus = runBrowserCli(['--aggregate', '--target=staging', '--list'], {
    log: message => logs.push(message),
    spawn: () => {
      spawned++;
      return {status: 0};
    },
  });
  assert.equal(listStatus, 0);
  assert.equal(spawned, 0);
  assert.match(logs.join('\n'), /staging-roles/);

  const dir = await mkdtemp(join(tmpdir(), 'browser-runner-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const childScript = join(dir, 'child-env.test.mjs');
  await writeFile(
    childScript,
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('child sees forwarded browser env', () => {",
      "  assert.equal(process.env.HEADED, '1');",
      "  assert.equal(process.env.BROWSER_SLOW_MO, '350');",
      "  assert.equal(process.env.PWDEBUG, '1');",
      "  assert.equal(process.env.CLIPRESPONSE_BROWSER_TARGET, 'local');",
      "  if (process.env.FORCE_FAIL === '1') assert.fail('forced child failure');",
      '});',
    ].join('\n')
  );

  const ok = spawnSync(
    process.execPath,
    ['scripts/browser-test-runner.mjs', '--node-test', childScript, '--headed', '--slow-mo=350', '--debug'],
    {encoding: 'utf8'}
  );
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  const fail = spawnSync(
    process.execPath,
    ['scripts/browser-test-runner.mjs', '--node-test', childScript, '--headed', '--slow-mo=350', '--debug'],
    {encoding: 'utf8', env: {...process.env, FORCE_FAIL: '1'}}
  );
  assert.notEqual(fail.status, 0);
});
