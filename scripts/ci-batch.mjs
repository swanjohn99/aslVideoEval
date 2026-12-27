// #645 rehearsal only. No public remote, tag creation, reset or deployment.
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmdirSync,writeFileSync} from 'node:fs';
import {basename,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';

export function ordered(queue,limit=5) {
  if(!Number.isSafeInteger(limit) || limit<1 || limit>5) throw Error('Invalid batch size');
  const todo=[...queue].sort((a,b)=>a.id-b.id);
  const done=[];
  while(todo.length) {
    const index=todo.findIndex(item=>item.needs.every(id=>done.includes(id)));
    if(index<0) throw Error('Missing dependency or cycle');
    done.push(todo.splice(index,1)[0].id);
  }
  return done.slice(0,limit);
}

function run(cwd,command,...args) {
  try {
    return execFileSync(command,args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
  } catch(error) {
    throw Error([error.message,error.stdout,error.stderr].join('\n'),{cause:error});
  }
}

export function batchPilot(directory) {
  const cwd=realpathSync(directory);
  const root=dirname(cwd);
  const git=(...args)=>run(cwd,'git',...args);
  const common=git('rev-parse','--path-format=absolute','--git-common-dir');
  const file=join(common,'ci-batch.json');
  const lock=join(common,'prototype-worktrees.lock');
  const rev=name=>git('rev-parse','--verify',name+'^{commit}');
  const ancestor=(a,b)=>git('merge-base','--is-ancestor',a,b);
  const load=()=>existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{cycle:1,queue:[]};
  const save=state=>{
    writeFileSync(file+'.tmp',JSON.stringify(state));
    renameSync(file+'.tmp',file);
  };
  function guard() {
    if(dirname(root)!==realpathSync(tmpdir()) || !basename(root).startsWith('ci-batch-') ||
      cwd!==join(root,'publisher') || realpathSync(common)!==join(cwd,'.git') ||
      git('remote','get-url','origin')!==join(root,'remote.git') ||
      git('remote','get-url','--push','origin')!==join(root,'remote.git') ||
      realpathSync(join(root,'remote.git'))!==join(root,'remote.git') ||
      git('branch','--show-current')!=='prototype') throw Error('Disposable prototype fixture required');
  }
  function locked(fn) {
    guard();
    mkdirSync(lock);
    try {
      const state=load();
      const result=fn(state);
      save(state);
      return result;
    } finally { rmdirSync(lock); }
  }
  function inventory() {
    guard();
    const worktrees=git('worktree','list','--porcelain','-z').split('\0\0').filter(Boolean)
      .map(entry=>entry.split('\0')[0].slice(9));
    return {...load(),local:git('show-ref'),remote:git('ls-remote','--refs','origin'),
      dirty:worktrees.filter(path=>git('-C',path,'status','--porcelain'))};
  }
  function clean() {
    if(inventory().dirty.length) throw Error('Preserve dirty worktrees');
    if(existsSync(join(common,'prototype-integration.json'))) throw Error('Pending ticket integration');
  }
  function tips() {
    git('fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main',
      'refs/heads/prototype:refs/remotes/origin/prototype');
    return {main:rev('origin/main'),accepted:rev('origin/prototype')};
  }
  function verify(item) {
    if(rev('refs/heads/proto/'+item.id)!==item.head) throw Error('stale ticket '+item.id);
    ancestor(item.base,item.head);
    ancestor(item.base,'HEAD');
  }
  function complete(state) {
    const {candidate,ids}=state.pending;
    ancestor(candidate,'origin/prototype');
    state.queue=state.queue.filter(item=>!ids.includes(item.id));
    for(const item of state.queue) item.needs=item.needs.filter(id=>!ids.includes(id));
    delete state.pending;
  }
  function finish(state) {
    const {candidate,old,ids,main}=state.pending;
    const now=tips();
    if(now.accepted===candidate) return complete(state);
    if(now.accepted!==old || now.main!==main || ![old,candidate].includes(rev('HEAD')))
      throw Error('Remote or publisher moved during pending batch');
    if(rev('HEAD')!==candidate) git('merge','--ff-only',candidate);
    run(cwd,process.execPath,'scripts/preflight.mjs');
    clean();
    for(const item of state.queue.filter(row=>ids.includes(row.id))) verify(item);
    guard();
    const latest=tips();
    if(latest.main!==main || latest.accepted!==old || rev('HEAD')!==candidate)
      throw Error('Candidate changed during checks');
    git('push','origin','HEAD:refs/heads/prototype');
  }
  function trial(items) {
    const folder=mkdtempSync(join(root,'trial-'));
    git('worktree','add','--detach',folder,'HEAD');
    try {
      for(const item of items) {
        verify(item);
        if(git('diff','--name-only',item.base,item.head,'--','scripts','config','.github/workflows',
          'package.json','package-lock.json','.npmrc','.gitignore','eslint.config.js','.dependency-cruiser.json',
          'tests/quiz-core.test.js')) throw Error('Protected control changed on ticket '+item.id);
        git('-C',folder,'merge','--no-edit','--no-autostash',item.head);
      }
      run(folder,process.execPath,'scripts/preflight.mjs');
      if(git('-C',folder,'status','--porcelain')) throw Error('Unclean trial');
      return git('-C',folder,'rev-parse','HEAD');
    } finally {
      // Preserve conflicts and changed files for inspection.
      if(!git('-C',folder,'status','--porcelain')) git('worktree','remove',folder);
    }
  }
  const idle=state=>{if(state.pending) throw Error('Recover pending batch first');};
  return {
    inventory,
    enqueue:(id,base,needs=[])=>locked(state=>{
      idle(state);
      if(!Number.isSafeInteger(id) || id<=0 || state.queue.some(item=>item.id===id))
        throw Error('Invalid or duplicate ticket');
      const cycle=state.cycle+Number(Boolean(state.freeze));
      const item={id,base:rev(base),head:rev('refs/heads/proto/'+id),cycle,needs};
      verify(item);
      state.queue.push(item);
      ordered(state.queue.filter(row=>row.cycle===cycle));
      git('update-ref','refs/ci-batch/'+cycle+'/'+id+'/'+item.head,item.head,'');
    }),
    freeze:(main,accepted)=>locked(state=>{
      idle(state);
      clean();
      const now=tips();
      if(state.freeze || main!==now.main || accepted!==now.accepted || accepted!==rev('HEAD'))
        throw Error('Review frozen tips');
      state.freeze=now;
    }),
    resume:approvedMain=>locked(state=>{
      idle(state);
      clean();
      const {main,accepted}=tips();
      if(!state.freeze || main!==approvedMain || accepted!==main || rev('HEAD')!==main ||
        state.queue.some(row=>row.cycle===state.cycle)) throw Error('Review owner refresh');
      ancestor(state.freeze.main,main);
      ancestor(state.freeze.accepted,main);
      state.cycle++;
      delete state.freeze;
    }),
    publish:(ids,afterPush=()=>{})=>locked(state=>{
      idle(state);
      if(state.freeze) throw Error('Prototype frozen');
      clean();
      const items=state.queue.filter(row=>ids.includes(row.id) && row.cycle===state.cycle);
      if(!ids.length || ids.length!==items.length || ids.length>5) throw Error('Invalid subset');
      const sequence=ordered(items).map(id=>items.find(item=>item.id===id));
      const {accepted:old,main}=tips();
      if(old!==rev('HEAD')) throw Error('Unpublished prototype work');
      ancestor(main,old);
      run(cwd,process.execPath,'scripts/prototype-session.mjs');
      if(old!==rev('HEAD')) throw Error('Review startup changes');
      try {
        const candidate=trial(sequence);
        state.pending={candidate,old,ids,main};
        save(state);
      } catch(error) {
        state.failure={ids,message:error.message};
        save(state);
        throw error;
      }
      finish(state);
      afterPush();
      complete(state);
    }),
    recover:()=>locked(state=>{
      clean();
      if(!state.pending) return;
      finish(state);
      if(state.pending) complete(state);
    })
  };
}
