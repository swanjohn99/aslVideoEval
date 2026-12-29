import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

// Interpret a small set of CI commands as argv. Never evaluate workflow shell text.
export function argumentsFor(command, base) {
  const npm = /^npm run ((?:test|quality|check|build):[\w:-]+)( -- "\$BASE")?$/.exec(command);
  if (npm) return [process.env.npm_execpath, 'run', '--silent', npm[1], ...(npm[2] ? ['--', base] : [])];
  if (command === 'node scripts/red-green.mjs "$BASE"') return ['scripts/red-green.mjs', base];
  if (command === 'node scripts/coverage/browser-behaviors.mjs' ||
      /^node --test( tests\/[\w./*-]+\.test\.[cm]?js)+$/.test(command)) {
    return command.split(' ').slice(1);
  }
  throw Error('Unsupported preflight command: ' + command);
}

export function requiredJobs(workflow) {
  return workflow.jobs.gate.needs.filter(name => name !== 'verify-preflight');
}

function steps(job) {
  return job.steps.flatMap(({run}) => {
    if (!run || run === 'npm ci' || run.startsWith('cat ') && run.endsWith('>> "$GITHUB_STEP_SUMMARY"')) return [];
    if (run === 'npm run "quality:$TOOL" -- "$BASE" > "$RUNNER_TEMP/quality-report.log" 2>&1') {
      return job.strategy.matrix.tool.map(tool => `npm run quality:${tool} -- "$BASE"`);
    }
    return run.split(' && ');
  });
}

export function originalPlan(workflow, originalCommands) {
  const result = new Map();
  for (const suite of workflow.jobs['original-tests'].strategy.matrix.suite) {
    const commands = originalCommands(workflow, suite);
    result.set(suite, commands.filter(run => !run.startsWith('npx playwright install --with-deps ')));
  }
  return result;
}

export function plan(workflow, originalCommands) {
  const {jobs} = workflow;
  const result = originalPlan(workflow, originalCommands);
  for (const name of requiredJobs(workflow)) {
    if (result.has(name) || name === 'original-tests') continue;
    if (name === 'red-green') {
      result.set(name, ['node scripts/red-green.mjs "$BASE"']);
      continue;
    }
    if (!['lint-architecture', 'static', 'fixtures', 'coverage', 'mutation', 'build'].includes(name)) {
      throw Error('Unmapped mandatory job: ' + name);
    }
    result.set(name, steps(jobs[name]));
  }
  for (const commands of result.values()) {
    for (const command of commands) argumentsFor(command, 'BASE');
  }
  return result;
}

function obligations({path, before, after}) {
  const unsafe = [before, after].some(mode => mode !== '000000' && mode !== '100644');
  const checks = [];
  let reason = 'outside content allowlist';
  if (path === 'README.md') {
    checks.push('docs');
    reason = 'allowlisted prose';
  } else if (/^help-articles\/[^./][^/]*\.md$/.test(path)) {
    checks.push('help');
    reason = 'Help source';
  } else if (path === 'web/help-content.json') {
    checks.push('full', 'help');
    reason = 'generated Help bundle requires freshness verification';
  }
  if (!checks.length || unsafe) checks.push('full');
  if (unsafe) reason += ', non-regular or executable mode';
  return {reason, checks: [...new Set(checks)].sort()};
}

export function classifyPaths(entries) {
  const paths = entries.map(entry => ({...entry, ...obligations(entry)}));
  paths.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return {checks: [...new Set(paths.flatMap(entry => entry.checks))].sort(), paths};
}

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024
  });
}

function changedEntries(mergeBase, head) {
  const raw = git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff',
    '--ignore-submodules=none', mergeBase, head, '--');
  const records = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(raw).split('\0');
  if (records.pop() !== '' || records.length % 2) throw Error('Incomplete diff');
  const entries = [];
  for (let i = 0; i < records.length; i += 2) {
    const fields = /^:(\d{6}) (\d{6}) [a-f0-9]+ [a-f0-9]+ ([ADMT])$/.exec(records[i]);
    const path = records[i + 1];
    if (!fields || !path) throw Error('Invalid Git record');
    const [, before, after, status] = fields;
    entries.push({path, before, after, status});
  }
  return entries;
}

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function validationPlan(base, head) {
  const mergeBase = git('merge-base', '--all', base, head).toString().trim();
  if (!commitId.test(mergeBase)) throw Error('Expected one merge base');
  return {base, head, mergeBase, ...classifyPaths(changedEntries(mergeBase, head))};
}

// Keep this module self-contained. Only the target revision supplies classification rules.
async function reportValidation(base, head, validate) {
  if (!commitId.test(base) || !commitId.test(head)) throw Error('Expected commit IDs');
  const path = 'scripts/preflight-plan.mjs';
  const entry = git('ls-tree', base, '--', path).toString();
  if (!entry.startsWith('100644 blob ')) throw Error('Missing base planner');
  const source = git('show', base + ':' + path);
  const policy = await import('data:text/javascript;base64,' + source.toString('base64'));
  const report = policy.validationPlan(base, head);
  console.error('PR validation (%s): %d paths, %s', validate ? 'content checks' : 'report only', report.paths.length,
    report.checks.join(', ') || 'no changes');
  console.log(JSON.stringify(report));
  return report;
}

if (['--report', '--check-content'].includes(process.argv[2]) && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const validate = process.argv[2] === '--check-content';
    const report = await reportValidation(process.argv[3], process.argv[4], validate);
    if (validate) (await import('./pr-content.mjs')).checkContent(report);
  } catch (error) {
    console.error('PR validation unavailable or failed:', error.stdout || error.message);
    process.exitCode = 1;
  }
}
