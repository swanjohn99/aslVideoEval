import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ownFile = fileURLToPath(import.meta.url);
const evidencePath = /^tests\/red-green\/[a-z0-9][a-z0-9-]*\.json$/;
const proofPath = /^tests\/red-green\/[a-z0-9][a-z0-9-]*\.test\.js$/;
const harness = 'tests/red-green/harness.test.js';
const runtimeRoots = ['web', 'shared', 'cloudflare', 'migrations-personal', 'extension',
  'slide-recorder/src', 'slide-recorder/index.html', 'wrangler.jsonc'];
const excluded = [':(exclude,glob)**/*.test.*', ':(exclude,glob)**/*.spec.*',
  ':(exclude,glob)**/tests/**', ':(exclude)slide-recorder/src/test'];

function validText(value, max = 2000) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    value.length <= max && !/[\r\n]/.test(value);
}

export function planEvidence(runtimePaths, declarations, addedTests) {
  const remaining = new Set(runtimePaths);
  const undeclared = new Set(addedTests.filter(path => path !== harness));
  const plan = [];
  for (const [file, value] of declarations) {
    if (!evidencePath.test(file) || !value || typeof value !== 'object' ||
        !Array.isArray(value.paths) || !value.paths.length ||
        new Set(value.paths).size !== value.paths.length ||
        value.paths.some(path => !runtimePaths.includes(path)) || !validText(value.reason)) {
      throw Error('Invalid red-green declaration or runtime scope: ' + file);
    }
    if (value.kind === 'behavior') {
      if (Object.keys(value).sort().join(',') !== 'browser,kind,message,name,paths,reason' ||
          !validText(value.name, 200) || !validText(value.message, 200) ||
          !value.message.startsWith('RED-GREEN: ') || !['none', 'chromium'].includes(value.browser)) {
        throw Error('Invalid behavioral red-green declaration: ' + file);
      }
      const test = file.replace(/\.json$/, '.test.js');
      if (!undeclared.delete(test)) throw Error('Behavioral declaration requires a new regression test: ' + test);
      plan.push({...value, manifest: file, test});
    } else {
      if (!['refactor', 'performance', 'not-reproducible'].includes(value.kind) ||
          Object.keys(value).sort().join(',') !== 'kind,paths,reason') {
        throw Error('Invalid non-behavioral red-green declaration: ' + file);
      }
      plan.push({...value, manifest: file});
    }
    for (const path of value.paths) remaining.delete(path);
  }
  if (remaining.size) throw Error('Unaccounted runtime changes: ' + [...remaining].join(', '));
  if (undeclared.size) throw Error('Undeclared new red-green tests: ' + [...undeclared].join(', '));
  return plan;
}

// Node's built-in reporter API gives structured failure causes, unlike exit codes
// or textual TAP searches. Ignore test stdout/stderr; never treat it as evidence.
export default async function* reporter(source) {
  for await (const {type, data} of source) {
    if (type === 'test:fail' || type === 'test:pass') {
      const error = data.details?.error;
      yield JSON.stringify({type, name: data.name, nesting: data.nesting,
        code: error?.cause?.code, failureType: error?.failureType,
        message: error?.cause?.message, file: data.file}) + '\n';
    } else if (type === 'test:summary' && !data.file) {
      yield JSON.stringify({type: 'summary', success: data.success, counts: data.counts}) + '\n';
    }
  }
}

