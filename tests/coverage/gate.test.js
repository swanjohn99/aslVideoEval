import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {measure, parseTestResults} from '../../scripts/coverage/run.mjs';
import {inventory, selectedTests, additionalExistingTests, planSelection} from '../../scripts/coverage/scope.mjs';
import {compare, readReport, summary} from '../../scripts/coverage/report.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coverage-fixture-'));
  for (const dir of ['shared/classes-data', 'web', 'tests', 'dist']) mkdirSync(join(root, dir), {recursive: true});
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const file = (name, content) => writeFileSync(join(root, name), content);
  const scan = name => measure(root, join(root, name), ['tests/policy.test.js']);
  return {root, file, scan, dispose: () => rmSync(root, {recursive: true, force: true})};
}
const policy = 'export function allowed(member) {\n  if (member) return true;\n  return false;\n}\n';
const both = "import {allowed} from '../shared/classes-data/model.js';\nimport assert from 'node:assert/strict';\nassert.equal(allowed(true), true);\nassert.equal(allowed(false), false);\n";

test('real V8 measurement includes unexecuted production files and identifies regressions independently', () => {
  const f = fixture();
  try {
    f.file('shared/classes-data/model.js', policy);
    f.file('web/unloaded.js', 'export function neverCalled() { return 3; }\n');
    f.file('tests/policy.test.js', both);
    const before = f.scan('before');
    const unloaded = before.files.find(file => file.file === 'web/unloaded.js');
    assert.ok(unloaded.lines.length && unloaded.lines.every(item => item.hits === 0));
    assert.ok(unloaded.functions.length && unloaded.functions.every(item => item.hits === 0));
    assert.ok(unloaded.branches.length && unloaded.branches.every(item => item.hits === 0));
    assert.equal(summary(before).web.nativeRuntime, 'unmeasured');
    f.file('tests/policy.test.js', both.replace('assert.equal(allowed(false), false);', ''));
    const after = f.scan('after');
    assert.ok(compare(before, after).failures.some(failure => failure.metric === 'branches'));
    assert.ok(compare(before, after).failures.some(failure => failure.metric === 'lines'));
    f.file('shared/new-module.js', 'export function newUnexecuted() { return 7; }\n');
    const added = f.scan('added');
    assert.ok(compare(before, added).failures.some(failure => failure.file === 'shared/new-module.js' && failure.reason.includes('95%')));
  } finally { f.dispose(); }
});

test('new uncovered critical decision cannot be concealed by unrelated coverage improvement', () => {
  const f = fixture();
  try {
    f.file('shared/classes-data/model.js', policy);
    f.file('web/unloaded.js', 'export const unused = 1;\n');
    f.file('tests/policy.test.js', both);
    const before = f.scan('before');
    f.file('shared/classes-data/model.js', policy.replace('if (member)', 'if (member === null) return null;\n  if (member)'));
    f.file('tests/policy.test.js', both + "import '../web/unloaded.js';\n");
    const after = f.scan('after');
    assert.ok(compare(before, after).failures.some(failure => failure.file.endsWith('model.js') && failure.reason === 'new or changed critical branch uncovered'));
  } finally { f.dispose(); }
});

test('required reports reject missing, malformed, empty and omitted module evidence', () => {
  const f = fixture();
  try {
    assert.throws(() => readReport(join(f.root, 'missing.json')), /unavailable/);
    f.file('invalid.json', '{}');
    assert.throws(() => readReport(join(f.root, 'invalid.json')), /Invalid or empty/);
    f.file('shared/classes-data/model.js', policy);
    f.file('tests/policy.test.js', both);
    f.file('web/other.js', 'export const other = 2;\n');
    f.scan('before');
    const path = join(f.root, 'before/report.json');
    assert.ok(readReport(path, inventory(f.root).map(entry => entry.file)).files.length);
    const report = JSON.parse(readFileSync(path));
    const originalLines = report.files[0].lines;
    report.files[0].lines = [];
    f.file('empty-module.json', JSON.stringify(report));
    assert.throws(() => readReport(join(f.root, 'empty-module.json'), inventory(f.root).map(entry => entry.file)), /Missing module line evidence/);
    report.files[0].lines = [...originalLines, originalLines[0]];
    f.file('duplicate.json', JSON.stringify(report));
    assert.throws(() => readReport(join(f.root, 'duplicate.json'), inventory(f.root).map(entry => entry.file)), /duplicate coverage identity/);
    report.files[0].lines = originalLines;
    report.collection.executedModules = 0;
    f.file('empty.json', JSON.stringify(report));
    assert.throws(() => readReport(join(f.root, 'empty.json')), /empty/);
    report.collection.executedModules = 1;
    const removed = report.files.pop();
    report.inventory = report.inventory.filter(file => file !== removed.file);
    f.file('omitted.json', JSON.stringify(report));
    assert.throws(() => readReport(join(f.root, 'omitted.json'), inventory(f.root).map(entry => entry.file)), /empty|inventory/i);
  } finally { f.dispose(); }
});

