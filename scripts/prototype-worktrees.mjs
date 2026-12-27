// Local ticket worktrees never publish a prototype preflight receipt.
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, normalize} from 'node:path';
import {fetchPrototype} from './prototype-session.mjs';
import {changedSyntaxFiles, prototypeCommands, verifyControls} from './prototype-policy.mjs';
import {dependencies} from './preflight-setup.mjs';

const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trimEnd();
const run = (command, ...args) => execFileSync(command, args, {stdio:'inherit'});
const branch = () => git('branch','--show-current');
const common = git('rev-parse','--path-format=absolute','--git-common-dir');
const ci = process.argv[2]?.startsWith('ci-');
const target = ci ? 'ci-prototype' : 'prototype';
const prefix = ci ? 'ci-proto/' : 'proto/';
const remote = 'origin/'+target;
const ref = 'refs/heads/'+target;
const lock = join(common,'prototype-worktrees.lock');
const pending = join(common,target+'-integration.json');
const folder = id => join(dirname(common),'..',basename(dirname(common))+'-'+prefix.slice(0,-1)+'-'+id);
const ticket = id => prefix+id;
const end = name => git('rev-parse','--verify','refs/heads/'+name);
const ancestor = (base, tip) => git('merge-base','--is-ancestor',base,tip);

function worktrees() {
  return git('worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).map(record => {
    const [path,...fields] = record.split('\0');
    const ref = fields.find(field => field.startsWith('branch refs/heads/'));
    return {path:path.slice('worktree '.length), name:ref?.slice('branch refs/heads/'.length)};
  });
}

function clean(path) {
  if (git('-C',path,'status','--porcelain','--untracked-files=all'))
    throw Error('Preserve uncommitted work first in '+path);
  for (const key of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer']) {
    if (existsSync(git('-C',path,'rev-parse','--path-format=absolute','--git-path',key)))
      throw Error('Finish the pending Git operation in '+path);
  }
}

function registration(id) {
  const name = ticket(id);
  const path = worktrees().find(tree => tree.name === name)?.path;
  if (!path) throw Error('No active worktree for '+name);
  const info = JSON.parse(git('config','--local','--get','branch.'+name+'.prototypeTask'));
  if (normalize(path) !== normalize(info.path)) throw Error('Ticket worktree moved. Inspect '+path);
  const sha = end(name);
  ancestor(info.base,sha);
  return {...info,path,name,sha};
}

function fetchCI() {
  git('fetch','--no-tags','origin',ref+':refs/remotes/'+remote,'refs/heads/main:refs/remotes/origin/main');
  return git('rev-parse',remote);
}

