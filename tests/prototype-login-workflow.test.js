import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

test('prototype link workflow uses owner/main gating and publishes a non-ZIP HTML artifact without passphrase or Google secrets', () => {
  const workflow = parse(readFileSync('.github/workflows/prototype-login-links.yml', 'utf8'));
  assert.deepEqual(workflow.on, {workflow_dispatch: null});
  const job = workflow.jobs.generate;
  assert.match(job.if, /github\.actor == github\.repository_owner/);
  assert.match(job.if, /github\.ref == 'refs\/heads\/main'/);
  assert.equal(job.environment, 'prototype');
  assert.equal(job.steps[0].with.ref, '${{ github.sha }}');
  assert.equal(job.steps[0].with['persist-credentials'], false);
  const upload = job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with.archive, false);
  assert.equal(upload.with.path, '${{ runner.temp }}/prototype-logins.html');
  assert.equal(upload.with['retention-days'], 1);
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  const commands = job.steps.map(step => step.run || '').join('\n');
  assert.doesNotMatch(commands, /npm |npx |curl |cat .*html/);
  const generation = job.steps.find(step => step.run === 'node scripts/generate-prototype-logins.mjs');
  assert.equal(generation.env.PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE, undefined);
  assert.ok(!JSON.stringify(workflow).includes('secrets.GOOGLE_'));
  assert.ok(!JSON.stringify(workflow).includes('PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE'));
});
