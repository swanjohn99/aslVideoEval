import test from 'node:test';
import assert from 'node:assert/strict';
import {timedFrame, separateTimedManifest} from '../web/timed-playback.js';

const manifest = {version: 2, format: 'separate', teacher_asset_id: 'teacher-original',
  teacher_duration: 60, teacher_start_offset_seconds: .25, extra_time_seconds: 10};

test('only new separate format enables dual playback', () => {
  assert.equal(separateTimedManifest(manifest), true);
  assert.equal(separateTimedManifest(null), false);
  assert.equal(separateTimedManifest({teacher_asset_id: 'old', teacher_duration: 60}), false);
  assert.equal(separateTimedManifest({...manifest, teacher_start_offset_seconds: -1}), false);
});
test('student controls the combined clock, including an initial offset and extra time', () => {
  assert.deepEqual(timedFrame(manifest, 0), {teacherTime: 0, teacherVisible: false});
  assert.deepEqual(timedFrame(manifest, .25), {teacherTime: 0, teacherVisible: true});
  assert.deepEqual(timedFrame(manifest, 10.25), {teacherTime: 10, teacherVisible: true});
  assert.deepEqual(timedFrame(manifest, 60.25), {teacherTime: 60, teacherVisible: false});
  assert.deepEqual(timedFrame(manifest, 70), {teacherTime: 60, teacherVisible: false});
});
