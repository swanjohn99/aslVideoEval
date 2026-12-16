import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {auditFiles, classify, protectedPath, renderHtml, renderSummary} from '../scripts/protected-code-audit.mjs';

const file = (filename, status = 'modified', extra = {}) =>
  ({filename, status, additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new', ...extra});
const revision = {number: 12, head: 'a'.repeat(40), base: 'b'.repeat(40)};

test('normal runtime files are ignored; enforcement paths are protected', () => {
  assert.equal(classify(file('web/app.js')), null);
  for (const path of ['tests/a.test.js', 'tests/helpers/a.js', '.github/workflows/pr-acceptance.yml',
    'scripts/protected-code-audit.mjs', 'config/quality/workflow.json', 'package.json',
    'slide-recorder/package-lock.json', '.dependency-cruiser.json', 'eslint.config.js',
    'docs/business-rules.md', 'AGENTS.md', '.github/CODEOWNERS']) {
    assert.ok(protectedPath(path), path);
    assert.equal(classify(file(path)).level, 'review', path);
  }
});

test('new tests are informational unless suspicious; existing edits, deletions and renames warn', () => {
  assert.equal(classify(file('tests/new.test.js', 'added')).level, 'info');
  assert.equal(classify(file('tests/new.test.js', 'added', {patch: '+test.skip("x", fn)'})).level, 'review');
  assert.equal(classify(file('tests/a.test.js', 'removed')).level, 'review');
  assert.equal(classify(file('web/moved.js', 'renamed', {previous_filename: 'tests/a.test.js'})).level, 'review');
  assert.equal(classify(file('tests/moved.test.js', 'renamed', {previous_filename: 'web/a.js'})).level, 'review');
  assert.equal(classify(file('tests/helpers/new.js', 'added')).level, 'review');
});

test('heuristics flag removed assertions, test declarations, skipped tests and unavailable patches', () => {
  const item = classify(file('tests/a.test.js', 'modified', {
    patch: '@@ -1,2 +1 @@\n-test("x", fn);\n-assert.equal(a, b);\n+test.skip("x", fn);'
  }));
  assert.equal(item.signals.length, 3);
  assert.match(classify(file('tests/a.test.js', 'modified', {patch: undefined})).signals[0], /No text patch/);
});

test('audit never treats incomplete or malformed file inventories as clean', () => {
  assert.throws(() => auditFiles([], 1), /Incomplete/);
  assert.throws(() => auditFiles([], 3001), /Incomplete/);
  assert.throws(() => auditFiles([file('tests/a.test.js', 'renamed')], 1), /Invalid/);
  assert.throws(() => auditFiles([file('a'), file('a')], 2), /Duplicate/);
  assert.deepEqual(auditFiles([file('web/app.js')], 1), {total: 1, findings: [], review: 0});
});

test('HTML and summary escape untrusted filenames and patch text', () => {
  const report = auditFiles([file('tests/<script>@someone|.test.js', 'modified', {
    patch: '+<script>alert(1)</script>'
  })], 1);
  const html = renderHtml(report, revision);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  const summary = renderSummary(report, revision);
  assert.ok(!summary.includes('@someone'));
  assert.ok(summary.includes('&#124;'));
  assert.match(summary, /Review needed/);
});

test('privileged workflow uses only trusted base code and cannot execute candidate scripts', () => {
  const workflow = parse(readFileSync('.github/workflows/protected-code-audit.yml', 'utf8'));
  assert.deepEqual(workflow.on.pull_request_target.branches, ['main']);
  assert.ok(!workflow.on.pull_request && !workflow.on.push);
  assert.deepEqual(workflow.permissions, {contents: 'read', 'pull-requests': 'write'});
  const steps = workflow.jobs.audit.steps;
  const checkout = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.length, 1);
  assert.equal(checkout[0].with.ref, '$' + '{{ github.event.pull_request.base.sha }}');
  assert.equal(checkout[0].with['persist-credentials'], false);
  assert.ok(steps.some(step => step.run === 'node scripts/protected-code-audit.mjs'));
  assert.ok(!steps.some(step => /npm (?:ci|install|run)|head\.sha/.test(step.run ?? '')));
  assert.ok(steps.some(step => step.uses?.startsWith('actions/upload-artifact@') &&
    step.with['if-no-files-found'] === 'error'));
});
