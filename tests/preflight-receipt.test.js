import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {originalCommands} from '../scripts/original-test-integrity.mjs';
import {plan, argumentsFor, requiredJobs} from '../scripts/preflight-plan.mjs';
import {
  buildReceipt,
  formatReceiptBlock,
  extractReceipt,
  verifyReceipt,
  checkLocalGuards
} from '../scripts/preflight-receipt.mjs';

const workflow = () => parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));

test('PR-1: full preflight plan includes build and red-green for 100% parity with PR acceptance', () => {
  const source = workflow();
  const commands = plan(source, originalCommands);
  assert.deepEqual(commands.get('build'), ['npm run build:cloudflare']);
  assert.deepEqual(commands.get('red-green'), ['node scripts/red-green.mjs "$BASE"']);
  assert.deepEqual(argumentsFor('npm run build:cloudflare', 'abc123').slice(-2), ['--silent', 'build:cloudflare']);
  assert.deepEqual(argumentsFor('node scripts/red-green.mjs "$BASE"', 'abc123'), ['scripts/red-green.mjs', 'abc123']);
  const mandatory = requiredJobs(source);
  assert.ok(mandatory.includes('build'));
  assert.ok(mandatory.includes('red-green'));
  assert.ok(mandatory.includes('original-tests'));
  assert.ok(!mandatory.includes('verify-preflight'));
  assert.ok(!mandatory.includes('gate'));
});

test('PR-2: valid full preflight receipt round-trips through PR body and passes verification', () => {
  const expectedJobs = ['acceptance', 'build', 'original-tests', 'red-green'];
  const context = {
    head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    base: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    tree: 'cccccccccccccccccccccccccccccccccccccccc',
    lockHash: 'lock-sha256',
    workflowHash: 'workflow-sha256',
    expectedJobs
  };
  const receipt = buildReceipt({
    ...context,
    checks: Object.fromEntries(expectedJobs.map(job => [job, {passed: true, durationMs: 42}]))
  });
  const prBody = 'Summary of changes.\n\n' + formatReceiptBlock(receipt) + '\n';
  const parsed = extractReceipt(prBody);
  assert.deepEqual(parsed, receipt);
  assert.deepEqual(verifyReceipt(parsed, context), {valid: true});
});

test('PR-3: stale base from parallel main advance fails receipt verification (#528)', () => {
  const expectedJobs = ['acceptance', 'build'];
  const context = {
    head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    base: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    tree: 'cccccccccccccccccccccccccccccccccccccccc',
    lockHash: 'lock-sha256',
    workflowHash: 'workflow-sha256',
    expectedJobs
  };
  const receipt = buildReceipt({
    ...context,
    checks: Object.fromEntries(expectedJobs.map(job => [job, {passed: true, durationMs: 10}]))
  });
  const result = verifyReceipt(receipt, {...context, base: 'dddddddddddddddddddddddddddddddddddddddd'});
  assert.equal(result.valid, false);
  assert.match(result.reason, /base/i);
});

test('PR-4 & PR-6: missing, malformed, quick, prototype, or mismatched receipts fail verification', () => {
  const expectedJobs = ['acceptance', 'build'];
  const context = {
    head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    base: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    tree: 'cccccccccccccccccccccccccccccccccccccccc',
    lockHash: 'lock-sha256',
    workflowHash: 'workflow-sha256',
    expectedJobs
  };
  const valid = buildReceipt({
    ...context,
    checks: Object.fromEntries(expectedJobs.map(job => [job, {passed: true, durationMs: 10}]))
  });

  assert.equal(extractReceipt('No receipt here'), null);
  assert.equal(extractReceipt('<!-- preflight-receipt\n{not-json}\n-->'), null);
  assert.equal(verifyReceipt(null, context).valid, false);

  for (const [label, mutated] of [
    ['quick mode', {...valid, mode: 'quick'}],
    ['prototype mode', {...valid, mode: 'prototype'}],
    ['head mismatch', {...valid, head: '1111111111111111111111111111111111111111'}],
    ['tree mismatch', {...valid, tree: '2222222222222222222222222222222222222222'}],
    ['lock mismatch', {...valid, lockHash: 'other-lock'}],
    ['workflow mismatch', {...valid, workflowHash: 'other-workflow'}],
    ['missing job', {...valid, checks: {acceptance: {passed: true, durationMs: 10}}}],
    ['failed job', {...valid, checks: {acceptance: {passed: true, durationMs: 10}, build: {passed: false, durationMs: 10}}}]
  ]) {
    const result = verifyReceipt(mutated, context);
    assert.equal(result.valid, false, label + ' must fail verification');
    assert.ok(result.reason, label + ' must include a failure reason');
  }
});

test('PR-5: fail-fast local guards report exact remediation for dirty tree, stale base, and stale setup', () => {
  assert.deepEqual(
    checkLocalGuards({dirty: false, base: 'aaa', targetCommit: 'aaa', stampMatches: true, depsPresent: true}),
    []
  );
  const errors = checkLocalGuards({dirty: true, base: 'aaa', targetCommit: 'bbb', stampMatches: false, depsPresent: false});
  assert.equal(errors.length, 3);
  assert.ok(errors.some(e => /commit/i.test(e)));
  assert.ok(errors.some(e => /git fetch|update/i.test(e)));
  assert.ok(errors.some(e => /preflight:setup/i.test(e)));
});

test('workflow scanner config includes pinned macOS actionlint checksums for local parity', () => {
  const config = JSON.parse(readFileSync('config/quality/workflow.json', 'utf8'));
  assert.match(config.darwinArm64Sha256 || '', /^[a-f0-9]{64}$/);
  assert.match(config.darwinAmd64Sha256 || '', /^[a-f0-9]{64}$/);
});
