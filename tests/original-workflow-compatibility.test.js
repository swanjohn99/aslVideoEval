import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {originalCommands} from '../scripts/original-test-integrity.mjs';

test('the proposed workflow can serve as the next original acceptance base', () => {
  const workflow = parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));
  for (const suite of workflow.jobs['original-tests'].strategy.matrix.suite) {
    const commands = originalCommands(workflow, suite);
    const expected = workflow.jobs[suite].steps.map(step => step.run)
      .filter(run => run && run !== 'npm ci');
    assert.deepEqual(commands, expected, suite + ' must replay every command in order');
    if (suite === 'browser') {
      assert.ok(commands.includes('node scripts/coverage/browser-behaviors.mjs'));
    }
  }
});
