import test from 'node:test';
import assert from 'node:assert/strict';
import {activityRow} from '../../web/background-activity.js';

test('Background activity preserves library-copy retry metadata', () => {
  const row = activityRow('teacher-1', {
    id: 'library-copy:lesson:l-1',
    status: 'waiting',
    title: 'Add to lesson Library: Sample',
    message: 'Copy saved locally.',
    retry: 'library-copy',
    jobId: 'l-1',
    libraryType: 'lesson'
  }, 100);
  assert.equal(row.retry, 'library-copy', 'RED-GREEN: activityRow preserves library-copy retry metadata');
  assert.equal(row.jobId, 'l-1');
  assert.equal(row.libraryType, 'lesson');
});