test('source mapped TypeScript is counted once and source movement retains branch obligations', () => {
  const f = fixture();
  try {
    f.file('shared/classes-data/model.js', policy);
    f.file('tests/policy.test.js', both);
    const before = f.scan('before');
    f.file('shared/classes-data/model.js', '\n\n' + policy);
    assert.deepEqual(compare(before, f.scan('shifted')).failures, []);
    const source = 'export function mapped() { return 42; }\n';
    f.file('shared/original.ts', source);
    const map = {version: 3, file: 'compiled.js', sources: ['../shared/original.ts'], sourcesContent: [source], names: [], mappings: 'AAAA'};
    f.file('dist/compiled.js', source + '//# sourceMappingURL=data:application/json;base64,' + Buffer.from(JSON.stringify(map)).toString('base64'));
    f.file('shared/entry.js', "export {mapped} from '../dist/compiled.js';\n");
    f.file('tests/policy.test.js', both + "import {mapped} from '../shared/entry.js';\nassert.equal(mapped(), 42);\n");
    const mapped = f.scan('mapped');
    assert.ok(mapped.files.find(file => file.file === 'shared/original.ts').lines.some(item => item.hits > 0));
    assert.equal(mapped.files.filter(file => file.file === 'shared/original.ts').length, 1);
    assert.ok(!inventory(f.root).some(file => file.file.startsWith('dist/')));
  } finally { f.dispose(); }
});



test('changed multiline critical guards remain new obligations despite identical V8 first lines', () => {
  const f = fixture();
  try {
    const beforeSource = policy.replace('  if (member)', '  if (\n    member === null\n  ) return null;\n  if (member)');
    f.file('shared/classes-data/model.js', beforeSource);
    f.file('tests/policy.test.js', both);
    const before = f.scan('before');
    f.file('shared/classes-data/model.js', beforeSource.replace('member === null', 'member === undefined'));
    const after = f.scan('after');
    assert.ok(compare(before, after).failures.some(failure => failure.reason === 'new or changed critical branch uncovered'));
  } finally { f.dispose(); }
});

test('a real all-files report without production execution is rejected', () => {
  const f = fixture();
  try {
    f.file('shared/no-execution.js', 'export const neverExecuted = 1;\n');
    f.file('tests/policy.test.js', "import test from 'node:test';\ntest('empty harness', () => {});\n");
    assert.throws(() => f.scan('empty'), /Empty V8 collection/);
  } finally { f.dispose(); }
});

test('newly observed unchanged legacy decisions stay gaps while a new guard is enforced', () => {
  const f = fixture();
  try {
    f.file('shared/classes-data/model.js', policy);
    f.file('web/sentinel.js', 'export const sentinel = 1;\n');
    f.file('tests/policy.test.js', "import '../web/sentinel.js';\n");
    const before = f.scan('before');
    f.file('tests/policy.test.js', both.replace('assert.equal(allowed(false), false);', '') + "import '../web/sentinel.js';\n" );
    const after = f.scan('after');
    assert.deepEqual(compare(before, after).failures, [], 'observing existing legacy decisions is not new code');
    f.file('shared/classes-data/model.js', policy.replace('  if (member)', '  if (member === null) return null;\n  if (member)'));
    assert.ok(compare(before, f.scan('changed')).failures.some(failure => failure.reason === 'new or changed critical branch uncovered'));
  } finally { f.dispose(); }
});


test('coverage test summaries fail on skips, failures, cancellations, todo and incomplete output', () => {
  const clean = '# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1.5\n';
  assert.equal(parseTestResults(clean).tests, 2);
  for (const field of ['fail', 'cancelled', 'skipped', 'todo']) assert.throws(() => parseTestResults(clean.replace('# ' + field + ' 0', '# ' + field + ' 1')), /complete passing, unskipped/);
  assert.throws(() => parseTestResults('# tests 2\n'), /complete passing, unskipped/);
});


test('superset execution does not turn improved V8 range detail into a regression', () => {
  for (const removed of ['assert.equal(allowed(false), false);', 'assert.equal(allowed(true), true);']) {
    const f = fixture();
    try {
      f.file('shared/classes-data/model.js', policy);
      f.file('tests/policy.test.js', both.replace(removed, ''));
      const before = f.scan('before');
      f.file('tests/policy.test.js', both);
      const after = f.scan('after');
      assert.deepEqual(compare(before, after).failures, [], JSON.stringify({before: before.files[0].branches, after: after.files[0].branches}));
    } finally { f.dispose(); }
  }
});

