import {execFileSync, spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync} from 'node:fs';

import {resolve} from 'node:path';
import {plan, argumentsFor, requiredJobs} from './preflight-plan.mjs';
import {replay} from './preflight-original.mjs';
import {originalCommands} from './original-test-integrity.mjs';
import {readClassifications} from './coverage/browser-only.mjs';
import {currentMode, verifyControls, changedSyntaxFiles, prototypeCommands} from './prototype-policy.mjs';
import {dependencies, dependencyKey} from './preflight-setup.mjs';
import {experimentalRef, buildReceipt, checkLocalGuards, formatReceiptBlock, sha256File} from './preflight-receipt.mjs';

const args = process.argv.slice(2);
const prototype = currentMode() === 'prototype';
const quick = args.includes('--quick');
const vpi = args.includes('--vpi');
const targets = args.filter(arg => arg !== '--quick' && arg !== '--vpi');
const [target = 'origin/main'] = targets;
if ((vpi && (quick || prototype)) || targets.length > 1 || target.startsWith('-') || (prototype && target !== 'origin/main') ||
    ((quick || vpi) && !prototype && (process.env.GITHUB_ACTIONS || process.env.GITHUB_EVENT_NAME || process.env.CI))) {
  console.error('Usage: npm run preflight -- [--quick|--vpi] [target-ref]');
  process.exit(2);
}

let base;
try {
  base = execFileSync('git', ['merge-base', 'HEAD', target], {encoding: 'utf8'}).trim();
} catch {
  console.error(`Cannot resolve a merge base with ${target}. Fetch the target and sufficient Git history.`);
  process.exit(2);
}

const directory = 'test-results/preflight';
mkdirSync(directory, {recursive: true});
console.log(`Preflight against ${target} (${base.slice(0, 12)})`);
const failures = [];
function check(name, command, parameters, cwd = process.cwd()) {
  const started = performance.now();
  const log = `${directory}/${name.replaceAll(':', '-')}.log`;
  const fd = openSync(log, 'w');
  let result;
  try {
    result = spawnSync(command, parameters, {cwd, stdio: ['ignore', fd, fd]});
  } finally {
    closeSync(fd);
  }
  if (result.status === 0) {
    console.log('PASS', name, Math.round(performance.now()-started) + ' ms');
    return true;
  }
  failures.push(name);
  console.error('FAIL', name, result.error?.message || result.signal || `exit ${result.status}`, log);
}

function run(name, ...parameters) {
  check(name, process.execPath, [process.env.npm_execpath, 'run', '--silent', name, '--', ...parameters]);
}

async function reduced() {
  const session = process.env.GITHUB_ACTIONS ? null : await import('./prototype-session.mjs');
  const candidate = session?.beginChecks();
  verifyControls();
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) throw Error('Install Node 22 and npm before running preflight.');
  if (major !== 22) console.warn('CI uses Node 22. Current runtime:', process.version);
  dependencies(true);
  const started = performance.now();
  for (const {name,command,args: parameters} of prototypeCommands(base, changedSyntaxFiles(base))) {
    check(name, command, parameters);
  }
  console.log('Prototype checks (excluding dependency setup): ' + Math.round(performance.now()-started) + ' ms');
  if (failures.length) process.exitCode = 1;
  else session?.recordPass(candidate);
}

