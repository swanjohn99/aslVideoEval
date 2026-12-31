import assert from 'node:assert/strict';
import test from 'node:test';
import {workerArgs} from '../scripts/offline-runner.mjs';

test('offline discovery caps workers when free memory is low for the CPU count', () => {
  const files = ['tests/functional-sync/browser/*.test.js'];
  const gibibyte = 1024 ** 3;

  assert.deepEqual(workerArgs(files, 8, 4 * gibibyte), ['--test-concurrency=2', ...files]);
  assert.deepEqual(workerArgs(files, 8, 8 * gibibyte), files);
});
