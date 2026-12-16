import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runPilot} from './pilot.mjs';

function fixture(body, check) {
  const root = mkdtempSync(join(tmpdir(), 'mutation-effectiveness-'));
  for (const directory of ['shared', 'tests/mutation']) mkdirSync(join(root, directory), {recursive: true});
  writeFileSync(join(root, 'shared/domain.js'), body);
  writeFileSync(join(root, 'tests/mutation/policy.test.js'), "import test from 'node:test'; import assert from 'node:assert/strict'; import {next} from '../../shared/domain.js';\n" + check);
  return root;
}

const domain = 'export function next(input) { return input + 1; }\nexport function unused(input) { return input - 1; }\n';
const site = {file: 'shared/domain.js', from: 'return input + 1;'};

test('actual source mutations distinguish assertion kills, survivors, uncovered sites, errors and timeouts', {timeout: 90000}, () => {
  const root = fixture(domain, "test('one result', () => assert.equal(next(1), 2));");
  try {
    const catalog = [
      {...site, id: 'wrong-result', to: 'return input + 2;'},
      {...site, id: 'surviving-wrong-result', to: 'return 2;'},
      {file: site.file, id: 'uncovered', from: 'return input - 1;', to: 'return input - 2;'},
      {...site, id: 'syntax-error', to: 'return );'},
      {...site, id: 'assertion-message-spoof', to: "throw new Error('ERR_ASSERTION');"},
      {...site, id: 'timeout', to: 'while (true) {}'}
    ];
    const report = runPilot({root, catalog, timeout: 10000});
    assert.deepEqual(report.counts, {killed: 1, surviving: 1, uncovered: 1, equivalent: 0, timed_out: 1, error: 2});
    assert.equal(report.passed, false, 'a survivor must fail the pilot regardless of other killed mutants');
    assert.ok(report.mutants.find(mutant => mutant.id === 'wrong-result').result.assertion);
    assert.equal(report.mutants.find(mutant => mutant.id === 'syntax-error').outcome, 'error', 'syntax failure is not a kill');
    assert.equal(report.mutants.find(mutant => mutant.id === 'assertion-message-spoof').outcome, 'error', 'runtime error text is not assertion-code evidence');
    assert.equal(readFileSync(join(root, site.file), 'utf8'), domain, 'original checkout source stays unchanged');
    // The surviving wrong-result mutant exposes a missing second input boundary.
    writeFileSync(join(root, 'tests/mutation/policy.test.js'), "import test from 'node:test'; import assert from 'node:assert/strict'; import {next} from '../../shared/domain.js'; test('two inputs', () => {assert.equal(next(1), 2); assert.equal(next(2), 3);});");
    const improved = runPilot({root, catalog: [catalog[1]], timeout: 10000});
    assert.equal(improved.counts.killed, 1);
    assert.equal(improved.passed, true, 'meaningful second input kills the former survivor');
  } finally {rmSync(root, {recursive: true, force: true});}
});

test('missing or ambiguous source sites and skipped baseline tests fail clearly', () => {
  const root = fixture(domain, "test('one result', () => assert.equal(next(1), 2));");
  try {
    assert.throws(() => runPilot({root, catalog: []}), /at least one required mutant/);
    assert.throws(() => runPilot({root, catalog: [{...site, id: 'missing', from: 'absent', to: 'false'}]}), /exactly one source site/);
    assert.throws(() => runPilot({root, catalog: [{...site, id: 'ambiguous', from: 'return input', to: 'return 0'}]}), /exactly one source site/);
    writeFileSync(join(root, 'tests/mutation/policy.test.js'), "import test from 'node:test'; test.skip('missing coverage', () => {});");
    assert.throws(() => runPilot({root, catalog: [{...site, id: 'skipped', to: 'return 0;'}]}), /passing tests with no skips or todos/);
  } finally {rmSync(root, {recursive: true, force: true});}
});
