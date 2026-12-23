import test from 'node:test';
import assert from 'node:assert/strict';
import {globSync, readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {spawnSync} from 'node:child_process';

const required = ["acceptance","lint-architecture","static","fixtures","policies","coverage","mutation","media","offline","classroom","accessibility","tests","browser","comment-sync","build","original-tests","red-green"];
const allowedPreflightSkip = "${{ needs.verify-preflight.outputs.skip_heavy != 'true' }}";
const workflowPath = '.github/workflows/pr-acceptance.yml';
const manual = new Map();
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
const files = ['js', 'mjs', 'cjs'].flatMap(ext => globSync('tests/**/*.test.' + ext)).map(path => path.replaceAll('\\', '/')).sort();

// Current scripts use literal node --test paths and simple npm run chains.
// Resolve npm --prefix against the invoking package, not the repository root.
// Do not infer coverage from comments, deployment jobs, or advisory steps.
function collect(command, selected, seen = new Set(), scope = '.') {
  for (const part of command.split(/&&|;|\n/)) {
    if (/\bnode\s+--test\b/.test(part) || /\bnode\s+scripts\/browser-test-runner\.mjs\b[\s\S]*\s--node-test\b/.test(part)) {
      for (const [pattern] of part.matchAll(/tests\/[\w./*-]+\.test\.(?:js|mjs|cjs)\b/g)) {
        for (const file of globSync(pattern, {cwd: scope})) {
          selected.add((scope === '.' ? file : scope + '/' + file).replaceAll('\\', '/'));
        }
      }
    }
    for (const [, name] of part.matchAll(/\bnpm run ([\w:-]+)/g)) {
      const prefix = part.match(/\s--prefix\s+([\w./-]+)(?:\s|$)/)?.[1];
      const directory = prefix ? (scope === '.' ? prefix : scope + '/' + prefix) : scope;
      const key = directory + ':' + name;
      if (seen.has(key)) continue;
      seen.add(key);
      const packageScripts = directory === '.' ? scripts : JSON.parse(readFileSync(directory + '/package.json', 'utf8')).scripts;
      assert.ok(packageScripts?.[name], 'Missing npm script: ' + key);
      collect(packageScripts[name], selected, seen, directory);
    }
  }
}

function selection(workflow, selected) {
  for (const event of ['pull_request', 'merge_group']) {
    assert.equal(workflow.on[event], null, workflow.name + ' must run on every ' + event);
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (id === 'gate' || id === 'verify-preflight') continue;
    assert.ok((!job.if || job.if === allowedPreflightSkip) && !job['continue-on-error'], workflow.name + ' contains an advisory or conditional job');
    for (const step of job.steps ?? []) {
      if (!step.run) continue;
      if (/\b(?:node\s+--test|npm run (?:test:|quality:|build:|check:))/.test(step.run)) {
        assert.ok(!step.if && !step['continue-on-error'], id + ' contains a conditional or advisory acceptance command');
      }
      if (!step.if && !step['continue-on-error']) collect(step.run, selected);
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
  selection(parse(readFileSync(workflowPath, 'utf8')), selected);
  checkInventory(files, selected, manual);
  console.log('PR test inventory: ' + selected.size + ' selected; ' + manual.size + ' explicit live-environment exception');
});

test('inventory rejects missing tests, stale exceptions, filtered triggers and advisory jobs', () => {
  assert.throws(() => checkInventory(['tests/new.test.js'], new Set(), new Map()), /Unselected/);
  assert.throws(() => checkInventory([], new Set(), new Map([['missing.test.js', 'fixture']])), /Stale/);
  const workflow = {name: 'fixture', on: {pull_request: {paths: ['web/**']}, merge_group: null}, jobs: {}};
  assert.throws(() => selection(workflow, new Set()), /every pull_request/);
  workflow.on.pull_request = null;
  workflow.jobs = {test: {'continue-on-error': true}};
  assert.throws(() => selection(workflow, new Set()), /advisory/);
});

test('PR acceptance depends directly on every mandatory job and build', () => {
  const workflow = parse(readFileSync(workflowPath, 'utf8'));
  assert.deepEqual(Object.keys(workflow.jobs).filter(id => id !== 'gate' && id !== 'verify-preflight').sort(), [...required].sort());
  assert.ok(workflow.jobs['verify-preflight'] && !workflow.jobs['verify-preflight'].if && !workflow.jobs['verify-preflight']['continue-on-error']);
  const original = workflow.jobs['original-tests'];
  assert.deepEqual(original.strategy.matrix.suite, ['acceptance', 'policies', 'tests', 'browser', 'comment-sync', 'media', 'offline', 'classroom', 'accessibility']);
  assert.equal(original.strategy['fail-fast'], false);
  assert.ok(original.steps.some(step => step.run?.includes('git show "$BASE_SHA:scripts/original-test-integrity.mjs"')));
  assert.ok(original.steps.some(step => step.run === 'node scripts/original-test-integrity.mjs run "$ORIGINAL_SUITE"'));
  assert.ok(workflow.jobs['red-green'].steps.some(step => step.run?.includes('git show "$BASE_SHA:scripts/red-green.mjs"')));
  assert.ok(workflow.jobs.browser.steps.some(step => step.run === 'node --test tests/red-green/*.test.js'));
  const offline = workflow.jobs.offline.steps.map(step => step.run);
  assert.deepEqual(offline.filter(command => command?.startsWith('npx playwright install')), ['npx playwright install --with-deps chromium']);
  const install = offline.indexOf('npx playwright install --with-deps chromium');
  assert.ok(install >= 0 && install < offline.indexOf('npm run test:sync:browser'));
  const gate = workflow.jobs.gate;
  assert.equal(gate.name, 'PR acceptance');
  assert.equal(gate.if, '${{ always() }}');
  assert.ok(!gate['continue-on-error']);
  assert.deepEqual([...gate.needs].sort(), ['verify-preflight', ...required].sort());
  assert.deepEqual(gate.steps[0].env, {
    PR_JOB_RESULTS: '${{ toJSON(needs) }}',
    PREFLIGHT_VERIFIED: '${{ needs.verify-preflight.outputs.skip_heavy }}'
  });
  assert.equal(gate.steps.length, 1);
  assert.ok(!gate.steps[0].if && !gate.steps[0]['continue-on-error']);
  assert.ok(workflow.jobs.build.steps.some(step => step.run === 'npm run build:cloudflare'));
  assert.deepEqual(workflow.jobs.static.strategy.matrix.tool, ['complexity', 'types', 'duplication', 'dead-code', 'html', 'css', 'workflow', 'dependencies']);
  for (const id of required) assert.deepEqual(workflow.jobs[id].needs, ['verify-preflight'], id + ' must depend only on verify-preflight');
});

test('the actual gate command fails for failed, cancelled, skipped, missing and unexpected results', () => {
  const workflow = parse(readFileSync(workflowPath, 'utf8'));
  const script = workflow.jobs.gate.steps[0].run.match(/^node --input-type=module <<'NODE'\n([\s\S]+)\nNODE\s*$/)?.[1];
  assert.ok(script, 'Expected executable gate script');
  const success = {'verify-preflight': {result: 'success'}, ...Object.fromEntries(required.map(id => [id, {result: 'success'}]))};
  const run = (value, extra = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: {...process.env, PR_JOB_RESULTS: JSON.stringify(value), PREFLIGHT_VERIFIED: 'false', ...extra}, encoding: 'utf8'
  });
  assert.equal(run(success).status, 0);
  const skipped = {'verify-preflight': {result: 'success'}, ...Object.fromEntries(required.map(id => [id, {result: 'skipped'}]))};
  assert.equal(run(skipped, {PREFLIGHT_VERIFIED: 'true'}).status, 0);
  assert.equal(run({...skipped, 'verify-preflight': {result: 'failure'}}, {PREFLIGHT_VERIFIED: 'true'}).status, 1);
  for (const result of ['failure', 'cancelled', 'skipped', 'neutral']) {
    for (const id of required) assert.equal(run({...success, [id]: {result}}).status, 1, id + ': ' + result);
  }
  const missing = {...success}; delete missing.build;
  assert.equal(run(missing).status, 1);
  assert.equal(run({...success, surprise: {result: 'success'}}).status, 1);
  assert.equal(run({}).status, 1);
});

test('inventory resolves nested build commands in the correct npm package', () => {
  const selected = new Set();
  const seen = new Set();
  collect('npm run build:cloudflare', selected, seen);
  assert.ok(seen.has('slide-recorder:build'), 'Slide Recorder build must resolve in its own package');
  assert.ok(!seen.has('.:build'));
  assert.throws(() => collect('npm run missing-script --prefix slide-recorder', new Set()), /Missing npm script: slide-recorder:missing-script/);
});
