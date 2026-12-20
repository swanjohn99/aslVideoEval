import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

const workflow = parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;

const allowedPreflightSkip = "${{ needs.verify-preflight.outputs.skip_heavy != 'true' }}";

function requireBrowserGate(value) {
  for (const event of ['pull_request', 'merge_group']) {
    assert.ok(Object.hasOwn(value.on, event), 'Missing trigger: ' + event);
    assert.equal(value.on[event], null, 'Required gate must run without trigger filters');
  }
  const job = value.jobs.classroom;
  assert.ok((!job.if || job.if === allowedPreflightSkip) && !job['continue-on-error'], 'Required browser job cannot be conditional or advisory');
  for (const command of ['npm ci', 'npx playwright install --with-deps chromium', 'npm run test:classroom:browser']) {
    const step = job.steps.find(item => item.run === command);
    assert.ok(step, 'Missing browser prerequisite: ' + command);
    assert.ok(!step.if && !step['continue-on-error'], 'Required browser step cannot be conditional or advisory');
  }
}

test('classroom browser gate runs unconditionally for PRs and merge groups', () => {
  requireBrowserGate(workflow);
  assert.equal(scripts['test:classroom:browser'], 'node --test tests/classroom-lifecycle-browser.test.js tests/classroom-functional-browser.test.js');
  for (const file of ['tests/class-save-failures.test.js', 'tests/lifecycle-contracts.test.js', 'tests/quality-automation.test.js', 'tests/class-archive.test.js']) {
    assert.ok(scripts['test:baseline'].split(' ').includes(file), 'Browserless baseline omits ' + file);
  }
});

test('browser gate rejects path-filtered triggers and ignored test failures', () => {
  const filtered = structuredClone(workflow);
  filtered.on.pull_request = {paths: ['web/**']};
  assert.throws(() => requireBrowserGate(filtered), assert.AssertionError);
  const advisory = structuredClone(workflow);
  advisory.jobs.classroom.steps.find(step => step.run === 'npm run test:classroom:browser')['continue-on-error'] = true;
  assert.throws(() => requireBrowserGate(advisory), assert.AssertionError);
  const skipped = structuredClone(workflow);
  skipped.jobs.classroom.if = 'false';
  assert.throws(() => requireBrowserGate(skipped), assert.AssertionError);
});

function requireFunctionalGate(value) {
  for (const event of ['pull_request', 'merge_group']) assert.equal(value.on[event], null, 'Functional gates run on every PR/merge group');
  for (const id of ['policies', 'coverage', 'mutation', 'media', 'offline']) {
    const job = value.jobs[id];
    assert.ok(job && (!job.if || job.if === allowedPreflightSkip) && !job['continue-on-error'], id + ' cannot be skipped or advisory');
    for (const step of job.steps.filter(step => step.run?.startsWith('npm run test:'))) assert.ok(!step.if && !step['continue-on-error']);
  }
  for (const id of ['coverage', 'mutation']) {
    const artifacts = value.jobs[id].steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'));
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].with['if-no-files-found'], 'error', 'Missing evidence is a failed gate');
  }
  assert.ok(!value.jobs.policies.steps.some(step => step.run?.includes('playwright')), 'Policy checks remain browserless');
}

test('functional gates preserve unfiltered triggers and fail for missing reports', () => {
  const functional = parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));
  requireFunctionalGate(functional);
  const filtered = structuredClone(functional);
  filtered.on.pull_request = {paths: ['shared/**']};
  assert.throws(() => requireFunctionalGate(filtered), assert.AssertionError);
  const ignored = structuredClone(functional);
  ignored.jobs.coverage.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with['if-no-files-found'] = 'ignore';
  assert.throws(() => requireFunctionalGate(ignored), assert.AssertionError);
  const advisory = structuredClone(functional);
  advisory.jobs.mutation['continue-on-error'] = true;
  assert.throws(() => requireFunctionalGate(advisory), assert.AssertionError);
});
