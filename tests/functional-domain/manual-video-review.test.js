import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {timeline} from '../../scripts/video-review/render.mjs';

test('manual review retains each source timestamp and strips only the extra closing frame', () => {
  const events = [
    {text: 'START', start: 0},
    {text: 'First pause', start: 987, review: true},
    {text: 'Continue', start: 5970},
    {text: 'Second pause', start: 60123, review: true},
    {text: 'FAIL', start: 62700}
  ];
  const {cues, srt, length} = timeline(events, 64000, 64900);
  assert.equal(length, 64000);
  assert.deepEqual(cues.filter(cue => cue.review).map(cue => [cue.start, cue.end]), [[987, 5970], [60123, 62700]]);
  assert.deepEqual(srt.trim().split('\n\n'), [
    '1\n00:00:00,000 --> 00:00:00,987\nSTART',
    '2\n00:00:00,987 --> 00:00:05,970\nMANUAL REVIEW REQUIRED · First pause',
    '3\n00:00:05,970 --> 00:01:00,123\nContinue',
    '4\n00:01:00,123 --> 00:01:02,700\nMANUAL REVIEW REQUIRED · Second pause',
    '5\n00:01:02,700 --> 00:01:04,000\nFAIL'
  ]);
  assert.throws(() => timeline(events, 64000, 54000), /Truncated/);
  assert.throws(() => timeline(events, 62700, 62600), /Incomplete/);
  assert.throws(() => timeline([], 1000, 1000), /Truncated/);
});

test('recordings require explicit dispatch and upload evidence even after a failed journey', () => {
  const workflow = parse(readFileSync('.github/workflows/manual-video-review.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(workflow.permissions, {contents: 'read'});
  const steps = workflow.jobs.review.steps;
  assert.equal(steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if, 'always()');
  assert.equal(steps.find(step => step.run?.includes('video-review/run.mjs'))['continue-on-error'], undefined);
});
