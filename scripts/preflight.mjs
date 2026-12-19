import {execFileSync, spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, openSync, readFileSync} from 'node:fs';

import {resolve} from 'node:path';
import {plan, argumentsFor} from './preflight-plan.mjs';
import {replay} from './preflight-original.mjs';
import {originalCommands} from './original-test-integrity.mjs';
import {readClassifications} from './coverage/browser-only.mjs';
import {currentMode, verifyControls, changedSyntaxFiles, prototypeCommands} from './prototype-policy.mjs';
import {dependencies} from './preflight-setup.mjs';

const args = process.argv.slice(2);
const prototype = currentMode() === 'prototype';
const quick = args.includes('--quick');
const targets = args.filter(arg => arg !== '--quick');
const [target = 'origin/main'] = targets;
if (targets.length > 1 || target.startsWith('-') || (prototype && target !== 'origin/main') ||
    (quick && !prototype && (process.env.GITHUB_ACTIONS || process.env.GITHUB_EVENT_NAME || process.env.CI))) {
  console.error('Usage: npm run preflight -- [--quick] [target-ref]');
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

function reduced() {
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
}

function execute(groups, cwd) {
  for (const [job, commands] of groups) {
    for (const [index, command] of commands.entries()) {
      const label = command.replace(/^npm run |^node --test tests\/|^node scripts\/coverage\//, '').split(' ')[0];
      const name = [cwd ? 'original' : 'candidate', job, index + 1, label.replace(/[^a-zA-Z0-9_.-]/g, '-')].join('-');
      const parameters = argumentsFor(command, base);
      if (cwd && command === 'node scripts/coverage/browser-behaviors.mjs') parameters.push('--original-overlay');
      check(name, process.execPath, parameters, cwd);
    }
  }
}

async function full() {
  const {parse} = await import('yaml');
  const workflow = cwd => parse(readFileSync(resolve(cwd, '.github/workflows/pr-acceptance.yml'), 'utf8'));
  const source = workflow(process.cwd());
  const version = source.jobs.acceptance.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version'];
  if (process.versions.node.split('.')[0] !== version) {
    console.warn('Node version differs from CI. Use Node ' + version + ' for parity.');
  }
  if (execFileSync('git', ['rev-parse', target + '^{commit}'], {encoding: 'utf8'}).trim() !== base) {
    console.error('Target has advanced. Update the branch before relying on preflight.');
    failures.push('base');
  }
  try {
    readClassifications(process.cwd());
    console.log('PASS browser classifications');
  } catch (error) {
    failures.push('classifications');
    console.error(error.message, 'Review browser-only evidence with the owner. No hashes changed.');
  }
  const groups = plan(source, originalCommands);
  execute(groups);
  const changes = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {encoding: 'utf8'});
  if (changes) {
    console.error('Original tests require a clean committed candidate. Commit intended changes and retry.');
    failures.push('original');
    return;
  }
  await replay(base, workflow, check, execute);
}

if (prototype) {
  reduced();
} else {
  check('whitespace', 'git', ['diff', '--check', base, '--']);
  run('html:check');
  if (!existsSync('node_modules/eslint')) {
    console.error('Dependencies missing. Run npm run preflight:setup and retry. Preflight incomplete.');
    process.exit(2);
  }
  if (quick) run('quality:lint', base);
  else await full();
}
if (failures.length) process.exitCode = 1;
