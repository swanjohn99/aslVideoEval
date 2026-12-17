import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {htmlReport} from '../../scripts/coverage/html.mjs';
import {compare} from '../../scripts/coverage/report.mjs';

test('HTML exposes exact revisions, runtime evidence, changed obligations and escaped clickable source', t => {
  const output = mkdtempSync(join(tmpdir(), 'coverage-html-'));
  t.after(() => rmSync(output, {recursive: true, force: true}));
  const metric = {covered: 1, total: 1, percent: 100};
  const coverage = {lines: metric, branches: metric, functions: metric};
  const file = {file: 'web/example.js', source: 'const x = "<script>";', coverage, lines: [{line: 1, hits: 1, nodeHits: 1, browserHits: 2}]};
  const report = {files: [file]};
  htmlReport(output, {base: 'base-revision', candidate: 'candidate-revision', tests: ['scenario']}, report, report, report, {failures: [{file: file.file, line: 1, metric: 'branches', reason: 'lost evidence'}], changed: [{file: file.file, total: 1, covered: 0}]});
  const html = readFileSync(join(output, 'coverage.html'), 'utf8');
  for (const text of ['base-revision', 'candidate-revision', 'scenario', 'Node', 'Chromium', 'Combined', 'N:1 B:2', '#web/example.js-L1', 'lost evidence', '&lt;script&gt;']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<script>'));
  assert.ok(readFileSync(join(output, 'summary.md'), 'utf8').includes('FAILED'));
});

test('comparison rejects incompatible Node and Chromium runtime revisions', () => {
  const report = {tool: 'c8/V8', version: '12', nodeVersion: '22.1', runtimeVersions: {chromium: 'one'}, files: []};
  assert.throws(() => compare(report, {...report, runtimeVersions: {chromium: 'two'}}), /tool mismatch/);
  assert.throws(() => compare(report, {...report, nodeVersion: '22.2'}), /tool mismatch/);
});
