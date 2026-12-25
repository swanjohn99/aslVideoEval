import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {
  authenticateLocalDev,
  logoutLocalDev,
  resolveLocalDevOrigin,
} from '../classes-data/manual/local-dev-browser-auth.mjs';

test('resolveLocalDevOrigin defaults to loopback and rejects non-loopback or malformed URLs', () => {
  assert.equal(resolveLocalDevOrigin({}), 'http://127.0.0.1:8787');
  assert.equal(resolveLocalDevOrigin({LOCAL_DEV_ORIGIN: 'http://127.0.0.1:9911'}), 'http://127.0.0.1:9911');
  assert.equal(resolveLocalDevOrigin({LOCAL_DEV_ORIGIN: 'http://localhost:8787/'}), 'http://localhost:8787');
  assert.equal(resolveLocalDevOrigin({LOCAL_DEV_ORIGIN: 'http://[::1]:8787'}), 'http://[::1]:8787');

  for (const bad of [
    'not-a-url',
    'https://clipresponse-staging.michelle-boruah.workers.dev',
    'http://example.com:8787',
    'https://127.0.0.1:8787',
    'http://127.0.0.1:8787/classes',
    'http://127.0.0.1:8787/?x=1',
    'http://127.0.0.1:8787/#frag',
    'http://user:pass@127.0.0.1:8787',
  ]) {
    assert.throws(() => resolveLocalDevOrigin({LOCAL_DEV_ORIGIN: bad}), /loopback|HTTP|origin|Invalid/i);
  }
});

test('authenticateLocalDev and logoutLocalDev verify role sessions and fail closed on mismatch', async () => {
  const calls = [];
  const makeContext = ({loginStatus = 302, statusCode = 200, user = null} = {}) => ({
    request: {
      async get(url, options) {
        calls.push({method: 'GET', url, options});
        if (url.includes('/__dev/login')) return {status: () => loginStatus};
        if (url.includes('/api/auth/status')) return {status: () => statusCode, json: async () => ({user})};
        throw new Error('Unexpected GET ' + url);
      },
      async post(url, options) {
        calls.push({method: 'POST', url, options});
        return {status: () => 302};
      },
    },
  });

  const teacherCtx = makeContext({user: {id: 't-1', studio_view: 'teaching'}});
  const teacher = await authenticateLocalDev(teacherCtx, 'teacher', 'http://127.0.0.1:8787');
  assert.equal(teacher.id, 't-1');
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/__dev/login?as=teacher');
  assert.equal(calls[0].options.maxRedirects, 0);
  assert.equal(calls[1].url, 'http://127.0.0.1:8787/api/auth/status');

  const studentCtx = makeContext({user: {id: 's-1', studio_view: 'participating'}});
  const student = await authenticateLocalDev(studentCtx, 'student', 'http://127.0.0.1:8787');
  assert.equal(student.id, 's-1');

  await assert.rejects(() => authenticateLocalDev(teacherCtx, 'admin', 'http://127.0.0.1:8787'), /teacher.*student/i);
  await assert.rejects(() => authenticateLocalDev(makeContext({loginStatus: 500}), 'teacher', 'http://127.0.0.1:8787'), /HTTP 500/);
  await assert.rejects(() => authenticateLocalDev(makeContext({statusCode: 401}), 'teacher', 'http://127.0.0.1:8787'), /status check failed/i);
  await assert.rejects(() => authenticateLocalDev(makeContext({user: null}), 'teacher', 'http://127.0.0.1:8787'), /did not return a user/i);

  calls.length = 0;
  const mismatchCtx = makeContext({user: {id: 't-1', studio_view: 'participating'}});
  await assert.rejects(() => authenticateLocalDev(mismatchCtx, 'teacher', 'http://127.0.0.1:8787'), /studio_view/);
  assert.ok(calls.some(call => call.method === 'POST' && call.url === 'http://127.0.0.1:8787/__dev/logout'));

  calls.length = 0;
  await logoutLocalDev(teacherCtx, 'http://127.0.0.1:8787');
  assert.deepEqual(calls, [{method: 'POST', url: 'http://127.0.0.1:8787/__dev/logout', options: {maxRedirects: 0}}]);
});

