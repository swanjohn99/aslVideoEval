import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import * as cycle from '../scripts/prototype-cycle.mjs';

const zero = '0'.repeat(40);
const mainSha = '1'.repeat(40);
const protoSha = '2'.repeat(40);
const movedSha = '3'.repeat(40);
const ownerLogin = 'repo-owner';

function makeHarness(t, {
  operation = 'freeze',
  ref = 'refs/heads/main',
  eventName = 'workflow_dispatch',
  actor = ownerLogin,
  capturedMain = mainSha,
  mainHead = mainSha,
  protoHead = protoSha,
  frozenTagSha = protoSha,
  compareStatus = 'identical',
  checkRuns = [{id: 10, name: 'PR acceptance', app: {slug: 'github-actions'}, conclusion: 'success'}],
  openPrs = [],
  integrationRecord = undefined,
  rawIntegrationText = undefined,
  updateImpl = null,
  tagAfterFreeze = null,
  protoAfterUpdate = null
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prototype-cycle-auto-sha-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const eventPath = join(dir, 'event.json');
  const summaryPath = join(dir, 'summary.md');
  const recordPath = join(dir, 'prototype-integration.json');
  writeFileSync(eventPath, JSON.stringify({inputs: {operation}}));
  writeFileSync(summaryPath, '');
  if (rawIntegrationText !== undefined) writeFileSync(recordPath, rawIntegrationText);
  else if (integrationRecord !== undefined) writeFileSync(recordPath, JSON.stringify(integrationRecord));

  let currentProto = protoHead;
  const tags = new Map();
  if (frozenTagSha) tags.set('prototype-accepted/' + protoSha, frozenTagSha);
  const calls = [];
  const updates = [];
  const dispatches = [];

  const githubApi = async (endpoint, options = {}) => {
    const method = options.method || 'GET';
    calls.push({method, endpoint});
    if (endpoint === '') return {owner: {login: ownerLogin}, node_id: 'R_synthetic'};
    if (endpoint === 'git/ref/heads/main') return {object: {sha: mainHead}};
    if (endpoint === 'git/ref/heads/prototype') return {object: {sha: currentProto}};
    if (endpoint.startsWith('git/ref/tags/')) {
      const name = endpoint.slice('git/ref/tags/'.length);
      if (!tags.has(name)) throw Error('GitHub deployment coordination failed: 404 ' + endpoint);
      return {object: {sha: tags.get(name)}};
    }
    if (endpoint === 'git/refs' && method === 'POST') {
      const body = JSON.parse(options.body);
      const name = body.ref.replace(/^refs\/tags\//, '');
      tags.set(name, body.sha);
      return {ref: body.ref, object: {sha: body.sha}};
    }
    if (endpoint.startsWith('compare/')) return {status: compareStatus};
    if (endpoint.includes('/check-runs')) return {check_runs: checkRuns};
    if (endpoint.startsWith('pulls?')) return openPrs;
    if (endpoint === 'actions/workflows/deploy-prototype.yml/dispatches' && method === 'POST') {
      const body = JSON.parse(options.body);
      dispatches.push(body);
      return null;
    }
    throw Error('Unexpected GitHub API call: ' + method + ' ' + endpoint);
  };

  const updateRefs = async refs => {
    updates.push(refs);
    if (updateImpl) return updateImpl(refs, {tags, setProto: sha => { currentProto = sha; }});
    for (const refUpdate of refs) {
      if (refUpdate.name.startsWith('refs/tags/')) {
        const name = refUpdate.name.slice('refs/tags/'.length);
        tags.set(name, tagAfterFreeze ?? refUpdate.afterOid);
      } else if (refUpdate.name === 'refs/heads/prototype') {
        currentProto = protoAfterUpdate ?? refUpdate.afterOid;
      }
    }
  };

  return {
    calls,
    updates,
    dispatches,
    readSummary: () => readFileSync(summaryPath, 'utf8'),
    deps: {
      env: {
        GITHUB_REF: ref,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_ACTOR: actor,
        GITHUB_RUN_ID: '42',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_STEP_SUMMARY: summaryPath
      },
      recordPath,
      capturedHead: () => capturedMain,
      githubApi,
      updateRefs
    }
  };
}

test('prototype-cycle workflow exposes only operation input and preserves safeguards', () => {
  const cycleWorkflow = parse(readFileSync('.github/workflows/prototype-cycle.yml', 'utf8'));
  const inputs = cycleWorkflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ['operation']);
  assert.equal(inputs.operation.type, 'choice');
  assert.equal(inputs.operation.required, true);
  assert.deepEqual(inputs.operation.options, ['initialize', 'freeze', 'refresh']);
  assert.deepEqual(cycleWorkflow.concurrency, {
    group: 'still-cloudflare-prototype',
    'cancel-in-progress': false
  });
  assert.match(cycleWorkflow.jobs.cycle.if, /refs\/heads\/main/);

  const deployWorkflow = parse(readFileSync('.github/workflows/deploy-prototype.yml', 'utf8'));
  assert.ok(deployWorkflow.on.workflow_dispatch.inputs.expected_sha,
    'deploy-prototype.yml must keep internal expected_sha verification input');
});

test('freeze automatically captures remote prototype head, creates accepted tag, and reports SHA in summary', async t => {
  assert.equal(typeof cycle.runCycle, 'function', 'runCycle must be exported for SHA-free cycle verification');
  const {updates, dispatches, readSummary, deps} = makeHarness(t, {operation: 'freeze'});
  const result = await cycle.runCycle(deps);
  assert.equal(result.accepted, protoSha);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], [
    {name: 'refs/heads/prototype', beforeOid: protoSha, afterOid: protoSha},
    {name: 'refs/tags/prototype-accepted/' + protoSha, beforeOid: zero, afterOid: protoSha}
  ]);
  assert.equal(dispatches.length, 0);
  assert.match(readSummary(), new RegExp(protoSha));
});

