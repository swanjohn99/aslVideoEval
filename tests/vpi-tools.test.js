import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import * as cycle from '../scripts/prototype-cycle.mjs';
import * as exceptions from '../scripts/original-test-exceptions.mjs';

const expected = 'a'.repeat(40), integrated = 'b'.repeat(40), main = 'c'.repeat(40);
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vpi-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test('direct refresh requires explicit confirmation, checks both PR directions and freezes only the verified head', async () => {
  assert.equal(typeof cycle.directRefresh, 'function', 'Missing owner-confirmed refresh');
  const inputs = {expected_sha:expected, integrated_sha:integrated, no_unresolved_work:'true'};
  for (const scenario of ['unconfirmed','invalid','incoming','outgoing','failed','moved','conflict','missing','existing']) {
    const writes = [];
    const api = {
      head:async () => scenario === 'moved' ? main : expected,
      integration:async () => { if (scenario === 'failed') throw Error('failed'); },
      open:async direction => scenario === direction,
      accepted:async () => scenario === 'conflict' ? main : scenario === 'missing' && !writes.length ? null : expected,
      freeze:async sha => writes.push(sha)
    };
    const request = {...inputs};
    if (scenario === 'unconfirmed') request.no_unresolved_work = 'false';
    if (scenario === 'invalid') request.integrated_sha = 'HEAD';
    const run = () => cycle.directRefresh(request, main, api);
    if (['missing','existing'].includes(scenario)) {
      assert.equal((await run()).frozen, expected);
    } else await assert.rejects(run);
    assert.deepEqual(writes, scenario === 'missing' ? [expected] : [], scenario);
  }
});

test('draft exception includes only eligible modified tests in stable order and rejects empty reasons', t => {
  assert.equal(typeof exceptions.draftException, 'function', 'Missing exception draft');
  const cwd = temporary(t);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',...args], {cwd,encoding:'utf8'}).trim();
  git('init','-b','main');
  mkdirSync(join(cwd,'tests'));
  const change = (name, value) => writeFileSync(join(cwd,'tests',name), value+'\n');
  const files = ['z.test.js','a.test.mjs','helper.js'];
  for (const file of files) change(file,'before');
  git('add','.'); git('commit','-m','base');
  const base = git('rev-parse','HEAD');
  for (const file of [...files,'new.test.js']) change(file,'after');
  git('add','.'); git('commit','-m','head');
  const head = git('rev-parse','HEAD');
  assert.throws(() => exceptions.draftException(cwd,base,' '), /reason/);
  assert.deepEqual(exceptions.draftException(cwd,base,'updated'), {
    base,head,reason:'updated',paths:['tests/a.test.mjs','tests/z.test.js']
  });
});

test('disposable cleanup preserves linked dependencies and tolerates incomplete setup', async t => {
  const {removeSnapshot} = await import('../scripts/remove-snapshot.mjs');
  const dir = temporary(t);
  const modules = join(dir,'dependencies');
  mkdirSync(modules);
  writeFileSync(join(modules,'keep'),'safe');
  for (const linked of [false,true]) {
    const snapshot = join(dir,'snapshot');
    mkdirSync(snapshot);
    if (linked) symlinkSync(modules,join(snapshot,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
    removeSnapshot(snapshot);
    assert.equal(existsSync(snapshot),false);
    assert.equal(readFileSync(join(modules,'keep'),'utf8'),'safe');
  }
});

test('functional worker with a leaked timer reports its file and exits unsuccessfully', t => {
  const file = join(temporary(t),'leaked.test.js');
  writeFileSync(file, "setInterval(() => {}, 1000);");
  const result = spawnSync(process.execPath,['--input-type=module','-e',
    "import {watchWorker} from './scripts/functional-timeout.mjs'; watchWorker(40); await import('node:url').then(({pathToFileURL}) => import(pathToFileURL(process.argv[1])));",
    resolve(file)], {encoding:'utf8',timeout:5000,env:{...process.env,NODE_TEST_CONTEXT:''}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/Functional timeout.*leaked\.test\.js/);
});