test('an uncovered critical guard outcome change cannot borrow an existing return anchor', async () => {
  const f = fixture();
  try {
    const beforeSource = policy.replace('  if (member)', '  if (member === null) return false;\n  if (member)');
    const afterSource = beforeSource.replace('if (member === null) return false;', 'if (member === null) return true;');
    const beforePolicy = await import('data:text/javascript;base64,' + Buffer.from(beforeSource).toString('base64'));
    const afterPolicy = await import('data:text/javascript;base64,' + Buffer.from(afterSource).toString('base64'));
    assert.equal(beforePolicy.allowed(null), false);
    assert.equal(afterPolicy.allowed(null), true, 'candidate incorrectly authorizes the null caller');
    f.file('shared/classes-data/model.js', beforeSource);
    f.file('tests/policy.test.js', both);
    const before = f.scan('before');
    f.file('shared/classes-data/model.js', afterSource);
    const after = f.scan('after');
    assert.ok(compare(before, after).failures.some(failure => failure.reason === 'new or changed critical branch uncovered'));
  } finally { f.dispose(); }
});

test('catch, switch default and default parameter outcomes cannot borrow existing anchors', async () => {
  const cases = [
    {
      source: 'export function allowed(member) {\n try {\n  if(member === null) throw Error("denied");\n  if(member) return true;\n  return false;\n } catch {\n  return false;\n }\n}\n',
      from: 'catch {\n  return false;\n }', to: 'catch {\n  return true;\n }', argument: null,
    },
    {
      source: 'export function allowed(member) {\n switch(member) {\n case true: return true;\n case false: return false;\n default:\n  return false;\n }\n}\n',
      from: 'default:\n  return false;', to: 'default:\n  return true;', argument: null,
    },
    {
      source: 'export function allowed(member = false) {\n if(member) return true;\n return false;\n}\n',
      from: 'member = false', to: 'member = true', argument: undefined, reason: 'new or changed critical default has no independent branch evidence',
    },
  ];
  const missed = [];
  for (const scenario of cases) {
    const f = fixture();
    try {
      const candidate = scenario.source.replace(scenario.from, scenario.to) + Array.from({length: 20}, (_, i) => 'export const unrelated' + i + ' = ' + i + ';').join('\n') + '\n';
      const beforePolicy = await import('data:text/javascript;base64,' + Buffer.from(scenario.source).toString('base64'));
      const afterPolicy = await import('data:text/javascript;base64,' + Buffer.from(candidate).toString('base64'));
      assert.equal(beforePolicy.allowed(scenario.argument), false);
      assert.equal(afterPolicy.allowed(scenario.argument), true);
      f.file('shared/classes-data/model.js', scenario.source);
      f.file('tests/policy.test.js', both);
      const before = f.scan('before');
      f.file('shared/classes-data/model.js', candidate);
      const after = f.scan('after');
      const verdict = compare(before, after);
      if (!verdict.failures.some(failure => failure.reason === (scenario.reason || 'new or changed critical branch uncovered'))) missed.push({scenario: scenario.from, failures: verdict.failures});
    } finally { f.dispose(); }
  }
  assert.deepEqual(missed, []);
});


test('covered decision updates preserve unrelated untested sibling decisions', () => {
  const scenarios = [
    {
      before: policy.replace('  if (member)', '  if (member === null) return true;\n  if (member)'),
      from: 'if (member) return true;', to: 'if (member) return Boolean(member);', extra: '',
    },
    {
      before: 'export function allowed(member) {\n switch(member) {\n case true: return true;\n case false: return false;\n default:\n  return false;\n }\n}\n',
      from: ' default:', to: ' case null: return false;\n default:', extra: 'assert.equal(allowed(null), false);\n',
    },
  ];
  for (const scenario of scenarios) {
    const f = fixture();
    try {
      f.file('shared/classes-data/model.js', scenario.before);
      f.file('tests/policy.test.js', both);
      const before = f.scan('before');
      f.file('shared/classes-data/model.js', scenario.before.replace(scenario.from, scenario.to));
      f.file('tests/policy.test.js', both + scenario.extra);
      const after = f.scan('after');
      assert.deepEqual(compare(before, after).failures, [], scenario.from);
    } finally { f.dispose(); }
  }
});


