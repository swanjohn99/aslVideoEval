import test from 'node:test';
import assert from 'node:assert/strict';
import {compare} from '../../scripts/coverage/report.mjs';

const source = 'const result = flag ? allow() : deny();\n';
const start = source.indexOf('?'), split = source.indexOf(':'), end = source.indexOf(';');
const branch = (key, from, to, hits) => ({key, hits, line: 1, anchor: source.slice(from, to), loc: {start: {line: 1, column: from}, end: {line: 1, column: to}}});
const report = branches => ({files: [{file: 'web/example.js', source, decisions: [], unmeasuredDecisions: [], lines: [], functions: [], branches}]});

test('finer explicit V8 ranges preserve a missing parent without inventing branch outcomes', () => {
  const before = report([branch('old-parent', start, end, 1)]);
  const left = branch('left-outcome', start, split, 1), right = branch('right-outcome', split, end, 1);
  const result = compare(before, report([left, right]));
  assert.deepEqual(result.failures, []);
  assert.equal(result.retainedBranches.length, 1);
  for (const branches of [[left, {...right, hits: 0}], [left], [branch('containing-module', 0, source.length - 1, 1)], [branch('containing-module', 0, source.length - 1, 1), {...right, hits: 0}]]) {
    assert.ok(compare(before, report(branches)).failures.length, 'missing or zero specific outcomes cannot borrow parent/module hits');
  }
});

 test('detailed V8 inheritance stays within its lexical function and honors explicit zeros', () => {
  const old = {...branch('old', start, end, 1), precise: true, scope: 'function-a'};
  const parent = {...branch('detailed-parent', 0, source.length - 1, 1), precise: true, scope: 'function-a'};
  assert.deepEqual(compare(report([old]), report([parent])).failures, []);
  for (const alternative of [{...parent, scope: '<module>'}, {...parent, precise: false}]) assert.ok(compare(report([old]), report([alternative])).failures.length);
  assert.ok(compare(report([old]), report([parent, {...branch('uncovered-outcome', split, end, 0), precise: true, scope: 'function-a'}])).failures.length);
});

test('splitting preserves only the baseline tokens that were actually covered', () => {
  const parent = branch('baseline-parent', start, end, 1);
  const uncovered = branch('baseline-uncovered-left', start, split, 0);
  const covered = branch('candidate-covered-right', split, end, 1);
  const before = report([parent, uncovered]);
  assert.deepEqual(compare(before, report([covered])).failures, [], 'an explicitly uncovered baseline child is not lost covered work');
  assert.ok(compare(before, report([])).failures.length, 'losing the covered outcome still fails');
  assert.ok(compare(before, report([{...covered, hits: 0}])).failures.length, 'an explicitly zero candidate outcome still fails');
});
