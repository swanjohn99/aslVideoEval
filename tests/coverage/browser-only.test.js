import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sourceHash, validateClassifications, classifiedLines} from '../../scripts/coverage/browser-only.mjs';
import {compare} from '../../scripts/coverage/report.mjs';
import {verifyBehaviorResults, runBrowserBehaviors} from '../../scripts/coverage/browser-behaviors.mjs';

const source = 'document.title = "ready";\n';
const file = 'web/browser-only.js';
const proof = {file: 'tests/example-browser.test.js', name: 'updates browser title', behavior: 'Actual page title changes'};
const entry = {file, sha256: sourceHash(source), lines: [1], reason: 'Native DOM behavior only', tests: [proof]};
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'browser-classification-'));
  mkdirSync(join(root, 'web'));
  mkdirSync(join(root, 'tests'));
  writeFileSync(join(root, file), source);
  writeFileSync(join(root, proof.file), '');
  return {root, close: () => rmSync(root, {recursive: true, force: true})};
}
function report(modules = []) {
  return {tool: 'c8/V8', version: '12', files: modules};
}
function moduleReport(path = file, hits = 0) {
  return {file: path, source, lines: [{line: 1, hits, key: 'title'}], functions: [], branches: [], decisions: [], unmeasuredDecisions: []};
}
test('only specifically classified new zero-hit lines leave the measurable denominator', () => {
  const before = report();
  const after = report([moduleReport()]);
  assert.equal(compare(before, after).failures.length, 1);
  const result = compare(before, after, undefined, [entry]);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.browserOnly, [{file, lines: [1]}]);
  const mixed = {...moduleReport(), lines: [...moduleReport().lines, {line: 2, hits: 0, key: 'business'}]};
  assert.equal(compare(before, report([mixed]), undefined, [entry]).failures.length, 1);
  assert.equal(compare(report([moduleReport(file, 1)]), after, undefined, [entry]).failures[0].reason, 'previously covered obligation regressed');
});
test('classification refuses critical, covered, absent and stale source evidence', () => {
  assert.throws(() => classifiedLines([entry], report()), /Missing/);
  assert.throws(() => classifiedLines([entry], report([moduleReport(file, 1)])), /measured or missing/);
  assert.throws(() => classifiedLines([{...entry, lines: [2]}], report([moduleReport()])), /measured or missing/);
  assert.throws(() => classifiedLines([{...entry, sha256: 'bad'}], report([moduleReport()])), /stale/);
  const critical = 'web/classes-data/assignment-splits.js';
  assert.throws(() => classifiedLines([{...entry, file: critical}], report([moduleReport(critical)])), /critical/);
});
test('manifest validates exact source and requires real test file plus named behavior', () => {
  const f = fixture();
  try {
    assert.deepEqual(validateClassifications([entry], f.root), [entry]);
    for (const invalid of [
      {...entry, sha256: 'stale'}, {...entry, lines: []}, {...entry, lines: [1, 1]},
      {...entry, reason: ''}, {...entry, tests: []}, {...entry, file: 'shared/logic.js'},
      {...entry, tests: [{...proof, name: ''}]}, {...entry, tests: [{...proof, behavior: ''}]},
      {...entry, tests: [{...proof, file: 'tests/../example.test.js'}]},
      {...entry, tests: [{...proof, file: 'tests/absent.test.js'}]}
    ]) assert.throws(() => validateClassifications([invalid], f.root));
    assert.throws(() => validateClassifications([entry, entry], f.root), /duplicate/);
  } finally { f.close(); }
});
function tap(line, counts = {tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0}) {
  return ['TAP version 13', line, '1..1', '# suites 0', '# cancelled 0', '# duration_ms 5',
    ...Object.entries(counts).map(([key, value]) => '# ' + key + ' ' + value)].join('\n');
}
test('mapped assertion must execute and pass, not merely exist or be skipped', () => {
  assert.doesNotThrow(() => verifyBehaviorResults(tap('ok 1 - updates browser title'), [proof.name]));
  assert.throws(() => verifyBehaviorResults(tap('ok 1 - unrelated'), [proof.name]), /Missing/);
  assert.throws(() => verifyBehaviorResults(tap('ok 1 - updates browser title # SKIP', {tests: 1, pass: 0, fail: 0, skipped: 1, todo: 0}), [proof.name]), /unskipped/);
  assert.throws(() => verifyBehaviorResults(tap('not ok 1 - updates browser title', {tests: 1, pass: 0, fail: 1, skipped: 0, todo: 0}), [proof.name]), /unskipped/);
  assert.throws(() => verifyBehaviorResults(tap('ok 1 - updates browser title\nok 2 - updates browser title', {tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0}), [proof.name]), /ambiguous/);
  assert.throws(() => verifyBehaviorResults('', [proof.name]), /complete/);
});

test('actual discovery executes the mapped test and rejects a missing, skipped or failing case', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.root, 'scripts/coverage'), {recursive: true});
    writeFileSync(join(f.root, 'scripts/coverage/browser-only.json'), JSON.stringify([entry]));
    const setup = "const test = require('node:test'); const assert = require('node:assert/strict');\n";
    const write = code => writeFileSync(join(f.root, proof.file), setup + code);
    write("test('updates browser title', () => assert.equal(1, 1));");
    assert.doesNotThrow(() => runBrowserBehaviors(f.root));
    write("test('unrelated', () => assert.equal(1, 1));");
    assert.throws(() => runBrowserBehaviors(f.root), /Missing or ambiguous/);
    write("test.skip('updates browser title', () => {});");
    assert.throws(() => runBrowserBehaviors(f.root), /unskipped/);
    write("test('updates browser title', () => assert.equal(1, 2));");
    assert.throws(() => runBrowserBehaviors(f.root), /Mapped browser test failed/);
  } finally { f.close(); }
});
