import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluationOutputPlan, evaluationFrameLayout} from '../web/timed-evaluation.js';

test('timed evaluation output gives equal native-resolution panes', () => {
  assert.deepEqual(evaluationOutputPlan(
    {width:1920,height:1080}, {width:1920,height:1080,frameRate:29.97}),
  {paneWidth:1920,width:3840,height:1080,frameRate:30});
  const unequal = evaluationOutputPlan(
    {width:641,height:481}, {width:1921,height:1081,frameRate:60});
  assert.deepEqual(unequal, {paneWidth:1922,width:3844,height:1082,frameRate:60});
  assert.ok(unequal.paneWidth >= 1921 && unequal.height >= 1081);
});

test('timed evaluation output preserves portrait and high-resolution camera dimensions', () => {
  const portrait = evaluationOutputPlan(
    {width:1280,height:720}, {width:1080,height:1920,frameRate:120});
  assert.deepEqual(portrait, {paneWidth:1280,width:2560,height:1920,frameRate:60});
  const highResolution = evaluationOutputPlan(
    {width:3840,height:2160}, {width:4096,height:2160,frameRate:24});
  assert.deepEqual(highResolution, {paneWidth:4096,width:8192,height:2160,frameRate:24});
});

test('timed evaluation switches from equal panes to the full student canvas without downscaling', () => {
  const teacher = {width:1280,height:720}, student = {width:1920,height:1080,frameRate:30};
  const plan = evaluationOutputPlan(teacher, student);
  const during = evaluationFrameLayout(plan, teacher, student, false);
  assert.ok(during.teacher.x < plan.paneWidth);
  assert.ok(during.student.x >= plan.paneWidth);
  assert.ok(during.student.width >= student.width);
  assert.ok(during.student.height >= student.height);
  const after = evaluationFrameLayout(plan, teacher, student, true);
  assert.equal(after.teacher, null);
  assert.ok(after.student.x < plan.paneWidth);
  assert.ok(after.student.width >= student.width);
  assert.ok(after.student.height >= student.height);
});
