import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {auditFiles, classify, protectedPath, renderHtml, renderSummary, fullPatch, selectAuditPr, categoryCounts} from '../scripts/protected-code-audit.mjs';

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

test('privileged workflow uses trusted default branch and publishes unzipped HTML before advisory failure', () => {
  const workflow = parse(readFileSync('.github/workflows/protected-code-audit.yml', 'utf8'));
  assert.deepEqual(workflow.on.workflow_run, {workflows: ['PR acceptance checks'], types: ['completed']});
  assert.ok(!workflow.on.pull_request && !workflow.on.pull_request_target && !workflow.on.push);
  assert.deepEqual(workflow.permissions, {contents: 'read', actions: 'read', 'pull-requests': 'write'});
  const steps = workflow.jobs.audit.steps;
  const checkout = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.length, 1);
  assert.equal(checkout[0].with.ref, '$' + '{{ github.sha }}');
  assert.equal(checkout[0].with['persist-credentials'], false);
  assert.equal(checkout[0].with['fetch-depth'], 0);
  assert.ok(steps.some(step => step.run === 'node scripts/protected-code-audit.mjs'));
  assert.ok(!steps.some(step => /npm (?:ci|install|run)|head\.sha/.test(step.run ?? '')));
  const upload = steps.findIndex(step => step.uses === 'actions/upload-artifact@v7');
  assert.ok(upload >= 0);
  assert.equal(steps[upload].with.archive, false);
  assert.equal(steps[upload].with['if-no-files-found'], 'error');
  assert.match(steps[upload].with.path, /protected-code-audit\.html$/);
  const link = steps.findIndex(step => step.env?.REPORT_URL);
  assert.ok(link > upload);
  assert.equal(steps[link].env.REPORT_URL, '$' + '{{ steps.report.outputs.artifact-url }}');
  assert.ok(steps.at(-1).run.includes('exit 1'));
  assert.equal(steps.at(-1).if, "steps.audit.outputs.review == 'true'");
});

test('only the current open main PR is audited, never an unrelated or stale head', () => {
  const current = {number: 1, state: 'open', base: {ref: 'main'}, head: {sha: revision.head}};
  assert.equal(selectAuditPr([current], revision.head), current);
  assert.equal(selectAuditPr([current], revision.base), null);
  assert.equal(selectAuditPr([{...current, state: 'closed'}], revision.head), null);
  assert.equal(selectAuditPr([{...current, base: {ref: 'other'}}], revision.head), null);
  assert.throws(() => selectAuditPr([current, {...current, number: 2}], revision.head), /Ambiguous/);
});

test('complete Git patches include exact removed and added lines, even beyond the old excerpt limit', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'protected-audit-'));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  try {
    git('init', '-q');
    git('config', 'user.name', 'Audit Fixture');
    git('config', 'user.email', 'audit@example.invalid');
    mkdirSync(join(cwd, 'tests'));
    const filename = 'tests/large.test.js';
    const path = join(cwd, filename);
    writeFileSync(path, 'old\n' + 'x'.repeat(30000) + '\nold-tail\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(path, 'new\n' + 'y'.repeat(30000) + '\nnew-tail\n');
    git('add', '.');
    git('commit', '-qm', 'candidate');
    const head = git('rev-parse', 'HEAD');
    const patch = fullPatch({filename}, base, head, cwd);
    assert.match(patch, /-old-tail/);
    assert.match(patch, /\+new-tail/);
    const report = auditFiles([file(filename, 'modified', {patch})], 1);
    const html = renderHtml(report, revision);
    assert.ok(html.includes('y'.repeat(30000)));
    assert.ok(html.includes('-old-tail'));
    assert.ok(html.includes('+new-tail'));
    assert.ok(!html.includes('Display truncated'));
    assert.ok(html.includes('class="removed"') && html.includes('class="added"'));
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
});

