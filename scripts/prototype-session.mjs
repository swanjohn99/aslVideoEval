// Local prototype sessions only. No packages or browser setup required.
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, accessSync, constants} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const git = (...args) => execFileSync('git', args, {
  encoding:'utf8', stdio:['ignore','pipe','pipe'], env:{...process.env, GIT_TERMINAL_PROMPT:'0'}
}).trim();
const head = () => git('rev-parse','HEAD');
const file = name => git('rev-parse','--git-path',name);
const hook = `#!/bin/sh
# ClipResponse prototype guard
while read -r source sha destination old
do
  if [ "$destination" = refs/heads/prototype ]; then
    node scripts/prototype-session.mjs --push "$1" "$sha" "$old" || exit 1
  fi
done
`;

function guard() {
  const path = file('hooks/pre-push');
  if (!existsSync(path)) {
    if (spawnSync('git',['config','--get','core.hooksPath']).status !== 1)
      throw Error('Custom hooks path. Install the prototype guard in the existing hook manager first.');
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,hook,{mode:0o755,flag:'wx'});
  }
  if (!readFileSync(path,'utf8').replaceAll('\r\n','\n').includes(hook.trim()))
    throw Error('Existing pre-push hook preserved. Chain the prototype guard before starting. See PROTOTYPE.md.');
  accessSync(path,constants.X_OK);
}

function contains(sha) {
  const result = spawnSync('git',['merge-base','--is-ancestor',sha,'HEAD']);
  if (result.status !== 0 && result.status !== 1) throw Error('Cannot establish ancestry. Fetch complete history.');
  return result.status === 0;
}

function remote() {
  const rows = git('ls-remote','--refs','origin','refs/heads/main','refs/heads/prototype',
    'refs/tags/prototype-accepted/*','refs/tags/prototype-retired/*');
  const refs = new Map(rows.split('\n').map(row => row.split('\t').reverse()));
  const main = refs.get('refs/heads/main');
  const prototype = refs.get('refs/heads/prototype');
  if (!main || !prototype) throw Error('Both remote branches must exist. Check the owner cycle.');
  const accepted = refs.get('refs/tags/prototype-accepted/'+prototype);
  const retired = refs.get('refs/tags/prototype-retired/'+prototype);
  if (accepted && (accepted !== prototype || retired !== prototype))
    throw Error('Prototype is frozen. Complete owner integration or retire the failed freeze.');
  return {main,prototype};
}

async function checkPulls() {
  const url = git('remote','get-url','origin');
  const match = url.match(/(?:^|[@/])github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  if (!match) {
    if (!existsSync(url)) throw Error('Cannot verify GitHub origin.');
    return; // Local filesystem remotes have no GitHub pull requests.
  }
  const [,owner,repo] = match;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  await Promise.all(['head='+owner+':prototype','base=prototype'].map(async query => {
    const response = await fetch('https://api.github.com/repos/'+owner+'/'+repo+'/pulls?state=open&per_page=1&'+query,{
      headers:token ? {Authorization:'Bearer '+token} : {}, signal:AbortSignal.timeout(15000)
    });
    if (!response.ok) throw Error('Cannot verify open PRs ('+response.status+'). Check GitHub access and GH_TOKEN.');
    const pulls = await response.json();
    if (!Array.isArray(pulls) || pulls.length) throw Error('Resolve open prototype pull requests first.');
  }));
}

function integrate(sha) {
  if (contains(sha)) return;
  // Check conflicts without modifying the index or worktree.
  if (spawnSync('git',['merge-tree','--write-tree','HEAD',sha]).status !== 0)
    throw Error('Merge conflict or unsupported Git. Review '+sha+' manually and rerun prototype:start.');
  git('merge','--no-edit','--no-autostash',sha);
}

function exactBranch() {
  if (git('branch','--show-current') !== 'prototype') throw Error('Run on the exact prototype branch.');
  if (['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge'].some(name => existsSync(file(name))))
    throw Error('Finish the pending Git operation first.');
}

function verify({main,prototype}) {
  if (git('rev-parse','origin/main') !== main || !contains(main)) throw Error('Stale checkout. main changed. Run npm run prototype:start.');
  if (git('rev-parse','origin/prototype') !== prototype || !contains(prototype))
    throw Error('Remote prototype changed. Run npm run prototype:start.');
}

export async function fetchPrototype() {
  const before = remote();
  await checkPulls();
  git('fetch','--no-tags','origin','+refs/heads/main:refs/remotes/origin/main','+refs/heads/prototype:refs/remotes/origin/prototype');
  if (git('rev-parse','origin/main') !== before.main || git('rev-parse','origin/prototype') !== before.prototype)
    throw Error('Remote changed during fetch. Retry startup.');
  return before;
}

async function start() {
  exactBranch();
  if (git('status','--porcelain')) throw Error('A clean working tree is required. Preserve pending work first.');
  rmSync(file('prototype-session.json'),{force:true});
  rmSync(file('prototype-pass.json'),{force:true});
  const before = await fetchPrototype();
  guard();
  integrate(before.prototype);
  integrate(before.main);
  const latest = remote();
  verify(latest);
  writeFileSync(file('prototype-session.json'),JSON.stringify({...latest,start:head()}));
  console.log('Prototype ready. main',latest.main,'HEAD',head());
}

export function checkSession() {
  exactBranch();
  const latest = remote();
  verify(latest);
  const path = file('prototype-session.json');
  if (!existsSync(path)) throw Error('Run npm run prototype:start before working.');
  const session = JSON.parse(readFileSync(path));
  if (session.main !== latest.main || session.prototype !== latest.prototype || !contains(session.start))
    throw Error('Stale session. Run npm run prototype:start.');
  return JSON.stringify({...latest,head:head()});
}

export function beginChecks() {
  rmSync(file('prototype-pass.json'),{force:true});
  if (git('status','--porcelain')) throw Error('Commit prototype changes before preflight.');
  return checkSession();
}

export function recordPass(candidate) {
  if (candidate !== checkSession() || git('status','--porcelain'))
    throw Error('Candidate changed or uncommitted. Commit changes and rerun preflight.');
  writeFileSync(file('prototype-pass.json'),candidate);
}

async function push([origin,sha,old]) {
  if (origin !== 'origin' || sha !== head() || git('remote','get-url','--push','origin') !== git('remote','get-url','origin'))
    throw Error('Push the verified prototype HEAD to origin only.');
  await checkPulls();
  const candidate = checkSession();
  const path = file('prototype-pass.json');
  if (old !== JSON.parse(candidate).prototype || !existsSync(path) || readFileSync(path,'utf8') !== candidate)
    throw Error('Missing or stale prototype preflight. Rerun startup and preflight.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [, ,mode,...args] = process.argv;
    if (!mode) await start();
    else if (mode === '--check') checkSession();
    else if (mode === '--push') await push(args);
    else throw Error('Use npm run prototype:start.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
