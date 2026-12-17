import test from 'node:test';
import assert from 'node:assert/strict';
import {coveredRangePartition} from '../../scripts/coverage/identity.mjs';

test('V8 continuation ranges containing only delimiters have no executable tokens to lose', () => {
  const source = 'async function task() {\n  await work();\n}\n';
  const closing = {hits: 1, loc: {start: {line: 3, column: -1}, end: {line: 3, column: 1}}};
  assert.equal(coveredRangePartition(source, closing, [], [closing]), true);
  const executable = {hits: 1, loc: {start: {line: 2, column: 2}, end: {line: 2, column: 15}}};
  assert.equal(coveredRangePartition(source, executable, [], [executable]), false);
});
