import test from 'node:test';
import assert from 'node:assert/strict';
import {globSync, readFileSync} from 'node:fs';
import {parse} from 'yaml';

const workflows = ['quality', 'functional', 'test-classroom-lifecycle', 'test-classes-domain', 'test-studio-comments'];
const manual = new Map([
  ['tests/studio-tabs-browser.test.js', 'Requires seeded remote deployment, authenticated storage state and class IDs; isolate before promoting to PR acceptance.']
]);
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
const files = ['js', 'mjs', 'cjs'].flatMap(ext => globSync('tests/**/*.test.' + ext)).map(path => path.replaceAll('\\', '/')).sort();

// Current scripts use literal node --test paths and simple npm run chains.
// Do not infer coverage from comments, deployment jobs, or advisory steps.
function collect(command, selected, seen = new Set()) {
  for (const part of command.split(/&&|;|\n/)) {
    if (/\bnode\s+--test\b/.test(part)) {
      for (const [pattern] of part.matchAll(/tests\/[\w./*-]+\.test\.(?:js|mjs|cjs)\b/g)) {
        for (const file of globSync(pattern)) selected.add(file.replaceAll('\\', '/'));
      }
    }
    for (const [, name] of part.matchAll(/\bnpm run ([\w:-]+)/g)) {
      if (seen.has(name)) continue;
      seen.add(name);
      assert.ok(scripts[name], 'Missing npm script: ' + name);
      collect(scripts[name], selected, seen);
    }
  }
}

function selection(workflow, selected) {
  for (const event of ['pull_request', 'merge_group']) {
    assert.equal(workflow.on[event], null, workflow.name + ' must run on every ' + event);
  }
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(!job.if && !job['continue-on-error'], workflow.name + ' contains an advisory or conditional job');
    for (const step of job.steps ?? []) {
      if (!step.run || step.if || step['continue-on-error']) continue;
      collect(step.run, selected);
    }
  }
}

function checkInventory(inventory, selected, exceptions) {
  assert.deepEqual(inventory.filter(file => !selected.has(file) && !exceptions.has(file)), [], 'Unselected automated tests');
  for (const [file, reason] of exceptions) {
    assert.ok(inventory.includes(file) && reason, 'Stale or unexplained test exception: ' + file);
    assert.ok(!selected.has(file), 'Remove obsolete manual exception: ' + file);
  }
}

test('every automated test file is selected by unconditional PR and merge-group workflows', () => {
  const selected = new Set();
  for (const name of workflows) {
    selection(parse(readFileSync('.github/workflows/' + name + '.yml', 'utf8')), selected);
  }
  checkInventory(files, selected, manual);
  console.log('PR test inventory: ' + selected.size + ' selected; ' + manual.size + ' explicit live-environment exception');
});

test('inventory rejects missing tests, stale exceptions, filtered triggers and advisory jobs', () => {
  assert.throws(() => checkInventory(['tests/new.test.js'], new Set(), new Map()), /Unselected/);
  assert.throws(() => checkInventory([], new Set(), manual), /Stale/);
  const workflow = {name: 'fixture', on: {pull_request: {paths: ['web/**']}, merge_group: null}, jobs: {}};
  assert.throws(() => selection(workflow, new Set()), /every pull_request/);
  workflow.on.pull_request = null;
  workflow.jobs = {test: {'continue-on-error': true}};
  assert.throws(() => selection(workflow, new Set()), /advisory/);
});
