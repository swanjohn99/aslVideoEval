// Execute this file from the captured, reviewed main revision, before installing
// dependencies or executing anything from the candidate checkout.
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const sha = /^[a-f0-9]{40}$/;
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding:'utf8', maxBuffer:32*1024*1024}).trim();
const executableInputs = new Set(['web/lifecycle-contracts.js', 'shared/lifecycle-contracts.js', 'cloudflare/protected-release-assets.js']);

const rootDocumentation = new Set(['PROTOTYPE.md', 'CODEMAP.md', 'README.md', 'HOSTED.md', 'R2.md']);

function rejection(path, before = '100644', after = '100644') {
  if (path.split('/').includes('AGENTS.md')) return 'agent instructions require review';
  if (executableInputs.has(path)) return 'reviewed executable input';
  if (path.split('/').some(part => part.startsWith('.'))) return 'hidden or workflow path requires review';
  if (/(?:^|\/)(?:package(?:-lock)?\.json|.*\.config\.[^/]+)$/.test(path))
    return 'package or configuration file requires review';

  if (rootDocumentation.has(path) || path.startsWith('docs/') || /^help-articles\/[^/]+\.md$/.test(path)) {
    if (![before, after].every(mode => mode === '100644' || mode === '000000'))
      return 'documentation must be a regular non-executable file (100644)';
    return null;
  }
  if (/^(?:web\/|shared\/|cloudflare\/|slide-recorder\/src\/|tests\/)/.test(path) ||
      /^migrations-personal\/[^/]+\.sql$/.test(path) || path === 'slide-recorder/index.html') return null;
  return 'outside the candidate path allowlist';
}

export function candidateData(path) {
  return rejection(path) === null;
}

function changedInputs(cwd, baseline, candidate) {
  // Treat renames as a deletion and an addition so both paths are evaluated.
  const records = git(cwd, 'diff', '--raw', '-z', '--no-renames', '--no-ext-diff',
    '--ignore-submodules=none', baseline, candidate, '--').split('\0');
  if (records.pop() !== '' || records.length % 2) throw Error('Incomplete deployment input diff.');
  const blocked = [];
  for (let i = 0; i < records.length; i += 2) {
    const modes = /^:(\d{6}) (\d{6}) [a-f0-9]+ [a-f0-9]+ [ADMT]$/.exec(records[i]);
    const path = records[i + 1];
    if (!modes || !path) throw Error('Invalid deployment input diff entry.');
    const reason = rejection(path, modes[1], modes[2]);
    if (reason) blocked.push(JSON.stringify(path) + ': ' + reason);
  }
  return blocked;
}

export function verifyDeploymentControls(cwd, baseline, candidate) {
  if (!sha.test(baseline) || !sha.test(candidate)) throw Error('Exact deployment SHAs required.');
  const blocked = changedInputs(cwd, baseline, candidate);
  const tree = git(cwd, 'ls-tree', '-rz', candidate).split('\0').filter(Boolean);
  const special = tree.filter(entry => !entry.startsWith('100644 ') && !entry.startsWith('100755 '));
  if (special.length) {
    const paths = special.map(entry => JSON.stringify(entry.slice(entry.indexOf('\t') + 1)));
    throw Error('Deployment candidates cannot contain symlinks or submodules: ' + paths.join(', '));
  }
  if (blocked.length) throw Error('Unapproved deployment inputs:\n' + blocked.join('\n'));
  if (git(cwd, 'status', '--porcelain', '--untracked-files=all')) throw Error('Deployment checkout must be clean.');
  return {baseline, candidate};
}

export function selectPrototype(event, eventName, repository, current) {
  if (!sha.test(current)) throw Error('Prototype branch is missing.');
  if (eventName === 'workflow_dispatch') {
    if (!['main','refs/heads/main'].includes(event.ref)) throw Error('Retry must run the main-owned workflow.');
    if (event.inputs?.expected_sha && event.inputs.expected_sha !== current)
      throw Error('Prototype moved after the owner cycle; refusing a different source SHA.');
    return current;
  }
  const run = event.workflow_run;
  if (eventName !== 'workflow_run' || run?.event !== 'push' || run.head_branch !== 'prototype' ||
      run.head_repository?.full_name !== repository || run.head_sha !== current)
    throw Error('Stale or foreign prototype deployment request.');
  return current;
}

export function requireMainEnvironment(environment, policy, branches) {
  if (!['prototype','staging','production'].includes(environment) ||
      policy?.protected_branches !== false || policy?.custom_branch_policies !== true ||
      branches.length !== 1 || branches[0].name !== 'main' || branches[0].type !== 'branch')
    throw Error('Deployment credentials require an environment restricted exclusively to the main branch.');
}

export async function github(endpoint, options = {}, env = process.env) {
  const response = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + (endpoint ? '/' + endpoint : ''), {
    ...options, headers:{Authorization:'Bearer ' + env.GH_TOKEN, Accept:'application/vnd.github+json',
      'Content-Type':'application/json', ...options.headers}, signal:AbortSignal.timeout(20000)
  });
  if (!response.ok) throw Error('GitHub deployment coordination failed: ' + response.status + ' ' + endpoint);
  return response.status === 204 ? null : response.json();
}

export async function verifyEnvironment(environment) {
  const settings = await github('environments/' + environment);
  const branches = await github('environments/' + environment + '/deployment-branch-policies');
  requireMainEnvironment(environment, settings.deployment_branch_policy, branches.branch_policies);
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'verify' && args.length === 2) verifyDeploymentControls(process.cwd(), ...args);
  else if (mode === 'environment' && args.length === 1) await verifyEnvironment(args[0]);
  else if (mode === 'select' && args.length === 0) {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const branch = await github('git/ref/heads/prototype');
    const candidate = selectPrototype(event, process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REPOSITORY, branch.object.sha);
    appendFileSync(process.env.GITHUB_OUTPUT, 'candidate=' + candidate + '\nbaseline=' + git(process.cwd(), 'rev-parse', 'HEAD') + '\n');
  } else if (mode === 'current' && args.length === 1 && sha.test(args[0])) {
    if ((await github('git/ref/heads/prototype')).object.sha !== args[0]) throw Error('Stale prototype candidate; no further rollout is allowed.');
  } else throw Error('Usage: deployment-policy.mjs verify <baseline> <candidate> | environment <name> | select | current <sha>');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
