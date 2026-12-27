import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {selectMode} from './prototype-policy.mjs';
import {dependencyKey} from './preflight-setup.mjs';

const sha = /^[0-9a-f]{40}$/;
const git = (...args) => {
  const result = spawnSync('git',args,{encoding:'utf8'});
  return result.status === 0 ? result.stdout.trim() : null;
};

export function eventBase(env,event,head) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_SHA !== head || !sha.test(head)) return null;
  const pr = event?.pull_request;
  const group = event?.merge_group;
  if (env.GITHUB_EVENT_NAME === 'pull_request' && sha.test(pr?.base?.sha) &&
      [pr.head?.sha,pr.merge_commit_sha].includes(head)) return pr.base.sha;
  if (env.GITHUB_EVENT_NAME === 'merge_group' && group?.head_sha === head &&
      sha.test(group.base_sha)) return group.base_sha;
  return null;
}

function route({branch,env,event,head,registered,mode}) {
  if (selectMode({branch,env,event,head}) === 'prototype') return 'prototype';
  if (env.CI || env.GITHUB_ACTIONS || env.GITHUB_EVENT_NAME || env.GITHUB_REF || env.GITHUB_EVENT_PATH) return 'full';
  if (branch === 'ci-prototype' || (registered && branch.startsWith('ci-proto/'))) return 'tooling';
  if (registered && branch.startsWith('proto/')) return 'ticket';
  return mode || 'full';
}

export function buildPlan(context) {
  const {branch,upstream,base,head,dirty,current,node,npm,dependencies,stamp,mode,env,classification} = context;
  const scope = route(context);
  const browser = ['full','vpi'].includes(scope);
  const failures = [];
  if (!sha.test(base) || !sha.test(head) || dirty === null) failures.push('Missing Git revision or checkout status');
  if (node !== 22 || !npm) failures.push('Use Node 22 and npm');
  if (mode && mode !== scope) failures.push('Focused mode unavailable in this context');
  if (browser && !current) failures.push('Update the checkout to include the target revision');
  if (browser && dirty) failures.push('Commit intended changes before validation');
  if (['tooling','quick'].includes(scope) && !dependencies) failures.push('Install locked dependencies with npm ci --include=dev --ignore-scripts');
  const commands = {
    full:['preflight:setup','preflight -- '+base],
    vpi:['preflight:setup','preflight -- --vpi '+base],
    quick:['preflight -- --quick'], prototype:['preflight'], ticket:['prototype:check'], tooling:['ci:check']
  }[scope];
  const reason = {
    full:'Default production checks. Classification is advisory.',
    vpi:'Focused integration feedback', quick:'Edit-time feedback',
    prototype:'Prototype policy matched', ticket:'Registered prototype ticket', tooling:'Local CI tooling checkout'
  }[scope];
  return {scope,reason,branch,upstream,event:env.GITHUB_EVENT_NAME || 'local',base,head,dirty,current,
    capabilities:{node,npm,dependencies,stamp,browser:browser ? 'launch checked by preflight:setup' : 'not required'},
    classification,commands,failures,status:'planned',outstanding:['PR acceptance for the exact candidate and current base']};
}

export function executePlan(plan,run) {
  if (plan.failures.length) return {...plan,status:'blocked'};
  for (const command of plan.commands) {
    const code = run(command);
    if (code !== 0) return {...plan,status:'failed',failures:[command+' failed ('+(code ?? 'interrupted')+')']};
  }
  return {...plan,status:'local-pass'};
}

function registration(branch) {
  if (!/^(ci-)?proto\/[1-9]\d*$/.test(branch)) return null;
  try {
    const info = JSON.parse(git('config','--local','--get','branch.'+branch+'.prototypeTask'));
    if (sha.test(info?.base) && resolve(info.path) === resolve(git('rev-parse','--show-toplevel')) &&
        git('merge-base','--is-ancestor',info.base,'HEAD') === '') return info;
  } catch { /* Invalid registrations confer no privileges. */ }
  return null;
}

function classify(base,head) {
  const result = spawnSync(process.execPath,[fileURLToPath(new URL('./preflight-plan.mjs',import.meta.url)),'--report',base,head],
    {encoding:'utf8'});
  if (result.status !== 0) return {available:false};
  const report = JSON.parse(result.stdout);
  return {available:true,checks:report.checks,paths:report.paths.length,mergeBase:report.mergeBase};
}

function inspect(mode,planning) {
  const env = process.env;
  const branch = git('branch','--show-current') || '';
  const head = git('rev-parse','HEAD');
  let event;
  try {
    if (env.GITHUB_EVENT_PATH) event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  } catch { /* Missing trusted event data falls back to full validation. */ }
  const ticket = registration(branch);
  const context = {branch,env,event,head,registered:Boolean(ticket),mode};
  const scope = route(context);
  const pinned = eventBase(env,event,head);
  const refresh = !planning && ['full','vpi'].includes(scope) && !pinned;
  if (refresh && git('fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main') === null) {
    throw Error('Cannot refresh origin/main');
  }
  const base = (scope === 'ticket' ? ticket.base : pinned) || git('rev-parse','--verify','origin/main^{commit}');
  const status = git('status','--porcelain','--untracked-files=all');
  const npm = Boolean(env.npm_execpath && existsSync(env.npm_execpath));
  const dependencies = npm && existsSync('node_modules') &&
    spawnSync(process.execPath,[env.npm_execpath,'ls','--all','--include=dev'],{stdio:'ignore'}).status === 0;
  const setup = 'node_modules/.preflight-lock';
  const stamp = existsSync(setup) && readFileSync(setup,'utf8') === dependencyKey(
    readFileSync('package.json','utf8'),readFileSync('package-lock.json','utf8'),
    [process.version,process.platform,process.arch,['prototype','ticket'].includes(scope) ? 'browser-free' : 'full']);
  return buildPlan({...context,base,upstream:git('rev-parse','--abbrev-ref','@{upstream}'),
    current:Boolean(base && git('merge-base','--is-ancestor',base,'HEAD') === ''),
    dirty:status === null ? null : Boolean(status),node:Number(process.versions.node.split('.')[0]),npm,dependencies,stamp,
    classification:scope === 'full' && base && head ? classify(base,head) : null});
}

function main(args) {
  const modes = args.filter(arg => ['--quick','--vpi'].includes(arg));
  if (modes.length > 1 || args.some(arg => !['--quick','--vpi','--plan'].includes(arg))) {
    throw Error('Usage: npm run validate -- [--plan] [--quick|--vpi]');
  }
  const planning = args.includes('--plan');
  const plan = inspect(modes[0]?.slice(2),planning);
  console.error(plan.scope,plan.reason,plan.head,'against',plan.base);
  const result = planning ? plan : executePlan(plan,command => {
    console.error('npm run',command);
    return spawnSync(process.execPath,[process.env.npm_execpath,'run',...command.split(' ')],{stdio:['ignore',2,2]}).status;
  });
  console.log(JSON.stringify(result));
  console.error(result.status,...result.failures,...result.outstanding);
  if (!planning && result.status !== 'local-pass') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    console.log(JSON.stringify({status:'blocked',failures:[error.message],outstanding:['PR acceptance']}));
    process.exitCode = 1;
  }
}
