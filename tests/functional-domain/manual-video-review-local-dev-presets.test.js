import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

test('manual video review exposes preset branch dropdowns with custom string overrides', () => {
  const workflow = parse(readFileSync('.github/workflows/manual-video-review.yml', 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;

  assert.equal(inputs.code_branch_preset.type, 'choice');
  assert.equal(inputs.code_branch_preset.required, false);
  assert.equal(inputs.code_branch_preset.default, 'none');
  assert.deepEqual(inputs.code_branch_preset.options, ['none', 'dispatched', 'main', 'prototype']);

  assert.equal(inputs.test_branch_preset.type, 'choice');
  assert.equal(inputs.test_branch_preset.required, false);
  assert.equal(inputs.test_branch_preset.default, 'none');
  assert.deepEqual(inputs.test_branch_preset.options, ['none', 'dispatched', 'main', 'prototype']);

  const reviewJob = workflow.jobs.review;
  assert.ok(reviewJob.if.includes("inputs.code_branch_preset == 'none'"));
  assert.ok(reviewJob.if.includes("inputs.test_branch_preset == 'none'"));

  const localDevJob = workflow.jobs['review-local-dev'];
  assert.ok(localDevJob.if.includes("inputs.code_branch_preset != 'none'"));
  assert.ok(localDevJob.if.includes("inputs.test_branch_preset != 'none'"));

  const checkouts = localDevJob.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.ok(checkouts[0].with.ref.includes('inputs.code_branch') && checkouts[0].with.ref.includes('inputs.code_branch_preset'));
  assert.ok(checkouts[1].with.ref.includes('inputs.test_branch') && checkouts[1].with.ref.includes('inputs.test_branch_preset'));
});
