import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const runner = fileURLToPath(new URL('../scripts/browser-test-runner.mjs', import.meta.url));
const env = {...process.env, FORCE_COLOR: '0'};
delete env.HEADED;
delete env.PWDEBUG;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'browser-verbose-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('browser visibility and verbose reporting are independent of selection and results', async t => {
  const dir = await fixture(t);
  const suites = join(dir, 'tests', 'functional-sync', 'browser');
  await mkdir(suites, {recursive: true});
  await writeFile(join(suites, 'first.test.js'), `
    const test = require('node:test');
    test('passing case', () => console.log('mode=' + (process.env.HEADED === '1' ? 'visible' : 'headless')));
    test.skip('skipped case', () => { throw new Error('unexpected execution'); });
    test('failing case', () => { throw new Error('fixture failure details'); });
  `);
  await writeFile(join(suites, 'new-suite.test.js'), `
    const test = require('node:test');
    test('newly discovered case', () => {});
  `);

  for (const options of [[], ['--head'], ['--verbose'], ['--head', '--verbose'], ['--headed']]) {
    const result = spawnSync(process.execPath, [runner, '--aggregate', '--suite=sync', ...options], {
      cwd: dir, encoding: 'utf8', env, timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    for (const fragment of ['passing case', 'skipped case', 'failing case', 'newly discovered case', 'fixture failure details']) {
      assert.ok(result.stdout.includes(fragment), result.stdout + result.stderr);
    }
    assert.match(result.stdout, options.some(flag => flag.startsWith('--head')) ? /mode=visible/ : /mode=headless/);
    if (options.includes('--verbose')) {
      assert.match(result.stdout, /PASS.*passing case.*\(\d+\.\d+ ms\)/);
      assert.match(result.stdout, /SKIP.*skipped case/);
      assert.match(result.stdout, /FAIL.*failing case/);
      assert.match(result.stdout, /2 passed.*1 failed.*1 skipped/);
    } else {
      assert.doesNotMatch(result.stdout, /PASS.*passing case/);
    }
  }
});

test('verbose reports a test start before the test can complete', {timeout: 8000}, async t => {
  const dir = await fixture(t);
  const path = join(dir, 'blocked.test.mjs');
  const release = join(dir, 'release');
  await writeFile(path, `
    import test from 'node:test';
    import {existsSync} from 'node:fs';
    import {setTimeout} from 'node:timers/promises';
    test('waiting for reporter', {timeout: 4000}, async () => {
      while (!existsSync(${JSON.stringify(release)})) await setTimeout(20);
    });
  `);

  const child = spawn(process.execPath, [runner, '--node-test', path, '--verbose'], {env});
  let stdout = '';
  let stderr = '';
  let releaseTest;
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    if (!releaseTest && /START.*waiting for reporter/.test(stdout)) releaseTest = writeFile(release, '');
  });
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  await releaseTest;
  assert.match(stdout, /START.*waiting for reporter/, stderr || stdout);
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /PASS.*waiting for reporter/);
});

test('verbose preserves a script exit code and its own failure details', async t => {
  const dir = await fixture(t);
  const path = join(dir, 'script.mjs');
  await writeFile(path, "console.error('script failure details'); process.exitCode = 7;");
  const result = spawnSync(process.execPath, [runner, '--script', path, '--verbose'], {env, encoding: 'utf8'});
  assert.ifError(result.error);
  assert.equal(result.status, 7, result.stdout + result.stderr);
  assert.match(result.stdout, /START.*custom/);
  assert.match(result.stdout, /FAIL.*custom/);
  assert.match(result.stderr, /script failure details/);
});
