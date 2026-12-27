import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {batchPilot, ordered} from '../scripts/ci-batch.mjs';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'ci-batch-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,'publisher');
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe'}).trim();
  git('init','--bare','remote.git');
  git('init','-b','prototype','publisher');
  const g=(...args)=>git('-C',cwd,...args);
  g('config','user.name','Test');
  g('config','user.email','test@example.org');
  g('remote','add','origin',join(root,'remote.git'));
  mkdirSync(join(cwd,'scripts'));
  writeFileSync(join(cwd,'scripts/prototype-session.mjs'),'console.log("startup");');
  writeFileSync(join(cwd,'scripts/preflight.mjs'),`import {existsSync} from 'node:fs';
    if(existsSync('one') && existsSync('two')) throw Error('interaction');`);
  const commit=(file,value=file)=>{
    writeFileSync(join(cwd,file),value);
    g('add',file);
    g('commit','-m',value);
    return g('rev-parse','HEAD');
  };
  g('add','scripts');
  const base=commit('base');
  g('branch','main');
  g('push','origin','prototype','main');
  const ticket=(id,files)=>{
    g('switch','-c','proto/'+id,base);
    for(const file of files) commit(file);
    g('switch','prototype');
  };
  return {cwd,g,commit,base,ticket,pilot:batchPilot(cwd)};
}

test('bounded deterministic dependency order rejects cycles and missing tickets',()=>{
  assert.deepEqual(ordered([{id:1,needs:[3]},{id:3,needs:[]},{id:2,needs:[]}],2),[2,3]);
  assert.throws(()=>ordered([{id:1,needs:[1]}]),/dependency/);
  assert.throws(()=>ordered([{id:1,needs:[2]}]),/dependency/);
});

test('failed interaction keeps queue, explicit subset recovers after publication',t=>{
  const {g,base,ticket,pilot,cwd}=fixture(t);
  ticket(1,['one']);
  ticket(2,['two']);
  pilot.enqueue(1,base);
  pilot.enqueue(2,base);
  assert.throws(()=>pilot.publish([1,2]),/interaction/);
  assert.equal(g('rev-parse','origin/prototype'),base);
  assert.deepEqual(pilot.inventory().queue.map(q=>q.id),[1,2]);
  assert.throws(()=>pilot.publish([1],()=>{throw Error('interrupted');}),/interrupted/);
  const published=g('rev-parse','origin/prototype');
  assert.notEqual(published,base);
  pilot.recover();
  assert.equal(g('rev-parse','origin/prototype'),published);
  assert.deepEqual(pilot.inventory().queue.map(q=>q.id),[2]);
  assert.ok(existsSync(join(cwd,'one')));
  assert.throws(()=>pilot.publish([2]),/interaction/);
});

test('freeze preserves five commits, requires verified refresh and rejects dirty or stale heads',t=>{
  const {g,commit,base,ticket,pilot,cwd}=fixture(t);
  const files=['a','b','c','d','e'];
  ticket(3,files);
  pilot.freeze(base,base);
  pilot.enqueue(3,base);
  assert.throws(()=>pilot.publish([3]),/frozen/);
  writeFileSync(join(cwd,'dirty'),'dirty');
  assert.throws(()=>pilot.resume(base),/dirty/);
  rmSync(join(cwd,'dirty'));
  g('switch','main');
  const next=commit('main-change');
  g('push','origin','main','main:prototype');
  g('switch','prototype');
  g('merge','--ff-only',next);
  assert.throws(()=>pilot.resume(base),/refresh/);
  pilot.resume(next);
  pilot.publish([3]);
  assert.equal(g('rev-list','--count','--no-merges',next+'..origin/prototype'),'5');
  for(const file of files) assert.equal(g('show','origin/prototype:'+file),file);
  assert.equal(pilot.inventory().queue.length,0);
  ticket(4,['extra']);
  pilot.enqueue(4,base);
  g('switch','proto/4');
  commit('later');
  g('switch','prototype');
  assert.throws(()=>pilot.publish([4]),/stale/);
});