export function executeTest(cwd, test) {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=' + ownFile, test],
    {cwd, env, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024});
  let events;
  try { events = (run.stdout || '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch { events = []; }
  return {status: run.status, events, error: run.error?.message || run.signal,
    stderr: run.stderr, stdout: run.stdout, expectedFile: resolve(cwd, test)};
}

export function verifyRun(result, declaration, phase) {
  if (phase !== 'red' && phase !== 'green') throw Error('Unknown verification phase');
  const red = phase === 'red';
  const outcomes = result.events.filter(event => ['test:pass', 'test:fail'].includes(event.type));
  const summaries = result.events.filter(event => event.type === 'summary');
  const outcome = outcomes[0], summary = summaries[0], counts = summary?.counts;
  const validOutcome = outcome?.name === declaration.name && outcome?.nesting === 0 &&
    (!result.expectedFile || outcome.file === result.expectedFile) &&
    outcome.type === (red ? 'test:fail' : 'test:pass');
  const validCounts = counts?.tests === 1 && counts?.topLevel === 1 && counts?.suites === 0 &&
    counts?.passed === (red ? 0 : 1) && counts?.failed === (red ? 1 : 0) &&
    counts?.cancelled === 0 && counts?.skipped === 0 && counts?.todo === 0;
  const validRed = !red || (outcome?.code === 'ERR_ASSERTION' &&
    outcome?.failureType === 'testCodeFailure' &&
    (outcome?.message === declaration.message || outcome?.message?.startsWith(declaration.message + '\n')));
  if (result.error || result.status !== (red ? 1 : 0) || outcomes.length !== 1 ||
      summaries.length !== 1 || result.events.length !== 2 || !validOutcome || !validCounts ||
      summary?.success !== !red || !validRed) {
    throw Error(phase.toUpperCase() + ' verification failed for ' + declaration.name +
      ': ' + JSON.stringify({status: result.status, error: result.error, events: result.events,
        stderr: result.stderr?.slice(-3000), stdout: result.stdout?.slice(-3000)}));
  }
}

function gitText(repo, ...args) {
  return execFileSync('git', args, {cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024});
}

function changedPaths(repo, base, ...args) {
  return gitText(repo, 'diff', '--name-only', '--no-renames', '-z', ...args, base, 'HEAD', '--').split('\0').filter(Boolean);
}

function regularFile(repo, path) {
  if (!/^100644 blob [a-f0-9]{40}\t/.test(gitText(repo, '--literal-pathspecs', 'ls-tree', 'HEAD', '--', path))) {
    throw Error('Red-green evidence must be a regular committed file: ' + path);
  }
}

function readPlan(repo, base) {
  const runtimePaths = gitText(repo, 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD',
    '--', ...runtimeRoots, ...excluded).split('\0').filter(Boolean);
  const changed = changedPaths(repo, base);
  const added = new Set(changedPaths(repo, base, '--diff-filter=A'));
  const declarations = [];
  for (const file of changed.filter(path => path.startsWith('tests/red-green/') && path.endsWith('.json'))) {
    if (!added.has(file) || !evidencePath.test(file)) throw Error('Use a new uniquely named red-green declaration: ' + file);
    regularFile(repo, file);
    declarations.push([file, JSON.parse(gitText(repo, 'show', 'HEAD:' + file))]);
  }
  const newTests = [...added].filter(path => proofPath.test(path));
  const invalidTest = [...added].find(path => path.startsWith('tests/red-green/') &&
    /\.(?:test|spec)\.[^/]+$/.test(path) && !proofPath.test(path));
  if (invalidTest) throw Error('Unsupported regression proof path: ' + invalidTest);
  const plan = planEvidence(runtimePaths, declarations, newTests);
  for (const item of plan.filter(item => item.test)) regularFile(repo, item.test);
  return plan;
}

function command(cwd, program, args) {
  execFileSync(program, args, {cwd, stdio: 'inherit', timeout: 300000});
}

function prove(repo, base, plan) {
  const behavioral = plan.filter(item => item.test);
  if (!behavioral.length) return;
  const parent = mkdtempSync(join(tmpdir(), 'red-green-base-'));
  const old = join(parent, 'worktree');
  let attached = false;
  try {
    command(repo, 'git', ['worktree', 'add', '--detach', old, base]);
    attached = true;
    command(old, 'npm', ['ci']);
    if (behavioral.some(item => item.browser === 'chromium')) {
      for (const cwd of [repo, old]) command(cwd, 'npx', ['--no-install', 'playwright', 'install', '--with-deps', 'chromium']);
    }
    for (const item of behavioral) {
      const source = gitText(repo, 'show', 'HEAD:' + item.test);
      const target = join(old, item.test);
      mkdirSync(dirname(target), {recursive: true});
      writeFileSync(target, source);
      if (gitText(repo, 'diff', 'HEAD', '--', item.test)) throw Error('Candidate regression test changed after checkout: ' + item.test);
      verifyRun(executeTest(old, item.test), item, 'red');
      console.log('RED: expected assertion failed on base — ' + item.test);
      verifyRun(executeTest(repo, item.test), item, 'green');
      console.log('GREEN: identical test passed on candidate — ' + item.test);
    }
  } finally {
    if (attached) command(repo, 'git', ['worktree', 'remove', '--force', old]);
    rmSync(parent, {recursive: true, force: true});
  }
}

function main(base) {
  const repo = process.cwd();
  const sha = gitText(repo, 'rev-parse', '--verify', base + '^{commit}').trim();
  const candidate = gitText(repo, 'rev-parse', 'HEAD').trim();
  command(repo, 'git', ['merge-base', '--is-ancestor', sha, candidate]);
  const plan = readPlan(repo, sha);
  console.log(JSON.stringify({base: sha, candidate, declarations: plan}, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const evidence = JSON.stringify({base: sha, candidate, declarations: plan}, null, 2);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n## Red-green declarations (review non-behavioral reasons)\n<pre>' +
      evidence.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>\n');
  }
  prove(repo, sha, plan);
  console.log('Red-green gate passed; ' + plan.filter(item => item.test).length + ' behavioral proofs, ' +
    plan.filter(item => !item.test).length + ' declared non-behavioral cases.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw Error('Usage: red-green.mjs BASE');
  main(process.argv[2]);
}