test('candidate selection separates browserless media and sync from native Chromium suites', () => {
  const f = fixture();
  try {
    f.file('package.json', JSON.stringify({type: 'module', scripts: {'test:baseline': 'node --test tests/policy.test.js'}}));
    mkdirSync(join(f.root, 'tests/media-functional'), {recursive: true});
    f.file('tests/media-functional/lifecycle.test.js', '');
    f.file('tests/media-functional/lifecycle-browser.test.js', '');
    mkdirSync(join(f.root, 'tests/functional-sync/browser'), {recursive: true});
    f.file('tests/functional-sync/concurrency.test.js', '');
    f.file('tests/functional-sync/browser/indexed-recovery.test.js', '');
    const selected = selectedTests(f.root);
    assert.ok(selected.includes('tests/functional-sync/concurrency.test.js'));
    assert.ok(!selected.includes('tests/functional-sync/browser/indexed-recovery.test.js'));
    assert.ok(selected.includes('tests/policy.test.js'));
    for (const file of additionalExistingTests) assert.ok(selected.includes(file));
    assert.ok(selected.includes('tests/media-functional/lifecycle.test.js'));
    assert.ok(!selected.includes('tests/media-functional/lifecycle-browser.test.js'));
  } finally { f.dispose(); }
});


test('base and head selection union preserves removed selectors and rejects missing prior suites', () => {
  const before = fixture(), after = fixture();
  const setup = (f, names) => {
    f.file('package.json', JSON.stringify({type: 'module', scripts: {'test:baseline': 'node --test ' + names.join(' ')}}));
    for (const name of [...additionalExistingTests, 'tests/old.test.js', 'tests/new.test.js']) f.file(name, '');
  };
  try {
    setup(before, ['tests/old.test.js']);
    setup(after, ['tests/new.test.js']);
    const changed = planSelection(before.root, after.root);
    assert.ok(changed.removedSelection.includes('tests/old.test.js'));
    assert.ok(changed.addedSelection.includes('tests/new.test.js'));
    assert.ok(changed.commonTests.includes('tests/old.test.js'), 'removing a selector cannot remove base evidence');
    assert.ok(changed.commonTests.includes('tests/new.test.js'));
    assert.deepEqual(changed.missingFromHead, []);
    rmSync(join(after.root, 'tests/old.test.js'));
    assert.ok(planSelection(before.root, after.root).missingFromHead.includes('tests/old.test.js'));
    after.file('package.json', JSON.stringify({type: 'module', scripts: {'test:baseline': 'node --test tests/new.test.js tests/fresh.test.js'}}));
    after.file('tests/fresh.test.js', '');
    const fresh = planSelection(before.root, after.root);
    assert.ok(fresh.newFiles.includes('tests/fresh.test.js'));
    assert.ok(fresh.supplementalTests.includes('tests/fresh.test.js'));
    assert.ok(!fresh.commonTests.includes('tests/fresh.test.js'));
  } finally { before.dispose(); after.dispose(); }
});


test('covering a duplicate public decision cannot conceal a changed private decision', async () => {
  const f = fixture();
  try {
    const privatePolicy = policy.replace('  if (member)', '  if (member === null) return false;\n  if (member)');
    const publicPolicy = privatePolicy.replace('function allowed', 'function publicAllowed').replace('member === null) return false', 'member === null) return true');
    const original = privatePolicy + publicPolicy;
    const candidate = privatePolicy.replace('member === null) return false', 'member === null) return true') + publicPolicy;
    const tests = both + "import {publicAllowed} from '../shared/classes-data/model.js';\nassert.equal(publicAllowed(true), true);\nassert.equal(publicAllowed(false), false);\n";
    f.file('shared/classes-data/model.js', original);
    f.file('tests/policy.test.js', tests);
    const before = f.scan('before');
    f.file('shared/classes-data/model.js', candidate);
    f.file('tests/policy.test.js', tests + 'assert.equal(publicAllowed(null), true);\n');
    const after = f.scan('after');
    const changed = await import('data:text/javascript;base64,' + Buffer.from(candidate).toString('base64'));
    assert.equal(changed.allowed(null), true, 'private policy now wrongly permits anonymous access');
    assert.ok(compare(before, after).failures.some(failure => failure.reason === 'new or changed critical branch uncovered'));
  } finally { f.dispose(); }
});

test('only an exact hit on identical candidate source preserves a missing supplemental range', () => {
  const branch = {key: 'private:guard', line: 1, hits: 1, anchor: 'guard'};
  const report = (branches, source = 'guard') => ({files: [{file: 'web/example.js', source, branches, lines: [], functions: []}]});
  const base = report([branch]);
  const missing = report([]);
  const retained = compare(base, missing, report([branch]));
  assert.deepEqual(retained.failures, []);
  assert.equal(retained.retainedBranches.length, 1);
  for (const other of [report([{...branch, hits: 0}]), report([{...branch, key: 'public:guard'}]), report([branch], 'different')]) {
    assert.equal(compare(base, missing, other).failures.length, 1);
  }
  assert.equal(compare(base, report([{...branch, hits: 0}]), base).failures.length, 1);
});
