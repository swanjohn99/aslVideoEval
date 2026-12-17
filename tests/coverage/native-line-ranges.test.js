import test from 'node:test';
import assert from 'node:assert/strict';
import {normalize} from '../../scripts/coverage/report.mjs';

const source = 'export function check(ok) {\n  if (!ok) {\n    throw Error("denied");\n  }\n  return 1;\n}\n';
const loc = (line, column, endLine, endColumn) => ({start: {line, column}, end: {line: endLine, column: endColumn}});
const raw = () => ({'/tmp/web/check.js': {
  statementMap: {0: loc(2, 0, 2, 12), 1: loc(3, 0, 3, 26), 2: loc(5, 0, 5, 11)}, s: {0: 0, 1: 0, 2: 0},
  fnMap: {0: {name: 'check', loc: loc(1, 0, 6, 1)}}, f: {0: 1},
  branchMap: {0: {type: 'branch', locations: [loc(1, 0, 6, 1)]}, 1: {type: 'branch', locations: [loc(2, 11, 4, 3)]}}, b: {0: [1], 1: [0]},
}});
const entries = [{file: 'web/check.js', runtime: 'web', source}];

test('native precise ranges cover an executed condition without crediting its uncovered body', () => {
  const input = raw();
  const file = normalize('/tmp', entries, input, {nativeRanges: true}).files[0];
  assert.equal(file.lines.find(item => item.line === 2).hits > 0, true, 'a zero body range must not erase the executed condition earlier on its line');
  assert.equal(file.lines.find(item => item.line === 3).hits, 0, 'the uncovered throw must remain uncovered');
  input['/tmp/web/check.js'].b[0] = [0];
  input['/tmp/web/check.js'].s = {0: 1, 1: 1, 2: 1};
  const zero = normalize('/tmp', entries, input, {nativeRanges: true}).files[0];
  assert.ok(zero.lines.every(item => item.hits === 0), 'native zero ranges cannot borrow synthetic whole-line hits');
});
