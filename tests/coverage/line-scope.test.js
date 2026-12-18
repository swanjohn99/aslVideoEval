import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {measure} from '../../scripts/coverage/run.mjs';
import {compare} from '../../scripts/coverage/report.mjs';

function makeFixture(t, dir) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-line-scope-'));
  mkdirSync(join(root, dir), {recursive: true});
  mkdirSync(join(root, 'tests'), {recursive: true});
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  t.after(() => rmSync(root, {recursive: true, force: true}));
  let run = 0;
  return (file, source, testCode) => {
    writeFileSync(join(root, file), source);
    writeFileSync(join(root, 'tests/case.test.js'), testCode);
    return measure(root, join(root, 'run-' + run++), ['tests/case.test.js']);
  };
}

const sampleBase = `function get(id) { return {dirty: id === 'd'}; }
function report() {}
function send(target, opts) { return opts.online ? target : 'offline'; }
export function helperA(id) {
  const cs = get(id);
  return cs.dirty ? 'a' : 'b';
}
export function launcher(id, online, run) {
  const cs = get(id);
  if (!id) {
    return null;
  }
  if (cs.dirty) {
    if (!online) {
      return 'offline';
    }
  }
  return run({
    accountId: id,
    onStatus: report
  });
}
export function helperB(id) {
  const cs = get(id);
  return cs.dirty ? 'c' : 'd';
}
export function untouched(id, flag) {
  if (flag) {
    return {
      accountId: id,
      onStatus: report
    };
  }
  return null;
}
`;

const sampleShortLauncher = sampleBase.replace(
  /export function launcher[\s\S]*?\n\}/,
  `export function launcher(id, online, run) {\n  return run(send({accountId: id, onStatus: report}, {online}));\n}`
);

const sampleTest = (extra = "assert.equal(helperB('d'), 'c');") =>
  `import assert from 'node:assert/strict';
import {helperA, launcher, helperB} from '../web/sample.js';
assert.equal(helperA('d'), 'a');
assert.equal(launcher('d', false, x => x), 'offline');
assert.deepEqual(launcher('x', true, x => x).accountId, 'x');
${extra}
`;

test('rewriting a launcher does not shift sibling covered line obligations', t => {
  const scan = makeFixture(t, 'web');
  const before = scan('web/sample.js', sampleBase, sampleTest());
  const after = scan('web/sample.js', sampleShortLauncher, sampleTest());
  const result = compare(before, after);
  assert.deepEqual(result.failures, [], JSON.stringify(result));
  assert.deepEqual(result.changed.map(item => ({file: item.file, percent: item.percent})), [
    {file: 'web/sample.js', percent: 100},
  ]);
});

test('inserting a covered nested helper does not shift closing-brace obligations', t => {
  const scan = makeFixture(t, 'web');
  const nestedBase = `export function outer(flag) {
  function skipped(value) {
    if (value) {
      return 1;
    }
    return 0;
  }
  if (flag) {
    return skipped.name;
  }
  return '';
}
`;
  const nestedAfter = nestedBase.replace(
    '  function skipped(',
    '  function added(value) {\n    return value;\n  }\n  function skipped('
  ).replace('return skipped.name;', 'return added(skipped.name);');
  const testCode = `import assert from 'node:assert/strict';
import {outer} from '../web/nested.js';
assert.equal(outer(true), 'skipped');
`;
  const before = scan('web/nested.js', nestedBase, testCode);
  const after = scan('web/nested.js', nestedAfter, testCode);
  const result = compare(before, after);
  assert.deepEqual(result.failures, [], JSON.stringify(result));
  assert.deepEqual(result.changed.map(item => ({file: item.file, percent: item.percent})), [
    {file: 'web/nested.js', percent: 100},
  ]);
});

test('stopping execution of an unchanged sibling function still reports regression', t => {
  const scan = makeFixture(t, 'web');
  const before = scan('web/sample.js', sampleBase, sampleTest());
  const after = scan('web/sample.js', sampleShortLauncher, sampleTest(''));
  const result = compare(before, after);
  const helperBStart = sampleShortLauncher.split('\n').findIndex(line => line.includes('function helperB')) + 1;
  assert.ok(
    result.failures.some(item => item.metric === 'lines' && item.line >= helperBStart && item.reason === 'previously covered obligation regressed'),
    JSON.stringify(result)
  );
});

test('removing a covered line entry without deleting its source line reports disappearance', t => {
  const scan = makeFixture(t, 'web');
  const before = scan('web/sample.js', sampleBase, sampleTest());
  const after = structuredClone(before);
  const file = after.files[0];
  const targetLine = sampleBase.split('\n').findIndex(line => line.includes('const cs = get(id);')) + 1;
  file.lines = file.lines.filter(item => item.line !== targetLine);
  const result = compare(before, after);
  assert.ok(
    result.failures.some(item => item.metric === 'lines' && item.line === targetLine && item.reason === 'previously covered obligation disappeared from coverage'),
    JSON.stringify(result)
  );
});

test('renaming a critical function cannot evade changed-line or critical-branch gates', t => {
  const scan = makeFixture(t, 'shared/classes-data');
  const baseSource = 'export function check(a) {\n  if (a) return true;\n  return false;\n}\n';
  const headSource = 'export function checkRenamed(a) {\n  if (a === null) {\n    return null;\n  }\n  if (a) return true;\n  return false;\n}\n';
  const makeTest = name => `import assert from 'node:assert/strict';\nimport {${name}} from '../shared/classes-data/model.js';\nassert.equal(${name}(true), true);\nassert.equal(${name}(false), false);\n`;
  const before = scan('shared/classes-data/model.js', baseSource, makeTest('check'));
  const after = scan('shared/classes-data/model.js', headSource, makeTest('checkRenamed'));
  const result = compare(before, after);
  assert.ok(result.failures.some(item => item.reason === 'changed c8-line coverage below 95%'), JSON.stringify(result));
  assert.ok(result.failures.some(item => item.reason === 'new or changed critical branch uncovered'), JSON.stringify(result));
});