test('manual video review supports cross-branch local dev server runs without live environment secrets', () => {
  const workflow = parse(readFileSync('.github/workflows/manual-video-review.yml', 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;

  assert.equal(inputs.code_branch.type, 'choice');
  assert.equal(inputs.code_branch.required, false);
  assert.equal(inputs.code_branch.default, 'none');
  assert.deepEqual(inputs.code_branch.options, ['none', 'dispatched', 'main', 'prototype']);
  assert.equal(inputs.code_branch_custom.type, 'string');
  assert.equal(inputs.code_branch_custom.required, false);
  assert.equal(inputs.code_branch_custom.default, '');
  assert.equal(inputs.test_branch.type, 'choice');
  assert.equal(inputs.test_branch.required, false);
  assert.equal(inputs.test_branch.default, 'none');
  assert.deepEqual(inputs.test_branch.options, ['none', 'dispatched', 'main', 'prototype']);
  assert.equal(inputs.test_branch_custom.type, 'string');
  assert.equal(inputs.test_branch_custom.required, false);
  assert.equal(inputs.test_branch_custom.default, '');

  const reviewJob = workflow.jobs.review;
  assert.ok(reviewJob.if.includes("inputs.code_branch == 'none'") && reviewJob.if.includes("inputs.code_branch_custom == ''"));
  assert.ok(reviewJob.if.includes("inputs.test_branch == 'none'") && reviewJob.if.includes("inputs.test_branch_custom == ''"));

  const localDevJob = workflow.jobs['review-local-dev'];
  assert.ok(localDevJob, 'review-local-dev job must exist');
  assert.equal(localDevJob.environment, undefined);
  assert.ok(localDevJob.if.includes("inputs.target == 'isolated'"));
  assert.ok(localDevJob.if.includes("inputs.code_branch != 'none'") && localDevJob.if.includes("inputs.code_branch_custom != ''"));
  assert.ok(localDevJob.if.includes("inputs.test_branch != 'none'") && localDevJob.if.includes("inputs.test_branch_custom != ''"));
  assert.ok(!JSON.stringify(localDevJob).includes('secrets.'), 'local dev job must never reference secrets');

  const checkouts = localDevJob.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkouts.length, 2, 'must check out code_branch and test_branch into separate directories');
  assert.equal(checkouts[0].with.path, 'app');
  assert.equal(checkouts[0].with['persist-credentials'], false);
  assert.ok(checkouts[0].with.ref.includes('inputs.code_branch_custom') && checkouts[0].with.ref.includes('inputs.code_branch'));
  assert.equal(checkouts[1].with.path, 'tests-ref');
  assert.equal(checkouts[1].with['persist-credentials'], false);
  assert.ok(checkouts[1].with.ref.includes('inputs.test_branch_custom') && checkouts[1].with.ref.includes('inputs.test_branch'));

  const runStep = localDevJob.steps.find(step => step.run?.includes('live-target.mjs local-dev'));
  assert.ok(runStep, 'local dev job must run live-target.mjs local-dev');
  assert.ok(runStep.run.includes('scripts/dev-local.mjs') && runStep.run.includes('--fresh') && runStep.run.includes('--no-auto-login'));
  assert.equal(runStep.env.BROWSER_SLOW_MO, '${{ inputs.slow_mo }}');
  assert.equal(runStep.env.CONTINUE_ON_FAILURE, '${{ inputs.continue_on_failure }}');
  assert.equal(runStep['continue-on-error'], undefined);

  const upload = localDevJob.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.ok(upload, 'local dev job must upload review evidence');
  assert.equal(upload.if, 'always()');
  assert.equal(upload.with['if-no-files-found'], 'error');

  const summary = localDevJob.steps.find(step => step.run?.includes('GITHUB_STEP_SUMMARY'));
  assert.ok(summary, 'local dev job must summarize evidence');
  assert.equal(summary.if, 'always()');
});
