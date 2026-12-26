import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {formatStatus} from './browser-test-output.mjs';
import {assertMediaModeAllowed, parseMediaMode, resolveMediaMode} from './browser-media-mode.mjs';
import browserLaunch from './browser-launch.cjs';

const {isHeadless, getSlowMo} = browserLaunch;

export const VALID_TARGETS = Object.freeze(['local', 'staging', 'prototype']);

export const SUITES = Object.freeze([
  Object.freeze({
    name: 'classroom',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/classroom-lifecycle-browser.test.js', 'tests/classroom-functional-browser.test.js']),
    description: 'Isolated classroom lifecycle and functional Studio flows',
  }),
  Object.freeze({
    name: 'accessibility',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/quality-accessibility.test.js']),
    description: 'Isolated axe-core accessibility checks',
  }),
  Object.freeze({
    name: 'library-shared',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/shared-library-browser.test.js']),
    description: 'Shared instructional Library manager and picker interactions',
  }),
  Object.freeze({
    name: 'library-teaching',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/teaching-library-browser.test.js']),
    description: 'Teacher Response Library browser interactions',
  }),
  Object.freeze({
    name: 'studio-tab',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/studio-tab-browser.test.js']),
    description: 'Single-tab Studio ownership and handoff coordination',
  }),
  Object.freeze({
    name: 'studio-tabs',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/studio-tabs-browser.test.js']),
    description: 'Studio Lesson/Assignment tabs and sidebar layout',
  }),
  Object.freeze({
    name: 'instructional-workspace',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/instructional-workspace-browser.test.js']),
    description: 'Multi-tab Classes and Library workspace ownership',
  }),
  Object.freeze({
    name: 'sync',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/functional-sync/browser/*.test.js']),
    description: 'Offline IndexedDB recovery and sync retries',
  }),
  Object.freeze({
    name: 'media',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/media-functional/*.test.js']),
    description: 'Synthetic media recording, decoding and cleanup',
  }),
  Object.freeze({
    name: 'classes-editors',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/classes-offline-navigation-browser.test.js', 'tests/classes-editor-html-browser.test.js']),
    description: 'Classes reload recovery and HTML editor safeguards',
  }),
  Object.freeze({
    name: 'module-journeys',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/module-journeys-browser.test.js']),
    description: 'Cross-timezone student and teacher module journeys',
  }),
  Object.freeze({
    name: 'prototype-ui',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze([
      'tests/prototype-banner-browser.test.js',
      'tests/prototype-login-artifact-browser.test.js',
      'tests/prototype-login-journey-browser.test.js',
    ]),
    description: 'Isolated prototype banner, offline artifact and sign-in flow',
  }),
  Object.freeze({
    name: 'workers-attachments',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze([
      'tests/media-fingerprint-runtime.test.js',
      'tests/image-optimization-worker.test.js',
      'tests/image-attachment-integration.test.js',
      'tests/attachment-failure-policy.test.js',
    ]),
    description: 'Fingerprint parity and attachment worker integration',
  }),
  Object.freeze({
    name: 'captions',
    targets: Object.freeze(['local']),
    runner: 'script',
    args: Object.freeze(['scripts/test-caption-layout.cjs']),
    description: 'Caption wrapping and bounds across viewport sizes',
  }),
  Object.freeze({
    name: 'recorder-e2e',
    targets: Object.freeze(['local']),
    runner: 'npm',
    args: Object.freeze(['run', 'test:e2e', '--prefix', 'slide-recorder']),
    description: 'Slide Recorder Playwright end-to-end suite',
  }),
  Object.freeze({
    name: 'red-green',
    targets: Object.freeze(['local']),
    runner: 'node-test',
    files: Object.freeze(['tests/red-green/*.test.js']),
    description: 'Accumulated regression proof suite',
  }),
  Object.freeze({
    name: 'staging-roles',
    targets: Object.freeze(['staging']),
    runner: 'script',
    args: Object.freeze(['--import', './scripts/staging-test-keychain.mjs', 'tests/classes-data/manual/staging-roles.mjs']),
    description: 'Non-destructive staging teacher/student session smoke check (excludes destructive staging-stress)',
  }),
  Object.freeze({
    name: 'prototype-roles',
    targets: Object.freeze(['prototype']),
    runner: 'script',
    args: Object.freeze(['tests/classes-data/manual/prototype-roles.mjs']),
    description: 'Non-destructive deployed prototype teacher/student session smoke check',
  }),
]);

function parseSlowMo(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error('Invalid --slow-mo value "' + raw + '". Expected a non-negative integer in milliseconds.');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error('Invalid --slow-mo value "' + raw + '". Expected a safe non-negative integer in milliseconds.');
  }
  return value;
}

function parseTarget(raw) {
  if (!VALID_TARGETS.includes(raw)) {
    throw new Error('Invalid --target value "' + raw + '". Expected one of: ' + VALID_TARGETS.join(', ') + '.');
  }
  return raw;
}

function consumeOptionValue(argv, index, inlineValue, flagName) {
  if (inlineValue !== undefined) return {value: inlineValue, nextIndex: index};
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new Error('Missing value for ' + flagName + '.');
  }
  return {value: next, nextIndex: index + 1};
}

function collectNodeTestFiles(argv, startIndex) {
  const files = [];
  let index = startIndex;
  while (index < argv.length && !argv[index].startsWith('-')) {
    files.push(argv[index]);
    index++;
  }
  if (!files.length) throw new Error('Expected one or more test files after --node-test.');
  return {files, nextIndex: index - 1};
}

function splitOption(arg) {
  const eq = arg.indexOf('=');
  return eq === -1 ? {flag: arg, value: undefined} : {flag: arg.slice(0, eq), value: arg.slice(eq + 1)};
}

function assertNoConflict(parsed) {
  if (parsed.headed === false && parsed.debug) {
    throw new Error('--headless cannot be combined with --debug (Playwright Inspector requires a visible browser).');
  }
  const modes = [parsed.aggregate, parsed.nodeTestFiles.length > 0, parsed.script !== null].filter(Boolean).length;
  if (modes !== 1) {
    throw new Error('Specify exactly one runner mode: --aggregate, --node-test <files...>, or --script <path>.');
  }
  if (parsed.continueOnFailure && (!parsed.aggregate || parsed.target !== 'local')) {
    throw new Error('--continue-on-failure requires a local aggregate run (npm run test:browser).');
  }
  if (parsed.aggregate === false && parsed.suites.length > 0) {
    throw new Error('--suite can only be used with --aggregate (npm run test:browser).');
  }
}

function applyFlagOption(parsed, argv, index) {
  const {flag, value} = splitOption(argv[index]);
  if (flag === '--head' || flag === '--headed') {
    if (value !== undefined) throw new Error(flag + ' does not accept a value.');
    if (parsed.headed === false) throw new Error('--headed cannot be combined with --headless.');
    parsed.headed = true;
    return index;
  }
  if (flag === '--continue-on-failure') {
    if (value !== undefined) throw new Error('--continue-on-failure does not accept a value.');
    parsed.continueOnFailure = true;
    return index;
  }
  if (flag === '--verbose') {
    if (value !== undefined) throw new Error('--verbose does not accept a value.');
    parsed.verbose = true;
    return index;
  }
  if (flag === '--headless') {
    if (value !== undefined) throw new Error('--headless does not accept a value.');
    if (parsed.headed === true) throw new Error('--headed cannot be combined with --headless.');
    parsed.headed = false;
    return index;
  }
  if (flag === '--debug') {
    if (value !== undefined) throw new Error('--debug does not accept a value.');
    parsed.debug = true;
    return index;
  }
  if (flag === '--list') {
    if (value !== undefined) throw new Error('--list does not accept a value.');
    parsed.list = true;
    return index;
  }
  if (flag === '--aggregate') {
    if (value !== undefined) throw new Error('--aggregate does not accept a value.');
    parsed.aggregate = true;
    return index;
  }
  if (flag === '--slow-mo') {
    const consumed = consumeOptionValue(argv, index, value, '--slow-mo');
    parsed.slowMo = parseSlowMo(consumed.value);
    return consumed.nextIndex;
  }
  if (flag === '--target') {
    const consumed = consumeOptionValue(argv, index, value, '--target');
    parsed.target = parseTarget(consumed.value);
    return consumed.nextIndex;
  }
  if (flag === '--media') {
    const consumed = consumeOptionValue(argv, index, value, '--media');
    const mode = parseMediaMode(consumed.value);
    if (parsed.media !== undefined && parsed.media !== mode) {
      throw new Error('Conflicting --media options: --media=' + parsed.media + ' and --media=' + mode + '.');
    }
    parsed.media = mode;
    return consumed.nextIndex;
  }
  if (flag === '--suite') {
    const consumed = consumeOptionValue(argv, index, value, '--suite');
    const names = consumed.value.split(',').map(item => item.trim()).filter(Boolean);
    if (!names.length) throw new Error('Missing suite name for --suite.');
    parsed.suites.push(...names);
    return consumed.nextIndex;
  }
  if (flag === '--script') {
    const consumed = consumeOptionValue(argv, index, value, '--script');
    parsed.script = consumed.value;
    return consumed.nextIndex;
  }
  if (flag === '--node-test') {
    if (value !== undefined) throw new Error('--node-test expects space-separated test paths.');
    const collected = collectNodeTestFiles(argv, index + 1);
    parsed.nodeTestFiles.push(...collected.files);
    return collected.nextIndex;
  }
  throw new Error('Unknown browser runner option: ' + argv[index]);
}

export function parseBrowserCliArgs(argv = process.argv.slice(2)) {
  const parsed = {
    aggregate: false,
    nodeTestFiles: [],
    script: null,
    headed: null,
    debug: false,
    slowMo: null,
    target: 'local',
    suites: [],
    list: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--') continue;
    index = applyFlagOption(parsed, argv, index);
  }
  assertNoConflict(parsed);
  return parsed;
}

export function buildChildEnv(parsed, baseEnv = process.env, io) {
  const env = {...baseEnv};
  if (parsed.verbose) env.ASL_BROWSER_VERBOSE = '1';
  if (parsed.debug) {
    env.PWDEBUG = '1';
    env.HEADED = '1';
  } else if (parsed.headed === true) {
    env.HEADED = '1';
  } else if (parsed.headed === false) {
    env.HEADED = '0';
    if (env.PWDEBUG === '1') env.PWDEBUG = '0';
  } else {
    // Fail fast on invalid inherited visibility settings before spawning anything.
    isHeadless(env);
  }
  if (parsed.slowMo !== null) {
    env.BROWSER_SLOW_MO = String(parsed.slowMo);
  } else {
    getSlowMo(env);
  }
  env.CLIPRESPONSE_BROWSER_TARGET = parsed.target;
  const mediaMode = parsed.media ?? resolveMediaMode(env);
  assertMediaModeAllowed({mode: mediaMode, target: parsed.target, headless: isHeadless(env), env, io});
  if (parsed.media !== undefined || env.CLIPRESPONSE_MEDIA_MODE !== undefined) {
    env.CLIPRESPONSE_MEDIA_MODE = mediaMode;
  }
  if (mediaMode === 'camera') {
    env.CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS = '1';
  }
  return env;
}

function suiteCommandSummary(suite) {
  if (suite.runner === 'node-test') return 'node --test ' + suite.files.join(' ');
  if (suite.runner === 'script') return 'node ' + suite.args.join(' ');
  return 'npm ' + suite.args.join(' ');
}

export function resolveSuitePlan(parsed) {
  if (!parsed.aggregate) {
    if (parsed.target !== 'local') {
      throw new Error('This browser suite only supports --target=local and cannot run against --target=' + parsed.target + '.');
    }
    const suite = parsed.nodeTestFiles.length > 0
      ? {name: 'custom', targets: ['local'], runner: 'node-test', files: parsed.nodeTestFiles, description: 'Selected node --test suite'}
      : {name: 'custom', targets: ['local'], runner: 'script', args: [parsed.script], description: 'Selected script suite'};
    return [suite];
  }
  const available = SUITES.filter(suite => suite.targets.includes(parsed.target));
  if (!parsed.suites.length) {
    if (!available.length) throw new Error('No browser suites configured for --target=' + parsed.target + '.');
    return available;
  }
  const selected = [];
  const seen = new Set();
  for (const name of parsed.suites) {
    const match = SUITES.find(suite => suite.name === name);
    if (!match) {
      throw new Error('Unknown browser suite "' + name + '". Available for ' + parsed.target + ': ' + available.map(s => s.name).join(', ') + '.');
    }
    if (!match.targets.includes(parsed.target)) {
      throw new Error('Suite "' + name + '" supports target(s) [' + match.targets.join(', ') + '] and cannot run against --target=' + parsed.target + '.');
    }
    if (!seen.has(match.name)) {
      seen.add(match.name);
      selected.push(match);
    }
  }
  if (!selected.length) throw new Error('No browser suites matched for --target=' + parsed.target + '.');
  return selected;
}

export function formatSuiteList(target, plan) {
  const lines = ['Target: ' + target + ' (' + plan.length + ' suite' + (plan.length === 1 ? '' : 's') + ')'];
  for (const suite of plan) {
    lines.push('  - ' + suite.name + ': ' + suite.description + ' [' + suiteCommandSummary(suite) + ']');
  }
  return lines.join('\n');
}

function defaultSpawn(suite, env, verbose) {
  const childEnv = {...env};
  if (suite.runner === 'node-test') {
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_V8_COVERAGE;
    const reporter = new URL('./browser-node-reporter.mjs', import.meta.url).href;
    const testArgs = verbose ? ['--test', '--test-reporter=' + reporter] : ['--test'];
    return spawnSync(process.execPath, [...testArgs, ...suite.files], {stdio: 'inherit', env: childEnv});
  }
  if (suite.runner === 'script') {
    return spawnSync(process.execPath, [...suite.args], {stdio: 'inherit', env: childEnv});
  }
  if (suite.runner !== 'npm') throw new Error('Unknown browser suite runner: ' + suite.runner);
  if (verbose) {
    // Playwright's list reporter appends lines when terminal cursor updates are disabled.
    childEnv.PLAYWRIGHT_FORCE_TTY = '0';
    if (process.stdout.hasColors?.() && childEnv.FORCE_COLOR === undefined) childEnv.FORCE_COLOR = '1';
  }
  if (childEnv.npm_execpath) {
    return spawnSync(process.execPath, [childEnv.npm_execpath, ...suite.args], {stdio: 'inherit', env: childEnv});
  }
  return spawnSync('npm', [...suite.args], {stdio: 'inherit', env: childEnv, shell: process.platform === 'win32'});
}

export function runBrowserCli(argv = process.argv.slice(2), deps = {}) {
  const baseEnv = deps.env ?? process.env;
  const log = deps.log ?? (message => console.log(message));
  const spawn = deps.spawn ?? defaultSpawn;
  const parsed = parseBrowserCliArgs(argv);
  const plan = resolveSuitePlan(parsed);
  if (parsed.list) {
    log(formatSuiteList(parsed.target, plan));
    return 0;
  }
  const env = buildChildEnv(parsed, baseEnv, deps.io);
  const mediaLabel = parsed.media ? ', media=' + parsed.media : '';
  let firstFailure = 0;
  let failures = 0;
  for (const [index, suite] of plan.entries()) {
    const started = performance.now();
    if (parsed.verbose) {
      log(formatStatus('START', '[' + (index + 1) + '/' + plan.length + '] ' + suite.name + ' (target=' + parsed.target + mediaLabel + ')'));
    } else if (parsed.aggregate) {
      log('Running browser suite "' + suite.name + '" (target=' + parsed.target + mediaLabel + ')...');
    }
    const result = spawn(suite, env, parsed.verbose);
    const interrupted = result.error || result.signal || result.status == null;
    const failed = Boolean(interrupted) || result.status !== 0;
    if (failed) {
      failures++;
      firstFailure ||= result.status || 1;
    }
    const stop = interrupted || (failed && !parsed.continueOnFailure);
    if (parsed.verbose || parsed.continueOnFailure) {
      const exit = result.error?.message ?? result.signal ?? ('exit ' + (result.status ?? 1));
      const description = suite.name + (failed ? ' (' + exit + ')' : '');
      log(formatStatus(failed ? 'FAIL' : 'PASS', description, performance.now() - started));
      if (stop || index + 1 === plan.length) {
        log('Browser suites: ' + (index + 1 - failures) + ' passed, ' + failures +
          ' failed, ' + (plan.length - index - 1) + ' not run.');
      }
    }
    if (result.error) throw result.error;
    if (stop) break;
  }
  return firstFailure;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runBrowserCli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