function execute(groups, cwd, results) {
  for (const [job, commands] of groups) {
    const started = performance.now();
    let passed = true;
    for (const [index, command] of commands.entries()) {
      const label = command.replace(/^npm run |^node --test tests\/|^node scripts\/coverage\//, '').split(' ')[0];
      const name = [cwd ? 'original' : 'candidate', job, index + 1, label.replace(/[^a-zA-Z0-9_.-]/g, '-')].join('-');
      const parameters = argumentsFor(command, base);
      if (cwd && command === 'node scripts/coverage/browser-behaviors.mjs') parameters.push('--original-overlay');
      if (!check(name, process.execPath, parameters, cwd)) passed = false;
    }
    if (results) results[job] = {passed, durationMs: Math.round(performance.now() - started)};
  }
}

function setupStampMatches() {
  const stamp = 'node_modules/.preflight-lock';
  if (!existsSync(stamp)) return false;
  const expected = dependencyKey(
    readFileSync('package.json', 'utf8'),
    readFileSync('package-lock.json', 'utf8'),
    [process.version, process.platform, process.arch, 'full']
  );
  return readFileSync(stamp, 'utf8') === expected;
}

async function full() {
  const targetCommit = execFileSync('git', ['rev-parse', target + '^{commit}'], {encoding: 'utf8'}).trim();
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {encoding: 'utf8'}).trim());
  const guardErrors = checkLocalGuards({
    dirty,
    base,
    targetCommit,
    stampMatches: setupStampMatches(),
    depsPresent: existsSync('node_modules/eslint')
  });
  if (guardErrors.length) {
    for (const error of guardErrors) console.error('FAIL guard', error);
    failures.push('guards');
    return;
  }
  const {parse} = await import('yaml');
  const workflow = cwd => parse(readFileSync(resolve(cwd, '.github/workflows/pr-acceptance.yml'), 'utf8'));
  const source = workflow(process.cwd());
  const version = source.jobs.acceptance.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version'];
  if (process.versions.node.split('.')[0] !== version) {
    console.warn('Node version differs from CI. Use Node ' + version + ' for parity.');
  }
  try {
    readClassifications(process.cwd());
    console.log('PASS browser classifications');
  } catch (error) {
    failures.push('classifications');
    console.error(error.message, 'Review browser-only evidence with the owner. No hashes changed.');
  }
  if (vpi) {
    check('inventory', process.execPath, ['--test', 'tests/pr-test-inventory.test.js']);
    for (const tool of ['lint', 'architecture', ...source.jobs.static.strategy.matrix.tool]) {
      run('quality:' + tool, base);
    }
    check('red-green', process.execPath, ['scripts/red-green.mjs', base]);
    run('test:coverage', base);
    check('authoring-chromium', process.execPath, ['--test',
      'tests/functional-sync/browser/authoring-rich-text-video.test.js',
      'tests/functional-sync/browser/authoring-quizzes-cutover.test.js']);
    console.log('Focused VPI checks only. Run full preflight before pushing. No receipt emitted.');
    return;
  }
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  const report = spawnSync(process.execPath, ['scripts/preflight-plan.mjs', '--report', targetCommit, candidate],
    {encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit']});
  if (report.status === 0 && report.stdout) console.log(report.stdout.trimEnd());
  else console.warn('No PR validation report. Continuing full acceptance.');
  const results = {};
  const groups = plan(source, originalCommands);
  execute(groups, undefined, results);
  const originalStarted = performance.now();
  const failuresBeforeOriginal = failures.length;
  await replay(base, workflow, check, execute);
  results['original-tests'] = {
    passed: failures.length === failuresBeforeOriginal,
    durationMs: Math.round(performance.now() - originalStarted)
  };
  if (!failures.length) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
    if (experimentalRef(execFileSync('git', ['branch','--show-current'], {encoding:'utf8'}).trim())) {
      console.log('CI tooling branch. Hosted acceptance required. No receipt emitted.');
      return;
    }
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {encoding: 'utf8'}).trim();
    const receipt = buildReceipt({
      head,
      base,
      tree,
      lockHash: sha256File('package-lock.json'),
      workflowHash: sha256File('.github/workflows/pr-acceptance.yml'),
      checks: Object.fromEntries(requiredJobs(source).map(job => [job, results[job] || {passed: false, durationMs: 0}]))
    });
    const receiptPath = `${directory}/receipt.json`;
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
    console.log(`\nPreflight PASS (${Object.keys(receipt.checks).length} mandatory jobs). Receipt saved to ${receiptPath}:`);
    console.log(formatReceiptBlock(receipt));
  }
}

if (prototype) {
  await reduced();
} else {
  check('whitespace', 'git', ['diff', '--check', base, '--']);
  run('html:check');
  if (quick) {
    if (!existsSync('node_modules/eslint')) {
      console.error('Dependencies missing. Run npm run preflight:setup and retry. Preflight incomplete.');
      process.exit(2);
    }
    run('quality:lint', base);
    console.log('Quick preflight is edit-time feedback only; no PR receipt emitted.');
  } else {
    await full();
  }
}
if (failures.length) process.exitCode = 1;
