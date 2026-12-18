import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectIntegrityRun, renderIntegrityEvidence} from '../scripts/test-integrity-report.mjs';
import {auditFiles, renderHtml} from '../scripts/protected-code-audit.mjs';

const revision = {number: 12, head: 'a'.repeat(40), base: 'b'.repeat(40)};
const candidate = 'c'.repeat(40);
const run = {id: 123, run_attempt: 2, head_sha: revision.head, conclusion: 'success', status: 'completed', event: 'pull_request'};
const suites = ['acceptance', 'policies', 'tests', 'browser', 'comment-sync', 'media', 'offline', 'classroom', 'accessibility'];
const job = (name, id) => ({name, id, run_id: run.id, run_attempt: run.run_attempt,
  head_sha: revision.head, status: 'completed', conclusion: 'success'});
const jobs = [...suites.map((name, i) => job('Original tests (' + name + ')', i + 1)),
  job('Red-green regression evidence', 10), job('PR acceptance', 11)];
const declaration = {kind: 'behavior', paths: ['web/app.js'], reason: 'Correct behavior',
  name: 'works', message: 'RED-GREEN: works', browser: 'none',
  manifest: 'tests/red-green/works.json', test: 'tests/red-green/works.test.js'};
const reason = {kind: 'refactor', paths: ['web/other.js'], reason: '<script>review</script>',
  manifest: 'tests/red-green/refactor.json'};
const preparation = {base: revision.base, candidate, overlaidPaths: ['web/app.js']};
const exception = {head: revision.head, base: revision.base, approvalComment: 44,
  reason: 'Owner approved rule change', replacedOriginalTestFiles: ['tests/changed.test.js']};
const timestamp = value => value.split('\n').map(line => '2026-12-17T02:00:00.0000000Z ' + line).join('\n');
const json = value => timestamp(JSON.stringify(value, null, 2));
const redLine = 'RED: expected assertion failed on base — ' + declaration.test;
const greenLine = 'GREEN: identical test passed on candidate — ' + declaration.test;
const logs = id => id === 10 ? [json({base: revision.base, candidate, declarations: [declaration, reason]}),
  timestamp(redLine), timestamp(greenLine)].join('\n') : [json(preparation), json(exception)].join('\n');
const inspect = (list = jobs, readLog = logs, current = run) =>
  inspectIntegrityRun({run: current, revision, jobs: list, readLog, repository: 'owner/repo'});

test('report shows exact-attempt job results, applied exceptions, red-green outcomes and reasons', async () => {
  const evidence = await inspect();
  assert.equal(evidence.gate.conclusion, 'success');
  assert.equal(evidence.original.length, 9);
  assert.ok(evidence.original.every(row => row.verified && row.exception.approvalComment === 44));
  assert.equal(evidence.redGreen.verified, true);
  assert.equal(evidence.redGreen.proofs[0].red, true);
  assert.equal(evidence.redGreen.proofs[0].green, true);
  assert.equal(evidence.redGreen.proofs[1].kind, 'refactor');
  const html = renderIntegrityEvidence(evidence, revision);
  assert.match(html, /Original tests/);
  assert.match(html, /tests\/changed.test.js/);
  assert.match(html, /RED-GREEN: works/);
  assert.ok(html.includes('&lt;script&gt;review&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('/actions/runs/123/job/10'));
  const full = renderHtml({...auditFiles([], 0), integrity: evidence}, revision);
  assert.match(full, /Red-green evidence/);
  assert.match(full, /Protected Code Integrity Audit/);
});

test('missing jobs, wrong attempt, wrong base and absent log markers are never shown as verified passes', async () => {
  const list = jobs.filter(row => row.id !== 1).map(row => row.id === 2 ? {...row, run_attempt: 1} : row);
  const evidence = await inspect(list, id => {
    if (id === 3) return [json({...preparation, base: 'd'.repeat(40)}), json(exception)].join('\n');
    if (id === 4) throw Error('expired logs');
    if (id === 10) return json({base: revision.base, candidate, declarations: [declaration]});
    return logs(id);
  });
  assert.equal(evidence.original[0].conclusion, 'missing');
  assert.equal(evidence.original[1].verified, false);
  assert.equal(evidence.original[2].verified, false);
  assert.equal(evidence.original[3].verified, false);
  assert.equal(evidence.redGreen.proofs[0].red, false);
  assert.equal(evidence.redGreen.proofs[0].green, false);
  assert.match(renderIntegrityEvidence(evidence, revision), /not verified/i);
});

test('no exception and no applicable proofs differ from missing evidence; failed gate stays failed', async () => {
  const list = jobs.map(row => row.id === 11 ? {...row, conclusion: 'failure'} : row);
  const evidence = await inspect(list, id => id === 10 ?
    json({base: revision.base, candidate, declarations: []}) :
    [json(preparation), json({...exception, approvalComment: null, reason: null, replacedOriginalTestFiles: []})].join('\n'));
  assert.equal(evidence.gate.conclusion, 'failure');
  assert.equal(evidence.original[0].exception.approvalComment, null);
  assert.deepEqual(evidence.redGreen.proofs, []);
  const html = renderIntegrityEvidence(evidence, revision);
  assert.match(html, /No exception applied/);
  assert.match(html, /No behavioral proofs declared/);
  assert.match(html, /failure/);
});

test('ambiguous evidence and stale head are not silently certified', async () => {
  const evidence = await inspect(jobs, id => id === 1 ? logs(id) + '\n' + json(exception) : logs(id));
  assert.equal(evidence.original[0].verified, false);
  const stale = await inspect(jobs, logs, {...run, head_sha: 'd'.repeat(40)});
  assert.equal(stale.gate.conclusion, 'unavailable');
  assert.match(renderIntegrityEvidence(stale, revision), /not verified/i);
});
