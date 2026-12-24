import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  VALID_MEDIA_MODES,
  assertMediaModeAllowed,
  mediaBrowserLaunchConfig,
  parseMediaMode,
  resolveMediaMode,
} from '../scripts/browser-media-mode.mjs';
import {
  buildChildEnv,
  parseBrowserCliArgs,
  runBrowserCli,
} from '../scripts/browser-test-runner.mjs';

test('default invocation stays on upload mode, headless, with zero media flags', () => {
  assert.deepEqual(VALID_MEDIA_MODES, ['upload', 'record', 'camera']);
  const parsed = parseBrowserCliArgs(['--aggregate']);
  assert.equal(parsed.media, undefined);
  const env = buildChildEnv(parsed, {PATH: 'x'});
  assert.equal(env.CLIPRESPONSE_MEDIA_MODE, undefined);
  assert.equal(env.CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS, undefined);
  assert.equal(resolveMediaMode(env), 'upload');
  assert.deepEqual(mediaBrowserLaunchConfig(env), {
    mode: 'upload',
    launchArgs: [],
    contextPermissions: [],
    promptTimeoutMs: 15000,
    allowVisualScreenshots: true,
  });
});

test('--media=record is opt-in, works headless or headed, and stays independent of --verbose', () => {
  const headlessParsed = parseBrowserCliArgs(['--aggregate', '--suite=classroom', '--media=record']);
  assert.equal(headlessParsed.media, 'record');
  assert.equal(headlessParsed.headed, null);
  const headlessEnv = buildChildEnv(headlessParsed, {PATH: 'x'});
  assert.equal(headlessEnv.CLIPRESPONSE_MEDIA_MODE, 'record');
  assert.equal(headlessEnv.HEADED, undefined);
  assert.deepEqual(mediaBrowserLaunchConfig(headlessEnv), {
    mode: 'record',
    launchArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    contextPermissions: ['camera', 'microphone'],
    promptTimeoutMs: 15000,
    allowVisualScreenshots: true,
  });

  const logs = [];
  const spawns = [];
  const status = runBrowserCli(
    ['--aggregate', '--suite=classroom', '--media', 'record', '--head', '--verbose'],
    {
      env: {PATH: 'x'},
      log: line => logs.push(line),
      spawn: (suite, env, verbose) => {
        spawns.push({suite: suite.name, media: env.CLIPRESPONSE_MEDIA_MODE, headed: env.HEADED, verbose});
        return {status: 0};
      },
    }
  );
  assert.equal(status, 0);
  assert.deepEqual(spawns, [{suite: 'classroom', media: 'record', headed: '1', verbose: true}]);
  assert.ok(logs.some(line => line.includes('media=record')));
});

test('--media=camera requires local interactive headed mode, strips fake flags, and disables visual screenshots', () => {
  const tty = {stdinIsTTY: true, stdoutIsTTY: true};
  const headedEnv = buildChildEnv(
    parseBrowserCliArgs(['--aggregate', '--suite=classroom', '--media=camera', '--headed']),
    {PATH: 'x'},
    tty
  );
  assert.equal(headedEnv.CLIPRESPONSE_MEDIA_MODE, 'camera');
  assert.equal(headedEnv.HEADED, '1');
  assert.equal(headedEnv.CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS, '1');
  assert.deepEqual(mediaBrowserLaunchConfig(headedEnv), {
    mode: 'camera',
    launchArgs: [],
    contextPermissions: [],
    promptTimeoutMs: 60000,
    allowVisualScreenshots: false,
  });

  const debugEnv = buildChildEnv(
    parseBrowserCliArgs(['--aggregate', '--suite=classroom', '--media=camera', '--debug']),
    {PATH: 'x'},
    tty
  );
  assert.equal(debugEnv.PWDEBUG, '1');
  assert.equal(debugEnv.HEADED, '1');
  assert.equal(debugEnv.CLIPRESPONSE_MEDIA_MODE, 'camera');
});

test('--media=camera rejects headless, CI, cloud workspaces, non-TTY, and non-local targets with zero fallback', () => {
  const tty = {stdinIsTTY: true, stdoutIsTTY: true};
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera']), {PATH: 'x'}, tty),
    /requires a visible browser/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera', '--headless']), {PATH: 'x'}, tty),
    /requires a visible browser/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera', '--headed']), {CI: 'true'}, tty),
    /forbidden in CI/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera', '--headed']), {GITHUB_ACTIONS: 'true'}, tty),
    /forbidden in CI/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera', '--headed']), {CODESPACES: 'true'}, tty),
    /remote\/cloud workspace/
  );
  assert.throws(
    () => buildChildEnv(
      parseBrowserCliArgs(['--aggregate', '--media=camera', '--headed']),
      {PATH: 'x'},
      {stdinIsTTY: false, stdoutIsTTY: false}
    ),
    /interactive local terminal/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=camera', '--headed', '--target=staging']), {PATH: 'x'}, tty),
    /only supports --target=local/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate', '--media=record', '--target=prototype']), {PATH: 'x'}, tty),
    /only supports --target=local/
  );
  assert.throws(
    () => assertMediaModeAllowed({mode: 'camera', target: 'local', headless: true, env: {}, io: tty}),
    /requires a visible browser/
  );
});

test('invalid or conflicting --media options fail clearly instead of silently falling back', () => {
  assert.throws(() => parseMediaMode('webcam'), /Invalid --media value "webcam"/);
  assert.throws(() => parseBrowserCliArgs(['--aggregate', '--media=webcam']), /Invalid --media value "webcam"/);
  assert.throws(() => parseBrowserCliArgs(['--aggregate', '--media']), /Missing value for --media/);
  assert.throws(
    () => parseBrowserCliArgs(['--aggregate', '--media=record', '--media=camera']),
    /Conflicting --media options/
  );
  assert.throws(
    () => buildChildEnv(parseBrowserCliArgs(['--aggregate']), {CLIPRESPONSE_MEDIA_MODE: 'bogus'}),
    /Invalid --media value "bogus"/
  );
});

test('routine PR acceptance and package scripts do not invoke recording variants by default', () => {
  const prWorkflow = readFileSync('.github/workflows/pr-acceptance.yml', 'utf8');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(prWorkflow.includes('--media=record'), false);
  assert.equal(prWorkflow.includes('--media=camera'), false);
  assert.equal(prWorkflow.includes('CLIPRESPONSE_MEDIA_MODE'), false);
  for (const [name, command] of Object.entries(pkg.scripts)) {
    assert.equal(command.includes('--media=record'), false, 'package script ' + name + ' must not force --media=record');
    assert.equal(command.includes('--media=camera'), false, 'package script ' + name + ' must not force --media=camera');
  }
});
