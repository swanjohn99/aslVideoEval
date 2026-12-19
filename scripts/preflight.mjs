import {execFileSync, spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, openSync, readFileSync} from 'node:fs';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const targets = args.filter(arg => arg !== '--quick');
const [target = 'origin/main'] = targets;
if (targets.length > 1 || target.startsWith('-')) {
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
function check(name, command, parameters) {
  const log = `${directory}/${name.replaceAll(':', '-')}.log`;
  const fd = openSync(log, 'w');
  let result;
  try {
    result = spawnSync(command, parameters, {stdio: ['ignore', fd, fd]});
  } finally {
    closeSync(fd);
  }
  if (result.status === 0) {
    console.log('PASS', name);
    return;
  }
  failures.push(name);
  console.error('FAIL', name, result.error?.message || result.signal || `exit ${result.status}`, log);
}

function run(name, ...parameters) {
  check(name, process.execPath, [process.env.npm_execpath, 'run', '--silent', name, '--', ...parameters]);
}

check('whitespace', 'git', ['diff', '--check', base, '--']);
run('html:check');
if (!existsSync('node_modules/eslint')) {
  console.error('Dependencies missing. Run npm ci and retry. Preflight incomplete.');
  process.exit(2);
}
const {scripts} = JSON.parse(readFileSync('package.json', 'utf8'));
for (const name of Object.keys(scripts)) {
  if (name.startsWith('quality:') && (!quick || name === 'quality:lint')) run(name, base);
}
if (!quick) {
  run('test:baseline');
  run('test:functional');
}
if (failures.length) process.exitCode = 1;
