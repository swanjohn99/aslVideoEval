import test from 'node:test';
import assert from 'node:assert/strict';
import {timedRecordingManifest} from '../web/timed-evaluation.js';

test('timed recording links one teacher asset without baking teacher frames into student media', () => {
  const attempt = {teacher_asset_id: 'shared-teacher', teacher_duration: 60, extra_time_seconds: 10};
  assert.deepEqual(timedRecordingManifest(attempt, .32748), {
    version: 2, format: 'separate', teacher_asset_id: 'shared-teacher',
    teacher_duration: 60, extra_time_seconds: 10, teacher_start_offset_seconds: .327
  });
});
test('invalid synchronization offsets are rejected instead of storing an unusable pair', () => {
  const attempt = {teacher_asset_id: 'prompt', teacher_duration: 60, extra_time_seconds: 10};
  for (const offset of [-1, NaN, Infinity, 31]) assert.throws(() => timedRecordingManifest(attempt, offset));
});