async function work(id, here) {
  const name = ticket(id);
  const base = ci ? fetchCI() : (await fetchPrototype()).prototype;
  const path = here ? git('rev-parse','--show-toplevel') : folder(id);
  const original = here ? branch() : null;
  if (git('config','--local','--default','','--get','branch.'+name+'.prototypeTask')) throw Error('Ticket already registered. Use the matching list command.');
  if (here) {
    clean(path);
    if (['main','prototype','ci-prototype'].includes(original) || (original !== name && /^(ci-)?proto\//.test(original)) || git('rev-parse','HEAD') !== base)
      throw Error('Use a clean IDE worktree at '+remote+' or omit --here.');
    if (original !== name) git('switch','--no-track','-c',name,base);
  } else {
    git('worktree','add','--no-track','-b',name,path,base);
  }
  git('config','--local','branch.'+name+'.prototypeTask',JSON.stringify({path,base,original}));
  console.log('Ticket',name,'at',base,'\nOpen this folder for all edits:',path);
}

async function checkCI() {
  if (branch() !== target) {
    const id = /^ci-proto\/([1-9]\d*)$/.exec(branch())?.[1];
    if (!id) throw Error('Use ci-prototype or a registered CI ticket checkout.');
    registration(id);
  }
  const {validateTooling} = await import('./ci-prototype.mjs');
  validateTooling();
}

function check() {
  const id = /^proto\/([1-9]\d*)$/.exec(branch())?.[1];
  if (!id) throw Error('Run prototype:check in a ticket worktree.');
  const {base} = registration(id);
  verifyControls();
  dependencies(true);
  for (const {command,args} of prototypeCommands(base,changedSyntaxFiles(base))) run(command,...args);
  console.log('Ticket checks passed. Integration still requires prototype preflight.');
}

function requirePublisher() {
  if (branch() !== target) throw Error('Run this command in the permanent '+target+' checkout.');
  clean('.');
}

function synchronize() {
  if (!ci) return run(process.execPath,process.env.npm_execpath,'run','prototype:start');
  const tip = fetchCI();
  if (git('rev-parse','HEAD') !== tip && !existsSync(pending)) git('merge','--ff-only',tip);
  ancestor(tip,'HEAD');
}

function prepareIntegration(id,task) {
  const head = end(target);
  if (existsSync(pending)) {
    const previous = JSON.parse(readFileSync(pending,'utf8'));
    if (previous.id !== id || previous.head !== head)
      throw Error('Resolve the pending prototype integration first. See '+pending);
  } else {
    // A separate session may have committed unpublished work. Never publish it implicitly.
    ancestor(head,git('rev-parse',remote));
  }
  synchronize();
  const synced = end(target);
  if (synced !== git('rev-parse',remote)) writeFileSync(pending,JSON.stringify({id,head:synced}));
  ancestor(task.base,remote);
  let tree;
  try { tree = git('merge-tree','--write-tree','HEAD',task.sha); }
  catch (cause) {
    throw Error('Cannot merge. Resolve conflicts in '+task.path+' and retry.\n'+cause.stdout,{cause});
  }
  if (!ci && git('diff','--name-only','HEAD',tree,'--','scripts','config','.github/workflows','package.json','.npmrc','.gitignore','eslint.config.js','.dependency-cruiser.json','tests/quiz-core.test.js'))
    throw Error('Review tooling changes through main before integrating this ticket.');
}

async function integrate(id) {
  requirePublisher();
  const task = registration(id);
  clean(task.path);
  prepareIntegration(id,task);
  git('merge','--no-edit','--no-autostash',task.sha);
  const candidate = end(target);
  writeFileSync(pending,JSON.stringify({id,head:candidate}));
  if (ci) await checkCI();
  else run(process.execPath,process.env.npm_execpath,'run','preflight');
  requirePublisher();
  clean(task.path);
  if (end(task.name) !== task.sha || end(target) !== candidate)
    throw Error('Candidate changed during validation. Review and retry.');
  run('git','push','origin','HEAD:'+ref);
  unlinkSync(pending);
  console.log('Published',candidate,ci ? 'CI tooling only. No deployment.' : 'Check the automatic prototype deployment in GitHub Actions.');
}

function cleanup(id) {
  requirePublisher();
  if (existsSync(pending)) throw Error('Complete pending integration before cleanup.');
  const {path,name,sha,original,base} = registration(id);
  clean(path);
  git('fetch','--no-tags','origin',ref+':refs/remotes/'+remote);
  try {
    ancestor(sha,remote);
    ancestor(sha,'HEAD');
  } catch (cause) {
    throw Error('Keep '+name+' until its commits are in both local and published '+target+'.',{cause});
  }
  if (original === null) {
    const ignored = git('-C',path,'ls-files','--others','--ignored','--exclude-standard','--directory','-z');
    if (ignored.split('\0').some(file => file && file !== 'node_modules/'))
      throw Error('Preserve ignored files before removing '+path);
    git('worktree','remove',path);
  } else if (!original || original === name) {
    git('-C',path,'switch','--detach',base);
  } else {
    git('-C',path,'switch','--no-guess',original);
  }
  git('branch','-d',name);
  console.log('Cleaned up',name);
}

async function main([action,id,option,...extra]) {
  if (ci) {
    if (process.env.CI || process.env.GITHUB_ACTIONS || process.env.GITHUB_EVENT_NAME)
      throw Error('CI experimentation commands are local only.');
    action = action.slice(3);
  }
  if (action === 'list' && !id) {
    for (const {name,path} of worktrees()) {
      if (name === target || name?.startsWith(prefix)) console.log(name,end(name).slice(0,12),path);
    }
    return;
  }
  if (action === 'check' && !id) return ci ? checkCI() : check();
  if (!['work','integrate','cleanup'].includes(action) || !/^[1-9]\d*$/.test(id) ||
      extra.length || (option && !(action === 'work' && option === '--here')))
    throw Error('Expected work <ticket> [--here], list, check, integrate <ticket> or cleanup <ticket>.');
  try { mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Another prototype operation holds '+lock+'. Retry when it finishes.',{cause:error});
    throw error;
  }
  try {
    if (action === 'work') await work(id,option === '--here');
    if (action === 'integrate') await integrate(id);
    if (action === 'cleanup') cleanup(id);
  } finally {
    rmdirSync(lock);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
