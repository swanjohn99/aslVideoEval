import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveAndRefresh} from '../scripts/prototype-cycle.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const accepted='a'.repeat(40), main='b'.repeat(40);
function fixture(overrides={}) {
  let current=accepted, archived;
  const calls=[];
  const api={
    integration:async()=>calls.push('integration'),head:async()=>current,
    createTag:async(name,sha)=>{calls.push('archive');archived=sha;},tag:async()=>archived,
    update:async refs=>{calls.push('update');assert.equal(refs[2].beforeOid,accepted);assert.equal(refs[0].beforeOid,accepted);assert.equal(refs[1].beforeOid,main);current=main;},
    redeploy:async sha=>{calls.push('deploy');assert.equal(sha,main);},...overrides
  };
  return {calls, options:{expected:accepted,main,integrated:main,outstanding:[],frozen:accepted,archive:'prototype-archive/unique',api}};
}
test('refresh verifies archive before atomic expected-head update and exact-main redeployment', async()=>{
  const {calls,options}=fixture();
  const result=await archiveAndRefresh(options);
  assert.equal(result.main,main);
  assert.deepEqual(calls,['integration','archive','update','deploy']);
});
test('pending work, missing freeze, archive failure and concurrent pushes preserve the head', async()=>{
  for(const change of [{outstanding:['unfinished']},{frozen:main}]) {
    const {calls,options}=fixture();await assert.rejects(archiveAndRefresh({...options,...change}));assert.deepEqual(calls,[]);
  }
  for(const overrides of [
    {head:async()=>main},
    {createTag:async()=>{throw Error('Archive failed');}},
    {tag:async()=>main},
    {update:async()=>{throw Error('Concurrent push rejected by beforeOid');}}
  ]) {
    const {calls,options}=fixture(overrides);await assert.rejects(archiveAndRefresh(options));assert.ok(!calls.includes('deploy'));
  }
});

test('disposable Git refs preserve concurrent work through the atomic archive/head transaction', async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'prototype-cycle-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-b','main');git('config','user.name','Synthetic cycle fixture');git('config','user.email','cycle@example.invalid');
  const commit=value=>{writeFileSync(join(cwd,'work.txt'),value);git('add','.');git('commit','-m',value);return git('rev-parse','HEAD');};
  const first=commit('accepted'), latest=commit('integrated'), concurrent=commit('new pending work');
  git('update-ref','refs/heads/main',latest,concurrent);
  git('branch','prototype',first);
  const api={
    integration:async()=>{},head:async name=>git('rev-parse','refs/heads/'+name),
    createTag:async(name,sha)=>{git('tag',name,sha);git('update-ref','refs/heads/prototype',concurrent,first);},
    tag:async name=>git('rev-parse','refs/tags/'+name),
    update:async refs=>execFileSync('git',['update-ref','--stdin'],{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe'],
      input:'start\n'+refs.map(ref=>'update '+ref.name+' '+ref.afterOid+' '+ref.beforeOid).join('\n')+'\nprepare\ncommit\n'}),
    redeploy:async()=>assert.fail('A concurrent push must prevent redeployment')
  };
  await assert.rejects(archiveAndRefresh({expected:first,main:latest,integrated:latest,outstanding:[],frozen:first,
    archive:'prototype-archive/real-git',api}));
  assert.equal(git('rev-parse','prototype'),concurrent);
  assert.equal(git('rev-parse','prototype-archive/real-git'),first);
});