test('freeze fails safely on invalid head, concurrent head change, or tag verification mismatch', async t => {
  assert.equal(typeof cycle.runCycle, 'function', 'runCycle must be exported for SHA-free cycle verification');

  const invalid = makeHarness(t, {operation: 'freeze', protoHead: 'not-a-sha'});
  await assert.rejects(cycle.runCycle(invalid.deps), /prototype head SHA/i);
  assert.equal(invalid.updates.length, 0);
  assert.equal(invalid.readSummary(), '');

  const concurrent = makeHarness(t, {
    operation: 'freeze',
    updateImpl: async () => { throw Error('Atomic ref update failed (beforeOid mismatch)'); }
  });
  await assert.rejects(cycle.runCycle(concurrent.deps), /Atomic ref update failed/);
  assert.equal(concurrent.readSummary(), '');

  const mismatch = makeHarness(t, {operation: 'freeze', tagAfterFreeze: movedSha});
  await assert.rejects(cycle.runCycle(mismatch.deps), /Frozen SHA verification failed/);
  assert.equal(mismatch.readSummary(), '');
});

test('refresh derives accepted SHA from integration record and dispatches deployment with internal captured main SHA', async t => {
  assert.equal(typeof cycle.runCycle, 'function', 'runCycle must be exported for SHA-free cycle verification');
  const {updates, dispatches, readSummary, deps} = makeHarness(t, {
    operation: 'refresh',
    integrationRecord: {
      owner: ownerLogin,
      accepted_sha: protoSha,
      integrated_sha: mainSha,
      unresolved_work: []
    }
  });
  const result = await cycle.runCycle(deps);
  assert.equal(result.accepted, protoSha);
  assert.equal(result.main, mainSha);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], [
    {name: 'refs/tags/prototype-archive/42-1-' + protoSha, beforeOid: protoSha, afterOid: protoSha},
    {name: 'refs/heads/main', beforeOid: mainSha, afterOid: mainSha},
    {name: 'refs/heads/prototype', beforeOid: protoSha, afterOid: mainSha, force: true}
  ]);
  assert.deepEqual(dispatches, [{ref: 'main', inputs: {expected_sha: mainSha}}]);
  assert.match(readSummary(), new RegExp(mainSha));
});

test('refresh refuses missing, invalid, wrong-owner, stale, or unfrozen integration records without falling back to prototype head', async t => {
  assert.equal(typeof cycle.runCycle, 'function', 'runCycle must be exported for SHA-free cycle verification');

  const badCases = [
    {label: 'missing record', options: {}},
    {label: 'malformed json', options: {rawIntegrationText: '{broken'}},
    {label: 'non-object json', options: {rawIntegrationText: 'null'}},
    {label: 'missing accepted_sha', options: {integrationRecord: {owner: ownerLogin, integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'invalid accepted_sha', options: {integrationRecord: {owner: ownerLogin, accepted_sha: 'bad', integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'wrong owner', options: {integrationRecord: {owner: 'other-user', accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'unresolved work', options: {integrationRecord: {owner: ownerLogin, accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: ['pending']}}},
    {label: 'stale prototype head', options: {protoHead: movedSha, integrationRecord: {owner: ownerLogin, accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'unfrozen accepted tag', options: {frozenTagSha: null, integrationRecord: {owner: ownerLogin, accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'open prototype PR', options: {openPrs: [{number: 999}], integrationRecord: {owner: ownerLogin, accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: []}}},
    {label: 'failed PR acceptance', options: {checkRuns: [{id: 10, name: 'PR acceptance', app: {slug: 'github-actions'}, conclusion: 'failure'}], integrationRecord: {owner: ownerLogin, accepted_sha: protoSha, integrated_sha: mainSha, unresolved_work: []}}}
  ];

  for (const {label, options} of badCases) {
    const harness = makeHarness(t, {operation: 'refresh', ...options});
    await assert.rejects(cycle.runCycle(harness.deps), label + ' must be rejected');
    assert.equal(harness.updates.length, 0, label + ' must not mutate refs');
    assert.equal(harness.dispatches.length, 0, label + ' must not dispatch deployment');
    assert.ok(!harness.calls.some(c => c.endpoint === 'git/refs'), label + ' must not create archive tag');
  }
});

test('initialize behavior and owner/main/event authorization guards remain enforced', async t => {
  assert.equal(typeof cycle.runCycle, 'function', 'runCycle must be exported for SHA-free cycle verification');

  const init = makeHarness(t, {operation: 'initialize', protoHead: zero});
  await cycle.runCycle(init.deps);
  assert.equal(init.updates.length, 1);
  assert.deepEqual(init.updates[0], [
    {name: 'refs/heads/main', beforeOid: mainSha, afterOid: mainSha},
    {name: 'refs/tags/prototype-base/' + mainSha, beforeOid: zero, afterOid: mainSha},
    {name: 'refs/heads/prototype', beforeOid: zero, afterOid: mainSha}
  ]);
  assert.deepEqual(init.dispatches, [{ref: 'main', inputs: {expected_sha: mainSha}}]);
  assert.match(init.readSummary(), new RegExp(mainSha));

  for (const guardCase of [
    {ref: 'refs/heads/prototype'},
    {eventName: 'push'},
    {actor: 'someone-else'},
    {mainHead: movedSha},
    {operation: 'unknown'}
  ]) {
    const blocked = makeHarness(t, {operation: 'freeze', ...guardCase});
    await assert.rejects(cycle.runCycle(blocked.deps));
    assert.equal(blocked.updates.length, 0);
    assert.equal(blocked.dispatches.length, 0);
  }
});
