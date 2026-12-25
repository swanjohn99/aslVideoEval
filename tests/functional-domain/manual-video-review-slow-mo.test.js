import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

test('manual video review exposes slow_mo choice input and forwards BROWSER_SLOW_MO to every job', () => {
  const workflow = parse(readFileSync('.github/workflows/manual-video-review.yml', 'utf8'));
  const slowMo = workflow.on.workflow_dispatch.inputs.slow_mo;
  assert.equal(slowMo.type, 'choice');
  assert.equal(slowMo.default, '0');
  assert.deepEqual(slowMo.options, ['0', '100', '250', '500', '1000', '1500', '2000']);

  const expectedEnv = '${{ inputs.slow_mo }}';
  const reviewRun = workflow.jobs.review.steps.find(step => step.run?.includes('video-review/run.mjs'));
  const reviewSuites = workflow.jobs.review.steps.find(step => step.run?.includes('npm run test:browser'));
  const protoRun = workflow.jobs['review-prototype'].steps.find(step => step.run?.includes('live-target.mjs prototype'));
  const stagingRun = workflow.jobs['review-staging'].steps.find(step => step.run?.includes('live-target.mjs staging'));

  assert.equal(reviewRun.env.BROWSER_SLOW_MO, expectedEnv);
  assert.equal(reviewSuites.env.BROWSER_SLOW_MO, expectedEnv);
  assert.equal(protoRun.env.BROWSER_SLOW_MO, expectedEnv);
  assert.equal(stagingRun.env.BROWSER_SLOW_MO, expectedEnv);
});
