import test from 'node:test';
import assert from 'node:assert/strict';
import {normalize} from '../../scripts/coverage/report.mjs';

const source = 'export const ready = true;\nexport function outer() {\n  return () => 7;\n}\n';
const loc = (line, column, endLine, endColumn) => ({start: {line, column}, end: {line: endLine, column: endColumn}});
const moduleRange = loc(1, 0, 4, 1), outerRange = loc(2, 7, 4, 1), bodyRange = loc(3, 2, 3, 16), nestedRange = loc(3, 9, 3, 15);
const report = body => normalize('/tmp', [{file: 'web/example.js', runtime: 'web', source}], {'/tmp/web/example.js': {
  statementMap: {0: moduleRange}, s: {0: 1}, fnMap: {0: {name: 'outer', loc: outerRange}}, f: {0: 0},
  branchMap: Object.fromEntries([moduleRange, outerRange, nestedRange, ...(body ? [bodyRange] : [])].map((range, id) => [id, {type: 'branch', locations: [range]}])),
  b: {0: [1], 1: [0], 2: [1], ...(body ? {3: [1]} : {})},
}}, {nativeRanges: true}).files[0];

test('native execution inside a function proves coverage without borrowing a module or nested callback', () => {
  assert.equal(report(true).functions[0].hits > 0, true, 'actual same-function body execution cannot coexist with an uncovered function obligation');
  assert.equal(report(false).functions[0].hits, 0, 'module and nested-function hits cannot cover the outer function');
});
