import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {VIDEO_EXTENSION} from '../../scripts/video-review/render.mjs';

test('manual video review encodes MP4 + SRT and exposes target, suite, and continue-on-failure workflow options', () => {
  assert.equal(VIDEO_EXTENSION, '.mp4');
  const workflow = parse(readFileSync('.github/workflows/manual-video-review.yml', 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;

  assert.deepEqual(inputs.target.options, ['isolated', 'prototype', 'staging']);
  assert.equal(inputs.target.default, 'isolated');
  assert.equal(inputs.continue_on_failure.type, 'boolean');
  assert.equal(inputs.continue_on_failure.default, true);
  assert.equal(inputs.run_all_browser_suites.type, 'boolean');
  assert.equal(inputs.run_all_browser_suites.default, false);

  // Isolated job never binds live environments; live jobs bind only their dedicated environment.
  assert.equal(workflow.jobs.review.environment, undefined);
  assert.equal(workflow.jobs['review-prototype'].environment, 'prototype');
  assert.equal(workflow.jobs['review-staging'].environment, 'staging');
  assert.ok(workflow.jobs['review-prototype'].if.includes("inputs.target == 'prototype'"));
  assert.ok(workflow.jobs['review-staging'].if.includes("inputs.target == 'staging'"));

  // Every job uploads artifacts even after failures.
  for (const jobId of ['review', 'review-prototype', 'review-staging']) {
    const upload = workflow.jobs[jobId].steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(upload, jobId + ' must upload review artifact');
    assert.equal(upload.if, 'always()');
  }

  // Prototype job always deletes temporary login artifact before uploading evidence.
  const protoSteps = workflow.jobs['review-prototype'].steps;
  const cleanupIdx = protoSteps.findIndex(step => step.run?.includes('rm -f') && step.run?.includes('prototype-logins.html'));
  const uploadIdx = protoSteps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.ok(cleanupIdx >= 0 && cleanupIdx < uploadIdx, 'prototype login artifact must be deleted before artifact upload');
  assert.equal(protoSteps[cleanupIdx].if, 'always()');
});
