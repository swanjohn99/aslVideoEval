import test from 'node:test';
import assert from 'node:assert/strict';
import {selectFiles} from '../../scripts/prototype-e2e.mjs';

const old = 'tests/functional-sync/browser/existing.test.js';
const added = 'tests/functional-sync/browser/new.test.js';
const media = 'tests/media-functional/upload.test.js';
const files = [old, added, media];

test('new selects all additions regardless of ordering and excludes existing paths', () => {
  assert.deepEqual(selectFiles('new', files, [old]), [added, media]);
  assert.throws(() => selectFiles('new', files, files), /No new/);
});

test('one requires an exact discovered path and never interprets patterns', () => {
  assert.deepEqual(selectFiles('one', files, [], old), [old]);
  for (const path of ['', '../bad.test.js', '*.test.js', '--watch']) {
    assert.throws(() => selectFiles('one', files, [], path), /exact/);
  }
  assert.throws(() => selectFiles('new', files, [], added), /only/);
  assert.throws(() => selectFiles('live', files, []), /Unknown/);
});
