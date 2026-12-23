import test from 'node:test';
import assert from 'node:assert/strict';
import {globSync, readFileSync} from 'node:fs';
import {parse} from 'yaml';

const read = path => readFileSync(path, 'utf8');
const workflow = parse(read('.github/workflows/pr-acceptance.yml'));

test('isolated and manual browser tests always use the shared launch policy', () => {
  const files = globSync(['tests/**/*.{js,mjs,cjs}', 'slide-recorder/e2e/**/*.ts',
    'slide-recorder/playwright.config.ts', 'scripts/test-*.cjs', 'extension/*.test.js'])
    .map(file => file.replaceAll('\\', '/'));
  const bypass = (source, config = false) =>
    /\.\s*launch(?:PersistentContext)?\s*\(/.test(source) ||
    /\bPW_HEADED\b/.test(source) ||
    config && /\bheadless\s*:\s*(true|false)/.test(source);
  assert.ok(bypass('engine.launch({})'));
  assert.ok(bypass('process.env.PW_HEADED'));
  assert.ok(bypass('headless: false', true));
  assert.deepEqual(files.filter(file => file !== 'tests/browser-launch.test.js' && bypass(read(file), file.endsWith('playwright.config.ts'))), []);
});

test('shared launcher defaults to headless, supports slowMo/debug/executable discovery and propagates errors', async () => {
  const {getSlowMo, isDebugMode, launchBrowser, resolveChromiumExecutable} = await import('../scripts/browser-launch.cjs');
  const engine = {launch: options => options};
  const options = {args: ['--use-fake-device-for-media-stream'], executablePath: 'custom'};
  for (const [env, headless] of [[{}, true], [{HEADED: '0'}, true], [{HEADED: '1'}, false], [{PWDEBUG: '1'}, false]]) {
    assert.deepEqual(await launchBrowser(engine, options, env), {...options, headless});
  }
  assert.deepEqual(await launchBrowser(engine, options, {HEADED: '1', BROWSER_SLOW_MO: '500'}), {...options, headless: false, slowMo: 500});
  assert.equal(getSlowMo({}), 0);
  assert.equal(getSlowMo({BROWSER_SLOW_MO: '0'}), 0);
  assert.equal(getSlowMo({BROWSER_SLOW_MO: '250'}), 250);
  assert.equal(isDebugMode({}), false);
  assert.equal(isDebugMode({PWDEBUG: '1'}), true);
  for (const HEADED of ['', 'true', '2']) {
    await assert.rejects(async () => launchBrowser(engine, options, {HEADED}), /HEADED/);
  }
  await assert.rejects(async () => launchBrowser(engine, options, {HEADED: '0', PWDEBUG: '1'}), /PWDEBUG/);
  for (const BROWSER_SLOW_MO of ['', '-1', '1.5', 'fast']) {
    assert.throws(() => getSlowMo({BROWSER_SLOW_MO}), /BROWSER_SLOW_MO/);
  }
  const missingExec = {executablePath: () => '/missing/bundled'};
  assert.equal(
    resolveChromiumExecutable(missingExec, {}, 'darwin', p => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  );
  assert.equal(
    resolveChromiumExecutable(missingExec, {}, 'win32', p => p === 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  );
  assert.equal(
    resolveChromiumExecutable({executablePath: () => '/bundled/chromium'}, {}, 'linux', p => p === '/bundled/chromium'),
    undefined
  );
  assert.throws(() => resolveChromiumExecutable(missingExec, {ASL_TEST_BROWSER: '/missing/custom'}, 'linux', () => false), /ASL_TEST_BROWSER/);
  await assert.rejects(async () => launchBrowser({launch: async () => {throw Error('missing browser');}}), /missing browser/);
});

test('mandatory browser commands run unconditionally and propagate failures', () => {
  const required = (job, command) => job.steps.some(step => step.run === command && !step.if && !step['continue-on-error']);
  for (const [id, command] of [
    ['browser', 'node --test tests/studio-tabs-browser.test.js'],
    ['browser', 'npm run test:recorder'], ['browser', 'npm run test:captions'],
    ['browser', 'node scripts/coverage/browser-behaviors.mjs'],
    ['classroom', 'npm run test:classroom:browser'], ['accessibility', 'npm run test:quality:accessibility'],
    ['offline', 'npm run test:sync:browser'], ['media', 'npm run test:media:lifecycle']
  ]) {
    assert.ok(required(workflow.jobs[id], command), command);
    assert.ok(!required({steps: [{run: command + ' || true'}]}, command));
    assert.ok(!required({steps: [{run: command, 'continue-on-error': true}]}, command));
  }
  const scripts = JSON.parse(read('package.json')).scripts;
  for (const id of ['browser', 'classroom', 'accessibility', 'offline', 'media']) {
    for (const {run} of workflow.jobs[id].steps) {
      if (!run) continue;
      assert.doesNotMatch(run, /[|;]|\n/);
      const name = run.match(/^npm run (test:[\w:-]+)$/)?.[1];
      if (name) assert.doesNotMatch(scripts[name], /[|;]|\n/);
    }
  }
  const nested = JSON.parse(read('slide-recorder/package.json')).scripts;
  assert.equal(nested.test, 'vitest run');
  assert.equal(nested['test:e2e'], 'playwright test');
  assert.equal(nested['test:launcher'], 'node --test scripts/*.test.mjs');
  assert.equal(nested['test:extension'], 'node --test ../extension/*.test.js');
  const recorder = scripts['test:recorder'];
  assert.deepEqual(recorder.split(' && '), ['npm ci --prefix slide-recorder', 'npm run test --prefix slide-recorder',
    'npm run test:launcher --prefix slide-recorder', 'npm run test:extension --prefix slide-recorder',
    'npm run test:e2e --prefix slide-recorder']);
});
