import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parse} from 'yaml';

const workflow = name => parse(readFileSync('.github/workflows/prototype-' + name + '.yml', 'utf8'));

function simulate({main, tip, scenario}) {
  const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
  globalThis.fetch = async (url, options) => {
    const path = url.replace('https://api.github.com/repos/owner/repo', '');
    console.log(path);
    if (!path) return Response.json({owner:{login:'owner'},node_id:'repo'});
    if (path === '/git/ref/heads/main') return Response.json({object:{sha:main}});
    if (path === '/git/ref/heads/prototype') {
      if (scenario === 'missing') return new Response(null,{status:404});
      return Response.json({object:{sha:scenario === 'invalid' ? 'bad' : tip}});
    }
    if (path === 'https://api.github.com/graphql') {
      const updates = JSON.parse(options.body).variables.input.refUpdates;
      if (scenario === 'race') git('update-ref','refs/heads/prototype',main,tip);
      const input = updates.map(r => 'update '+r.name+' '+r.afterOid+' '+r.beforeOid+'\n').join('');
      const result = spawnSync('git',['update-ref','--stdin'],{input});
      return Response.json(result.status ? {errors:[{message:'ref conflict'}]} : {data:{updateRefs:{}}});
    }
    if (path.startsWith('/git/ref/tags/'))
      return Response.json({object:{sha:git('rev-parse','refs/'+path.slice(9))}});
    throw Error('Unexpected request '+path);
  };
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'freeze-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const git = (...args) => execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  git('init','-b','main');
  git('commit','--allow-empty','-m','main');
  const main = git('rev-parse','HEAD');
  git('commit','--allow-empty','-m','prototype');
  const tip = git('rev-parse','HEAD');
  git('branch','prototype',tip);
  git('checkout','-q','--detach',main);
  git('update-ref','refs/remotes/origin/prototype',main);
  const accepted = 'prototype-accepted/'+tip;
  function run(expected, scenario) {
    const summary = join(cwd,'summary');
    writeFileSync(summary,'');
    writeFileSync(join(cwd,'event'),JSON.stringify({inputs:{operation:'freeze',expected_sha:expected}}));
    writeFileSync(join(cwd,'mock.mjs'),"import {execFileSync,spawnSync} from 'node:child_process';\n("+simulate.toString()+')('+JSON.stringify({main,tip,scenario})+')');
    const result = spawnSync(process.execPath,['--import',join(cwd,'mock.mjs'),resolve('scripts/prototype-cycle.mjs')],{
      cwd,encoding:'utf8',env:{...process.env,GITHUB_REF:scenario === 'branch' ? 'refs/heads/prototype' : 'refs/heads/main',
        GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_EVENT_PATH:join(cwd,'event'),GITHUB_ACTOR:scenario === 'actor' ? 'other' : 'owner',
        GITHUB_REPOSITORY:'owner/repo',GITHUB_STEP_SUMMARY:summary,GH_TOKEN:'synthetic'}
    });
    assert.doesNotMatch(result.stdout,/dispatches/);
    return {...result,summary:readFileSync(summary,'utf8')};
  }
  return {cwd,git,main,tip,accepted,run};
}

for (const mode of ['omitted','blank','explicit']) test('freeze captures remote HEAD once with '+mode+' input', t => {
  const {git,tip,accepted,run} = fixture(t);
  const result = run({blank:'',explicit:tip}[mode]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.split('/git/ref/heads/prototype').length,2);
  assert.equal(git('rev-parse',accepted),tip);
  assert.ok(result.summary.includes(tip));
  assert.match(result.summary,mode === 'explicit' ? /explicit/i : /automatic/i);
  assert.match(result.summary,/success/i);
  assert.notEqual(run(tip).status,0);
  assert.equal(git('rev-parse',accepted),tip);
});

test('freeze rejects unsafe requests without creating any tags', t => {
  const {git,main,tip,run} = fixture(t);
  for (const scenario of ['actor','branch','malformed','stale','missing','invalid','race']) {
    const result = run({malformed:'HEAD',stale:main}[scenario] ?? tip,scenario);
    assert.notEqual(result.status,0,scenario);
    assert.equal(git('tag','-l'),'');
    if (scenario !== 'race') assert.doesNotMatch(result.stdout,/graphql/);
    if (['missing','invalid'].includes(scenario)) assert.match(result.stderr,/resolve.*prototype/i);
    if (!['actor','branch'].includes(scenario)) assert.match(result.summary,/failed/i);
  }
  assert.equal(git('rev-parse','prototype'),main);
});

test('audit pins the accepted commit even after the remote tracking branch moves', t => {
  const {cwd,git,tip,accepted,main} = fixture(t);
  git('tag',accepted,tip);
  const pin = workflow('quality-audit').jobs.snapshot.steps.find(step => step.id === 'pin');
  execFileSync('bash',['-e','-c',pin.run],{cwd,env:{...process.env,GITHUB_SHA:main,
    GITHUB_OUTPUT:join(cwd,'out'),GITHUB_STEP_SUMMARY:join(cwd,'summary')}});
  assert.ok(readFileSync(join(cwd,'out'),'utf8').includes('prototype='+tip));
});

test('freeze dispatch defaults to blank and shares owner cycle serialization', () => {
  const cycle = workflow('cycle');
  assert.equal(cycle.on.workflow_dispatch.inputs.expected_sha.default,'');
  const freeze = workflow('freeze');
  assert.equal(freeze.on.workflow_dispatch.inputs.expected_sha.default,'');
  assert.deepEqual(freeze.concurrency,cycle.concurrency);
});
