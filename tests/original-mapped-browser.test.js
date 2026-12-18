import test from 'node:test';
import assert from 'node:assert/strict';
import {originalCommands} from '../scripts/original-test-integrity.mjs';

const mapped = 'node scripts/coverage/browser-behaviors.mjs';
const workflow = (step, job = {}) => ({jobs: {browser: {...job, steps: [
  {run: 'npm ci'}, {run: 'node --test tests/example.test.js'}, step
]}}});

test('original browser selection retains the exact mapped-browser command in execution order', () => {
  assert.doesNotThrow(() => originalCommands(workflow({run: mapped}), 'browser'),
    'base-owned mapped-browser command must be supported');
  assert.deepEqual(originalCommands(workflow({run: mapped}), 'browser'), [
    'node --test tests/example.test.js', mapped
  ]);
});

test('original browser selection rejects unsupported commands and mapped-command suffixes', () => {
  for (const run of ['node scripts/other.mjs', mapped + ' --skip', mapped + ' || true',
    mapped + '; true', mapped + '\ntrue', mapped + '\n', 'echo ' + mapped]) {
    assert.throws(() => originalCommands(workflow({run}), 'browser'),
      /Unsupported original command/, run);
  }
});

test('original browser selection rejects conditional or weakened mapped-browser steps and jobs', () => {
  for (const config of [{if: 'false'}, {'continue-on-error': true}, {env: {SKIP: '1'}},
    {'working-directory': 'other'}, {shell: 'bash'}]) {
    assert.throws(() => originalCommands(workflow({run: mapped, ...config}), 'browser'),
      /Unsupported original step configuration/);
  }
  for (const config of [{if: 'false'}, {'continue-on-error': true}]) {
    assert.throws(() => originalCommands(workflow({run: mapped}, config), 'browser'),
      /Missing or conditional original suite/);
  }
  assert.throws(() => originalCommands({jobs: {browser: {steps: [{run: mapped}]}}}, 'browser'),
    /No original tests selected/);
});
