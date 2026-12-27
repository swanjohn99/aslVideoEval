import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {schedule, capacity, withLease, verifyResults} from '../scripts/ci-parallel.mjs';
import {parse} from 'yaml';
import {plan, requiredJobs} from '../scripts/preflight-plan.mjs';
import {originalCommands} from '../scripts/original-test-integrity.mjs';

const groups = new Map([['static',['a','b']],['browser',['c']],['lint-architecture',['d']],['coverage',['e']]]);

test('the same revision supplies identical serial and parallel candidate inventories', async () => {
  const workflow = parse(readFileSync('.github/workflows/pr-acceptance.yml','utf8'));
  const jobs = plan(workflow, originalCommands);
  const required = requiredJobs(workflow).filter(job => job !== 'original-tests');
  for (const width of [1,2]) {
    const seen = new Map();
    const results = await schedule(jobs,width,async (job,command) => {
      if (!seen.has(job)) seen.set(job,[]);
      seen.get(job).push(command);
      return true;
    });
    assert.deepEqual(seen,jobs);
    verifyResults(required,results);
  }
});

test('bounded scanner overlap preserves order and failures and excludes nested workers', async () => {
  for (const width of [1,2]) {
    let active = 0, maximum = 0;
    const seen = [];
    const results = await schedule(groups, width, async (job, command) => {
      maximum = Math.max(++active, maximum);
      if (job === 'browser' || job === 'coverage') assert.equal(active, 1);
      seen.push(command);
      await delay(10);
      active--;
      return command !== 'a';
    });
    assert.equal(maximum, width);
    assert.ok(seen.indexOf('a') < seen.indexOf('b'));
    assert.deepEqual(seen.sort(), ['a','b','c','d','e']);
    assert.equal(results.static.passed,false);
    assert.equal(results.browser.passed,true);
    assert.throws(() => verifyResults([...groups.keys()],results), /static/);
    assert.throws(() => verifyResults(['missing'],results), /missing/);
  }
});

test('low resources, cancellation and crashed tasks fail safely', async () => {
  assert.equal(capacity(2, 20 * 2 ** 30), 1);
  assert.equal(capacity(16, 2 ** 30), 1);
  assert.equal(capacity(8, 10 * 2 ** 30), 2);
  const controller = new AbortController();
  const commands = [];
  await assert.rejects(schedule(groups, 1, async (_, command) => {
    commands.push(command);
    controller.abort();
    return true;
  }, controller.signal), /abort/i);
  assert.deepEqual(commands,['a']);
  let drained = false;
  await assert.rejects(schedule(groups, 2, async job => {
    if (job === 'static') throw Error('crashed');
    await delay(15);
    drained = true;
    return true;
  }), /crashed/);
  assert.ok(drained);
});

test('separate checkout processes share one lease and recover after interruption', async t => {
  const root = mkdtempSync(join(tmpdir(),'scheduler-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const lock = join(root,'lease');
  const module = new URL('../scripts/ci-parallel.mjs',import.meta.url);
  const code = `import {withLease} from '${module}';
    await withLease(async () => { process.send('ready'); await new Promise(() => setInterval(() => {},1000)); },process.argv[1]);`;
  const cwd = join(root,'other');
  mkdirSync(cwd);
  const child = spawn(process.execPath,['--input-type=module','-e',code,lock],{cwd,stdio:['ignore','ignore','inherit','ipc']});
  const stopped = once(child,'exit');
  try {
    assert.deepEqual(await Promise.race([once(child,'message'), stopped]), ['ready',undefined]);
    const controller = new AbortController();
    const waiting = withLease(() => assert.fail('lease overlap'),lock,controller.signal);
    await delay(100);
    controller.abort();
    await assert.rejects(waiting,/abort/i);
  } finally {
    child.kill();
    await stopped;
  }
  assert.equal(await withLease(() => 'recovered',lock),'recovered');
});
