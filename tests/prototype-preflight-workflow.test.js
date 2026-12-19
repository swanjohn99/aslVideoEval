import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

test('prototype push workflow verifies main policy before invoking the shared direct entrypoint', () => {
  const workflow = parse(readFileSync('.github/workflows/prototype-preflight.yml','utf8'));
  assert.deepEqual(workflow.on, {push:{branches:['prototype']}});
  assert.deepEqual(workflow.permissions,{contents:'read'});
  const steps = workflow.jobs.prototype.steps;
  assert.equal(steps[0].with['fetch-depth'],0);
  assert.equal(steps[0].with['persist-credentials'],false);
  const commands = steps.filter(step => step.run).map(step => step.run);
  assert.match(commands[0], /git show origin\/main:scripts\/prototype-policy\.mjs/);
  assert.match(commands[0], /node "\$RUNNER_TEMP\/prototype-policy\.mjs" --verify/);
  assert.match(commands[1], /node scripts\/preflight\.mjs/);
  assert.doesNotMatch(commands.join('\n'), /npm run|npm ci|npx|playwright|install-deps|deploy|coverage|mutation/);
  assert.ok(!workflow.jobs.prototype.needs && !workflow.jobs.prototype['continue-on-error']);
  const production = parse(readFileSync('.github/workflows/pr-acceptance.yml','utf8'));
  assert.equal(production.on.pull_request,null);
  assert.equal(production.on.merge_group,null);
  assert.equal(production.jobs.gate.name,'PR acceptance');
  assert.ok(production.jobs.gate.needs.includes('original-tests'));
  assert.ok(production.jobs.gate.needs.includes('red-green'));
  assert.ok(production.jobs.gate.needs.includes('browser'));
  assert.ok(production.jobs.gate.needs.includes('coverage'));
  assert.ok(production.jobs.gate.needs.includes('mutation'));
});
