import test from 'node:test';
import assert from 'node:assert/strict';
import {normalize, compare} from '../../scripts/coverage/report.mjs';

function makeReport(root, file, source, coveredLineRange, stmtHits = 1) {
  const lines = source.split('\n');
  const [startLine, endLine] = coveredLineRange;
  const raw = {
    [root + '/' + file]: {
      statementMap: {
        '0': {
          start: {line: startLine, column: 0},
          end: {line: endLine, column: lines[endLine - 1].length}
        }
      },
      fnMap: {
        '0': {
          name: 'greet',
          loc: {start: {line: 1, column: 0}, end: {line: endLine, column: lines[endLine - 1].length}}
        }
      },
      branchMap: {},
      s: {'0': stmtHits},
      f: {'0': stmtHits},
      b: {}
    }
  };
  return normalize(root, [{file, runtime: 'shared', source}], raw);
}

test('deleting comment-only lines inside a covered range does not report disappeared obligations', () => {
  const root = process.cwd();
  const file = 'shared/example-comment-deletion.js';
  const beforeSource = [
    'export function greet(name) {',
    '  // Old explanatory comment line 1',
    '  // Old explanatory comment line 2',
    '  return "hi " + name;',
    '}'
  ].join('\n');
  const afterSource = [
    'export function greet(name) {',
    '  return "hi " + name;',
    '}'
  ].join('\n');

  const before = makeReport(root, file, beforeSource, [1, 5], 1);
  const after = makeReport(root, file, afterSource, [1, 3], 1);
  const result = compare(before, after);
  assert.deepEqual(result.failures, []);
});

test('losing coverage on an executable line still fails regression check', () => {
  const root = process.cwd();
  const file = 'shared/example-comment-deletion.js';
  const source = [
    'export function greet(name) {',
    '  // Comment stays',
    '  return "hi " + name;',
    '}'
  ].join('\n');

  const before = makeReport(root, file, source, [1, 4], 1);
  const after = makeReport(root, file, source, [1, 4], 0);
  const result = compare(before, after);
  assert.ok(result.failures.some(f => f.reason === 'previously covered obligation regressed'));
});
