import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {originalCommands} from '../scripts/original-test-integrity.mjs';
import {plan, argumentsFor} from '../scripts/preflight-plan.mjs';

const workflow = () => parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));

test('preflight includes coverage, native mappings and every original suite without installing OS packages', () => {
  const source = workflow();
  const commands = plan(source, originalCommands);
  for (const suite of source.jobs['original-tests'].strategy.matrix.suite) {
    assert.deepEqual(commands.get(suite), originalCommands(source, suite).filter(run => !run.startsWith('npx ')));
  }
  assert.ok(commands.get('browser').includes('node scripts/coverage/browser-behaviors.mjs'));
  assert.ok(commands.get('offline').includes('npm run test:sync:browser'));
  assert.deepEqual(commands.get('coverage').map(run => argumentsFor(run, 'abc').slice(-1)[0]), ['test:coverage:fixtures', 'abc']);
  assert.equal(commands.get('static').length, source.jobs.static.strategy.matrix.tool.length);
});

test('new workflow test steps propagate and unrecognized commands or jobs fail visibly', () => {
  const source = workflow();
  source.jobs.browser.steps.push({run: 'node --test tests/another.test.js'});
  assert.equal(plan(source, originalCommands).get('browser').at(-1), 'node --test tests/another.test.js');
  assert.throws(() => argumentsFor('npm run test:all && echo ignored', 'abc'), /Unsupported/);
  source.jobs.gate.needs.push('new-gate');
  assert.throws(() => plan(source, originalCommands), /new-gate/);
});