test('classifies new tests separately from insertions, replacements, deletion and moves', () => {
  const items = [
    file('tests/new.test.js', 'added', {deletions: 0, patch: '@@ -0,0 +1 @@\n+test("new", fn);'}),
    file('tests/existing.test.js', 'modified', {deletions: 0, patch: '@@ -1,0 +2 @@\n+test("new", fn);'}),
    file('tests/existing2.test.js', 'modified', {patch: '@@ -1 +1 @@\n-assert.equal(x, 1);\n+assert.equal(x, 2);'}),
    file('tests/existing3.test.js', 'modified'),
    file('tests/deleted.test.js', 'removed'),
    file('web/moved.js', 'renamed', {previous_filename: 'tests/moved.test.js'})
  ];
  const report = auditFiles(items, items.length);
  assert.deepEqual(report.findings.map(item => item.category), [
    'New test file', 'Additions to existing test', 'Potential test weakening',
    'Existing test changed', 'Test file deleted', 'Test file renamed or moved'
  ]);
  assert.deepEqual(report.findings.map(item => item.level), ['info', 'review', 'review', 'review', 'review', 'review']);
  assert.equal(report.review, 5);
  assert.equal(Object.fromEntries(categoryCounts(report.findings))['New test file'], 1);
  assert.match(renderHtml(report, revision), /Change categories \(file counts\)/);
  assert.match(renderSummary(report, revision), /Additions to existing test: 1/);
});

test('insertions that can alter existing behavior are never silently cleared', () => {
  for (const line of ['test.skip("x", fn)', 'test("x", {skip: reason}, fn)', 'it.only("x", fn)',
    'test("x", {todo: true}, fn)', 'xit("x", fn)', 't.skip("reason")']) {
    const item = classify(file('tests/a.test.js', 'modified', {deletions: 0, patch: '+'
      + line}));
    assert.equal(item.category, 'Potential test weakening', line);
    assert.equal(item.level, 'review', line);
  }
  for (const line of ['return;', 'assert.equal(a, b);', 'mock.method(store, "save", noop);']) {
    const item = classify(file('tests/a.test.js', 'modified', {deletions: 0, patch: '+' + line}));
    assert.equal(item.category, 'Additions to existing test');
    assert.equal(item.level, 'review');
  }
  assert.equal(classify(file('tests/a.test.js', 'added', {patch: 'GIT binary patch\nliteral 1'})).level, 'review');
  assert.equal(classify(file('tests/a.test.js', 'added', {patch: undefined})).level, 'review');
});

test('protects colocated test files, nested fixtures, and nested tooling without misclassifying normal runtime', () => {
  for (const path of ['extension/background.test.js', 'slide-recorder/src/ui/App.test.tsx',
    'slide-recorder/e2e/shell.spec.ts', 'slide-recorder/scripts/launcher-lock.test.mjs']) {
    assert.equal(classify(file(path)).category, 'Existing test changed', path);
  }
  for (const path of ['tests/helpers/dom.js', 'slide-recorder/src/test/setup.ts', 'slide-recorder/e2e/fixture.ts']) {
    assert.equal(classify(file(path)).category, 'Test helper or fixture changed', path);
  }
  for (const path of ['slide-recorder/vite.config.ts', '.github/workflows/pr-acceptance.yml',
    'scripts/original-test-integrity.mjs', 'package-lock.json']) {
    assert.equal(classify(file(path)).category, 'Enforcement or tooling changed', path);
  }
  assert.equal(classify(file('docs/testing-strategy.md')).category, 'Protected guidance changed');
  assert.equal(classify(file('extension/background.js')), null);
  assert.equal(classify(file('slide-recorder/src/ui/App.tsx')), null);
});

test('complete patches distinguish Git headers from source lines beginning with repeated signs', () => {
  const patch = 'diff --git a/tests/a.test.js b/tests/a.test.js\n--- a/tests/a.test.js\n+++ b/tests/a.test.js\n@@ -1 +1 @@\n---counter; assert.equal(a, b);\n+++counter;';
  const item = classify(file('tests/a.test.js', 'modified', {patch}));
  assert.equal(item.category, 'Potential test weakening');
  assert.ok(item.signals.some(signal => signal.includes('Assertion line removed')));
});
