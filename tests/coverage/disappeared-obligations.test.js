import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {measure} from '../../scripts/coverage/run.mjs';
import {compare} from '../../scripts/coverage/report.mjs';

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-disappeared-'));
  mkdirSync(join(root, 'web'), {recursive: true});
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

test('deleting functions with blank lines and partial branch anchors does not report false disappeared obligations', t => {
  const scan = makeFixture(t);
  const base = `export function keep(session) {
  session?.dispose();
  return true;
}

export function removedA(media) {
  media?.dispose();
  for (const name of ['a', 'b']) {
    if (!name) return false;
  }
  return true;
}

export function removedB(flag) {
  if (flag) {
    return 1;
  }
  return 0;
}
`;
  const after = `export function keep(session) {
  session?.dispose();
  return true;
}
`;
  const testCode = `import assert from 'node:assert/strict';
import {keep} from '../web/mod.js';
assert.equal(keep({dispose() {}}), true);
assert.equal(keep(null), true);
`;
  const before = scan(
    'web/mod.js',
    base,
    `import assert from 'node:assert/strict';
import {keep, removedA, removedB} from '../web/mod.js';
assert.equal(keep({dispose() {}}), true);
assert.equal(keep(null), true);
assert.equal(removedA({dispose() {}}), true);
assert.equal(removedA(null), true);
assert.equal(removedB(true), 1);
assert.equal(removedB(false), 0);
`
  );
  const next = scan('web/mod.js', after, testCode);
  const result = compare(before, next);
  assert.deepEqual(result.failures, [], JSON.stringify(result));
});

test('coalesced covered branch on unchanged file is retained instead of failing', () => {
  const source = 'export function pick(flag) {\n  return flag ? "yes" : "no";\n}\n';
  const before = {
    schema: 1,
    tool: 'c8/V8',
    version: '12.0.0',
    files: [{
      file: 'web/pick.js',
      runtime: 'web',
      source,
      decisions: ['d1'],
      unmeasuredDecisions: [],
      lines: [{key: '["l1",0]', line: 2, hits: 2, owner: 'pick', anchor: 'return flag ? "yes" : "no";', text: 'pick:return flag ? "yes" : "no";'}],
      functions: [],
      branches: [
        {key: '["b1",0]', line: 2, hits: 1, kind: 'branch:0', context: 'd1', anchor: '? "yes"', text: 'b1'},
        {key: '["b2",0]', line: 2, hits: 1, kind: 'branch:0', context: 'd1', anchor: ': "no"', text: 'b2'}
      ]
    }]
  };
  const after = {
    ...before,
    files: [{
      ...before.files[0],
      branches: [
        {key: '["b-merged",0]', line: 2, hits: 2, kind: 'branch:0', context: 'd1', anchor: '? "yes" : "no"', text: 'b-merged'}
      ]
    }]
  };
  const result = compare(before, after);
  assert.deepEqual(result.failures, []);
  assert.equal(result.retainedBranches.length, 2);
});

test('genuine regression on unchanged sibling function and branch still fails', t => {
  const scan = makeFixture(t);
  const source = `export function a(flag) {
  return flag ? 1 : 2;
}
export function b(flag) {
  return flag ? 3 : 4;
}
`;
  const before = scan('web/pair.js', source, `import assert from 'node:assert/strict';
import {a, b} from '../web/pair.js';
assert.equal(a(true), 1);
assert.equal(a(false), 2);
assert.equal(b(true), 3);
assert.equal(b(false), 4);
`);
  const after = scan('web/pair.js', source, `import assert from 'node:assert/strict';
import {a} from '../web/pair.js';
assert.equal(a(true), 1);
assert.equal(a(false), 2);
`);
  const result = compare(before, after);
  assert.ok(result.failures.length > 0);
  assert.ok(result.failures.some(f => f.metric === 'lines' || f.metric === 'branches'));
});
