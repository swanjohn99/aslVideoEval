// Execute this file from the captured, reviewed main revision, before installing
// dependencies or executing anything from the candidate checkout.
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const sha = /^[a-f0-9]{40}$/;
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding:'utf8', maxBuffer:32*1024*1024}).trim();
const executableInputs = new Set(['web/lifecycle-contracts.js', 'shared/lifecycle-contracts.js', 'cloudflare/protected-release-assets.js']);

export function candidateData(path) {
  if (path === 'scripts/coverage/browser-only.json') return true;
  if (executableInputs.has(path) || path.split('/').some(part => part.startsWith('.')) ||
      /(?:^|\/)(?:package(?:-lock)?\.json|.*\.config\.[^/]+)$/.test(path)) return false;
  return /^(?:web\/|shared\/|cloudflare\/|slide-recorder\/src\/)/.test(path) ||
    /^migrations-personal\/[^/]+\.sql$/.test(path) || /^help-articles\/[^/]+\.md$/.test(path) ||
    path === 'slide-recorder/index.html' ||
    /^(?:docs\/|tests\/)/.test(path) || path === 'PROTOTYPE.md';
}

export function verifyDeploymentControls(cwd, baseline, candidate) {
  if (!sha.test(baseline) || !sha.test(candidate)) throw Error('Exact deployment SHAs required.');
  const paths = git(cwd, 'diff', '--name-only', '--no-renames', '-z', baseline, candidate).split('\0').filter(Boolean);
  const blocked = paths.filter(path => !candidateData(path));
  if (blocked.length) throw Error('Unapproved deployment executable input: ' + blocked.join(', '));
  const tree = git(cwd, 'ls-tree', '-rz', candidate).split('\0').filter(Boolean);
  if (tree.some(entry => !entry.startsWith('100644 ') && !entry.startsWith('100755 ')))
    throw Error('Deployment candidates cannot contain symlinks or submodules.');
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
