import {execFileSync, spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse} from 'yaml';

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
const names = ['main','prototype'];
const readTips = cwd => Object.fromEntries(names.map(name =>
  [name,git(cwd,'rev-parse','--verify','refs/remotes/origin/'+name+'^{commit}')]));

export function staleTips(before,after) {
  return names.filter(name => before[name] !== after[name]);
}

async function loadBase(repo,base,dir,name) {
  const file = join(dir,name);
  writeFileSync(file,git(repo,'show',base+':scripts/'+name));
  return import(pathToFileURL(file).href);
}

export async function milestone(cwd,execute) {
  const tips = readTips(cwd);
  const dir = mkdtempSync(join(tmpdir(),'ci-milestone-'));
  const repo = join(dir,'candidate');
  const original = join(dir,'original');
  const result = {tips,acceptance:false,replay:[]};
  try {
    git(dir,'init',repo);
    git(repo,'fetch','--no-tags',resolve(cwd),tips.main,tips.prototype);
    try {
      result.tree = git(repo,'merge-tree','--write-tree',tips.main,tips.prototype);
    } catch (error) {
      if (error.status !== 1 || !error.stdout) throw error;
      result.conflict = error.stdout.trim();
      return result;
    }
    result.candidate = git(repo,'-c','user.name=Milestone','-c','user.email=ci@example.invalid',
      'commit-tree',result.tree,'-p',tips.main,'-p',tips.prototype,'-m','Disposable milestone');
    git(repo,'switch','--detach',result.candidate);
    const planner = await loadBase(repo,tips.main,dir,'preflight-plan.mjs');
    const integrity = await loadBase(repo,tips.main,dir,'original-test-integrity.mjs');
    const workflow = parse(git(repo,'show',tips.main+':.github/workflows/pr-acceptance.yml'));
    const groups = planner.originalPlan(workflow,integrity.originalCommands);
    result.due = planner.requiredJobs(workflow);
    result.audit = [...planner.plan(workflow,integrity.originalCommands).keys()].filter(s => s !== 'red-green');
    result.auditGaps = result.due.filter(s => !result.audit.includes(s));
    result.browser = [...groups.keys()].filter(s => integrity.originalCommands(workflow,s)
      .some(command => command.startsWith('npx playwright install ')));
    if (execute) {
      integrity.prepareOriginal(repo,tips.main,original);
      result.replay = await execute(original,groups,planner,tips.main,result.browser);
    }
    result.incomplete = [...groups.keys()].filter(s => !result.replay.some(r => r.suite === s && r.status === 'passed'));
    result.incompleteBrowser = result.browser.filter(s => result.incomplete.includes(s));
    return result;
  } finally {
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
    result.stale = staleTips(tips,readTips(cwd));
  }
}

function replay(cwd,groups,planner,base,browser) {
  const logs = mkdtempSync(join(tmpdir(),'milestone-logs-'));
  const npm = process.env.npm_execpath || process.env.PATH.split(delimiter)
    .flatMap(dir => ['node_modules/npm/bin/npm-cli.js','../lib/node_modules/npm/bin/npm-cli.js']
      .map(file => resolve(dir,file))).find(existsSync);
  if (!npm) return [{suite:'setup',status:'unavailable',command:'npm ci',reason:'npm CLI missing'}];
  function run(suite,command,args) {
    const log = join(logs,suite+'.log');
    const fd = openSync(log,'a');
    try {
      writeFileSync(fd,'\n'+command+'\n');
      const child = spawnSync(process.execPath,args,{cwd,stdio:['ignore',fd,fd]});
      const status = child.error ? 'unavailable' : child.status === 0 ? 'passed' : 'failed';
      return {suite,command,log,status,reason:child.error?.message || child.signal};
    } finally {
      closeSync(fd);
    }
  }
  const setup = run('setup','npm ci',[npm,'ci','--ignore-scripts','--include=dev','--no-audit','--no-fund']);
  const results = [setup];
  if (setup.status !== 'passed') return results;
  for (const [suite,commands] of groups) {
    if (browser.includes(suite)) {
      const probe = run(suite,'Check Chromium launch',['--input-type=module','-e',
        "import {chromium} from 'playwright'; const browser=await chromium.launch(); await browser.close();"]);
      if (probe.status !== 'passed') {
        results.push({...probe,status:'unavailable',reason:'Chromium could not launch. See suite log.'});
        continue;
      }
    }
    for (const [index,command] of commands.entries()) {
      const args = planner.argumentsFor(command,base);
      if (command.startsWith('npm run ')) args[0] = npm;
      if (command === 'node scripts/coverage/browser-behaviors.mjs') args.push('--original-overlay');
      const result = run(suite,command,args);
      if (result.status !== 'passed' || index === commands.length-1) {
        results.push(result);
        break;
      }
    }
  }
  return results;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const execute = process.argv.includes('--replay');
  const report = await milestone(process.cwd(),execute ? replay : undefined);
  console.log(JSON.stringify(report,null,2));
  if (report.conflict || report.stale.length || (execute && report.incomplete.length)) process.exitCode = 1;
}
