import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const runner = new URL('../scripts/offline-runner.mjs', import.meta.url).href;
function probe(t, body, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'offline-runner-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  writeFileSync(join(cwd,'future.test.mjs'), "import test from 'node:test';\n" + body);
  writeFileSync(join(cwd,'probe.mjs'), `import {runOffline} from '${runner}';
    ${options.interrupt ? "import {existsSync} from 'node:fs'; const poll=setInterval(()=>{ if(existsSync('pid')) { clearInterval(poll); setTimeout(()=>process.emit('SIGINT'),900); } },50).unref();" : ""}
    process.exitCode = await runOffline(['--test','*.test.mjs'], ${JSON.stringify(options)});`);
  const result = spawnSync(process.execPath,['probe.mjs'], {
    cwd, encoding:'utf8', timeout:30000, env:{...process.env, NODE_TEST_CONTEXT:undefined, HEADED:'1', ASL_BROWSER_VERBOSE:'0'}
  });
  assert.ifError(result.error);
  return {...result, cwd, log:result.stdout+result.stderr};
}

test('offline discovery runs new tests once with live names, timing and independent headed mode', t => {
  const result = probe(t,`test('future case', () => {
    if (process.env.HEADED !== '1' || process.env.ASL_BROWSER_VERBOSE !== '0') throw Error('flags');
  });`);
  assert.equal(result.status,0,result.log);
  assert.equal(result.log.match(/START .*future case/g)?.length,1,result.log);
  assert.match(result.log,/END .*future case.*ms/);
});

test('offline failures stay failures', t => {
  const result = probe(t,"test('broken', () => { throw Error('sentinel'); });");
  assert.equal(result.status,1);
  assert.match(result.log,/sentinel/);
});

for (const phase of ['body','teardown','interrupt']) {
  test('offline supervisor stops stalled '+phase+' and its child', t => {
    const result = probe(t,`import {spawn} from 'node:child_process';
      import {writeFileSync} from 'node:fs';
      test('stuck ${phase}', async t => {
        const child = spawn(process.execPath,['-e','setInterval(()=>{},1000)']);
        writeFileSync('pid',String(child.pid));
        const hang = () => new Promise(()=>{});
        ${phase === 'teardown' ? 't.after(hang);' : 'await hang();'}
      });`, {limit:2500, heartbeat:500, interrupt:phase==='interrupt'});
    assert.equal(result.status,1,result.log);
    assert.match(result.log,/ACTIVE .*stuck/);
    assert.match(result.log,phase==='interrupt' ? /SIGINT/ : /timeout.*stuck/);
    const pid = Number(readFileSync(join(result.cwd,'pid'),'utf8'));
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  });
}

test('offline cleanup continues after a rejected and a stuck close', async () => {
  const {cleanup} = await import('../scripts/offline-lifecycle.mjs');
  const seen = [];
  await assert.rejects(cleanup([
    ['context',()=>{throw Error('first');}],
    ['browser',()=>new Promise(()=>{})],
    ['server',()=>seen.push('server')],
    ['directory',()=>seen.push('directory')]
  ],50), /context.*browser/);
  assert.deepEqual(seen,['server','directory']);
});

test('late server acquisition closes the resource after reporting timeout', async () => {
  const {acquire} = await import('../scripts/offline-lifecycle.mjs');
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await assert.rejects(acquire('start server', () => pending, 50), /start server timeout/);
  const closed = Promise.withResolvers();
  release({close:closed.resolve});
  await closed.promise;
});

test('offline suite budget fails even if the individual deadline has not elapsed', t => {
  const result = probe(t, "test('suite budget', () => new Promise(()=>setInterval(()=>{},1000)));",
    {budget:3000, limit:60000});
  assert.equal(result.status,1,result.log);
  assert.match(result.log,/suite timeout after 3000ms/);
});

test('low-memory workers respect CPU limits and explicit benchmark width', async () => {
  const {workerArgs} = await import('../scripts/offline-runner.mjs');
  const glob = 'tests/functional-sync/browser/*.test.js';
  assert.deepEqual(workerArgs([glob],8,1024**3),['--test-concurrency=2',glob]);
  assert.deepEqual(workerArgs([glob],2,1024**3),[glob]);
  assert.deepEqual(workerArgs([glob],4,8*1024**3),[glob]);
  assert.deepEqual(workerArgs(['--test-concurrency=1',glob],8,1024**3),['--test-concurrency=1',glob]);
});

test('offline workflow and preflight retain the same discoverable command', async () => {
  const {parse} = await import('yaml');
  const {originalCommands} = await import('../scripts/original-test-integrity.mjs');
  const {argumentsFor} = await import('../scripts/preflight-plan.mjs');
  const workflow = parse(readFileSync('.github/workflows/pr-acceptance.yml','utf8'));
  const command = originalCommands(workflow,'offline').at(-1);
  assert.equal(command,'npm run test:sync:browser');
  assert.equal(argumentsFor(command).at(-1),'test:sync:browser');
  assert.match(JSON.parse(readFileSync('package.json','utf8')).scripts['test:sync:browser'],
    /offline-runner\.mjs node --test tests\/functional-sync\/browser\/\*\.test\.js$/);
});
