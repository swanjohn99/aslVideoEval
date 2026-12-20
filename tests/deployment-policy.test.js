import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
function checkCommand(command, visited = new Set()) {
  assert.doesNotMatch(command, /\b(?:node\s+[^\n;&|]*--test\b|vitest|playwright\s+test|npm\s+(?:t|test|run(?:-script)?\s+(?:test|quality))\b)/);
  for (const [, name] of command.matchAll(/\bnpm\s+run(?:-script)?\s+([\w:-]+)/g)) {
    if (visited.has(name)) continue;
    visited.add(name);
    for (const prefix of ['pre', '', 'post']) {
      if (scripts[prefix + name]) checkCommand(scripts[prefix + name], visited);
    }
  }
}

for (const [file, target] of [['deploy-pages', 'production'], ['deploy-staging', 'staging'], ['deploy-prototype', 'prototype']]) {
  const workflow = parse(readFileSync('.github/workflows/' + file + '.yml', 'utf8'));
  const {deploy} = workflow.jobs;
  test(target + ' deploy runs independently of test suites', () => {
    assert.deepEqual(deploy.needs, target === 'prototype' ? ['select','build'] : 'build');
    assert.equal(workflow.jobs.build.uses, './.github/workflows/deployment-build.yml');
    assert.ok(!workflow.jobs.build.secrets, 'Build must not inherit deployment secrets');
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps ?? []) checkCommand(step.run ?? '');
    }
  });

  test(target + ' verifies the release before changing availability', () => {
    let previous = -1;
    for (const mode of ['prepare', 'verify', '"$LIFECYCLE_MODE"']) {
      const command = 'node scripts/lifecycle-rollout.mjs ' + mode + ' --environment ' + target;
      const index = deploy.steps.findIndex(step => step.run?.startsWith(command));
      assert.ok(index > previous, 'Missing or out of order: ' + command);
      const step = deploy.steps[index];
      assert.ok(!step['continue-on-error'] && !step.if, 'Required rollout step: ' + command);
      if (mode === 'verify') {
        const migrations = deploy.steps.filter(s => /\bd1 migrations apply /.test(s.run || s.with?.command || ''));
        assert.ok(migrations.length, 'Missing remote migrations');
        for (const migration of migrations) {
          const position = deploy.steps.indexOf(migration);
          assert.ok(previous < position && position < index);
          assert.match(migration.run || migration.with.command, /\s--remote\b/);
          assert.ok(!migration['continue-on-error'] && !migration.if);
        }
      }
      previous = index;
    }
    if (target === 'staging') {
      const inputs = workflow.on.workflow_dispatch.inputs;
      assert.equal(inputs.lifecycle_mode.default, 'preview');
      assert.equal(inputs.reset_staging_data.default, false);
      assert.equal(deploy.steps[previous].env.LIFECYCLE_MODE, "${{ inputs.lifecycle_mode || 'preview' }}");
    }
  });
}

test('deployment checks reject direct and nested test invocations', () => {
  for (const command of ['npm test', 'node --test tests/example.js', 'npm run test:core', 'npm run acceptance', 'npx playwright test']) {
    assert.throws(() => checkCommand(command), assert.AssertionError);
  }
});
