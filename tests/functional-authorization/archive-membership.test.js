import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveBoundary} from '../helpers/archive-boundary.mjs';
import {computeArchiveMediaDigest} from '../../shared/classes-data/class-archive-integrity.js';
import {saveCourse} from './fixture.mjs';

test('deferred archive endpoints return 503 ARCHIVE_DEFERRED while preserving accepted student work',async t=>{
  const boundary=await archiveBoundary(t);
  const before=boundary.snapshot();
  const acquired=await boundary.acquire();
  assert.equal(acquired.status,503);
  assert.equal((await acquired.json()).error.code,'ARCHIVE_DEFERRED');
  assert.equal((await boundary.remove()).status,200);
  const afterRemove=await boundary.acquire();
  assert.equal(afterRemove.status,503);
  assert.equal((await afterRemove.json()).error.code,'ARCHIVE_DEFERRED');
  assert.deepEqual(boundary.snapshot(),before,'Archive checks must preserve accepted work');
});
