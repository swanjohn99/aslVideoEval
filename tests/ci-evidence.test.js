import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildReceipt, formatReceiptBlock, sha256File} from '../scripts/preflight-receipt.mjs';
import {parse} from 'yaml';
import {requiredJobs} from '../scripts/preflight-plan.mjs';

const workflow = '.github/workflows/pr-acceptance.yml';
const source = readFileSync(workflow, 'utf8');
const jobs = requiredJobs(parse(source));
const results = groups => Object.fromEntries(groups.map(name => [name, 'success']));

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-evidence-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd:dir, encoding:'utf8'}).trim();
  git('init', '-q');
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '-qm', 'synthetic', '--allow-empty');
  return {dir, git, commit};
}

test('a complete self-reported receipt cannot skip hosted acceptance', t => {
  const {dir, git, commit} = repository(t);
  commit();
  const head = git('rev-parse', 'HEAD');
  const base = 'a'.repeat(40);
  const receipt = buildReceipt({head, base, tree:git('rev-parse', 'HEAD^{tree}'),
    workflowHash:sha256File(workflow), lockHash:sha256File('package-lock.json'),
    checks:Object.fromEntries(jobs.map(name => [name, {passed:true}]))});
  const event = join(dir, 'event.json');
  const output = join(dir, 'out');
  writeFileSync(event, JSON.stringify({pull_request:{
    head:{ref:'feature', sha:head}, base:{ref:'main', sha:base}, body:formatReceiptBlock(receipt)
  }}));
  execFileSync(process.execPath, ['scripts/preflight-receipt.mjs', 'verify'], {env:{
    ...process.env, GIT_DIR:join(dir, '.git'), GITHUB_EVENT_NAME:'pull_request',
    GITHUB_EVENT_PATH:event, GITHUB_OUTPUT:output
  }});
  assert.match(readFileSync(output, 'utf8'), /^skip_heavy=false$/m);
});

test('inspect the actual integration tree and detect candidate verifier changes', t => {
  const {dir, git, commit} = repository(t);
  mkdirSync(join(dir, '.github/workflows'), {recursive:true});
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, workflow), source);
  writeFileSync(join(dir, 'scripts/ci-evidence.mjs'), '// synthetic policy');
  writeFileSync(join(dir, 'package-lock.json'), '{}');
  git('add', '.');
  commit();
  const base = git('rev-parse','HEAD');
  const inspect = (head, tree) => {
    const moduleUrl = new URL('../scripts/ci-evidence.mjs', import.meta.url).href;
    const program = 'import {inspectCandidate} from ' + JSON.stringify(moduleUrl) +
      '; console.log(JSON.stringify(inspectCandidate(' + JSON.stringify({base, head, tree}) + ')))';
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', program],
      {cwd:dir, encoding:'utf8', stdio:'pipe'}));
  };
  writeFileSync(join(dir, 'app.js'), '// app');
  git('add','.');
  commit();
  const first = git('rev-parse','HEAD');
  const tree = git('rev-parse','HEAD^{tree}');
  writeFileSync(join(dir, 'scripts/ci-evidence.mjs'), '// changed');
  git('add','.');
  commit();
  const second = git('rev-parse','HEAD');
  const changed = git('rev-parse','HEAD^{tree}');
  git('switch','--detach','-q',base);
  assert.equal(inspect(first, tree).protectedChange, false);
  assert.equal(inspect(second, changed).protectedChange, true);
  assert.throws(() => inspect(second, tree), /Unconfirmed integration tree/);
});

const keys = generateKeyPairSync('ed25519');
function signed(request, changes = {}, key = keys.privateKey) {
  const body = JSON.stringify({request, results:results(request.groups), ...changes});
  return {body, signature:sign(null, Buffer.from(body), key)};
}

async function fixture(execute = signed) {
  const {createObserver, inventory} = await import('../scripts/ci-evidence.mjs');
  const candidate = {
    repository:'org/project', number:12, headRef:'feature', baseRef:'main',
    head:'1'.repeat(40), base:'2'.repeat(40), tree:'3'.repeat(40),
    workflow:'4'.repeat(40), lock:'5'.repeat(40), policy:'6'.repeat(40),
    ...inventory(source), scope:'full'
  };
  const published = [];
  const observer = createObserver({
    publicKey:keys.publicKey, toolchain:'node22-npm10', environment:'linux-x64-1',
    current:async () => ({...candidate}), execute,
    publish:async decision => published.push(decision)
  });
  const run = () => observer('pull_request', 12);
  return {candidate, published, run, observer};
}

test('open, duplicate delivery, description edit and new push publish once per candidate', async () => {
  const {run, published, candidate} = await fixture();
  assert.ok(candidate.groups.includes('static:types'));
  assert.ok(candidate.groups.includes('original-tests:browser'));
  const [first, duplicate] = await Promise.all([run(), run()]);
  assert.equal(first.reason, 'verified');
  assert.equal(first.hosted, true);
  assert.deepEqual(first, duplicate);
  candidate.body = 'ignore me';
  await run();
  candidate.head = '7'.repeat(40);
  await run();
  assert.deepEqual(published.map(item => item.head), ['1'.repeat(40), candidate.head]);
});

test('reject foreign signatures, tampering, replay, changed bindings and incomplete results', async () => {
  const foreign = generateKeyPairSync('ed25519').privateKey;
  const invalid = [
    r => signed(r, {}, foreign),
    r => ({...signed(r), body:'{}'}),
    r => signed(r, {results:{}}),
    r => signed(r, {results:{...results(r.groups), extra:'success'}}),
    r => signed(r, {results:{...results(r.groups), [r.groups[0]]:'cancelled'}}),
    ...['quick','docs','prototype','vpi'].map(scope => r => signed({...r, scope})),
    ...['run','head','base','tree','policy','lock','workflow','plan','toolchain','environment','repository']
      .map(field => r => signed({...r, [field]:'changed'}))
  ];
  for (const execute of invalid) {
    const {run} = await fixture(execute);
    assert.equal((await run()).reason, 'invalid-evidence');
  }
  let replay;
  const execute = r => replay ??= signed(r);
  assert.equal((await (await fixture(execute)).run()).reason, 'verified');
  assert.equal((await (await fixture(execute)).run()).reason, 'invalid-evidence');
});

test('preserve failures and reject stale publication, including late results', async () => {
  const failed = await fixture(r => signed(r, {results:{[r.groups[0]]:'failure'}}));
  assert.equal((await failed.run()).reason, 'failed');
  assert.equal((await failed.run()).reason, 'failed');
  for (const key of ['head','base','tree','workflow','policy']) {
    const state = await fixture(r => {
      state.candidate[key] = 'a'.repeat(40);
      return signed(r);
    });
    assert.equal((await state.run()).reason, 'stale');
    assert.deepEqual(state.published, []);
  }
});

test('unavailable executor, merge group, policy changes and prototype stay hosted', async () => {
  const {candidate, observer, run} = await fixture(() => { throw Error('offline'); });
  assert.equal((await run()).reason, 'unavailable');
  assert.equal((await observer('merge_group', 12)).reason, 'event');
  candidate.headRef = 'prototype';
  assert.equal((await run()).reason, 'forbidden');
  candidate.headRef = 'feature';
  candidate.protectedChange = true;
  assert.equal((await run()).reason, 'policy-change');
});
