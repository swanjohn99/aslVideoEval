import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {measure} from '../../scripts/coverage/run.mjs';
import {compare} from '../../scripts/coverage/report.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-refactor-'));
  for (const dir of ['shared/classes-data', 'tests']) mkdirSync(join(root, dir), {recursive: true});
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const put = (file, text) => writeFileSync(join(root, file), text);
  put('package.json', '{"type":"module"}');
  let run = 0;
  return (source, calls = 'assert.equal(allowed(true), true); assert.equal(allowed(false), false); assert.equal(sibling(), 2);') => {
    put('shared/classes-data/model.js', source);
    put('tests/run.test.js', "import assert from 'node:assert/strict'; import {allowed, sibling} from '../shared/classes-data/model.js'; " + calls + '\n');
    return measure(root, join(root, 'run-' + run++), ['tests/run.test.js']);
  };
}
const original = 'export function allowed(member) {\n if (member) return true;\n return false;\n}\nexport function sibling() {\n return 2;\n}\n';
const formatted = '/* moved intact */\nexport function sibling() { return 2; }\n\nexport function allowed(\n member\n)\n{\n // formatting only\n if (\n member\n )\n return true;\n return false;\n}\n';

test('formatting, comments, delimiter-only lines and unique function movement retain executable obligations', t => {
  const scan = fixture(t);
  const before = scan(original);
  const after = scan(formatted);
  const result = compare(before, after);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.changed, []);
});

test('formatting cannot conceal lost line, function or critical branch execution', t => {
  const scan = fixture(t);
  const before = scan(original);
  const after = scan(formatted, 'assert.equal(allowed(true), true);');
  const result = compare(before, after);
  for (const metric of ['lines', 'functions', 'branches']) {
    assert.ok(result.failures.some(item => item.metric === metric), metric + ': ' + JSON.stringify(result));
  }
});

test('formatting cannot conceal a new uncovered critical guard or insufficient changed executable lines', t => {
  const scan = fixture(t);
  const before = scan(original);
  const after = scan(original.replace(' if (member)', ' if (member === null) {\n return true;\n }\n if (member)') + '\nexport function never() {\n return 9;\n}\n');
  const result = compare(before, after);
  assert.ok(result.failures.some(item => item.reason === 'new or changed critical branch uncovered'));
  assert.ok(result.failures.some(item => item.reason.includes('95%')));
});

test('formatting an already-uncovered legacy path does not invent lost execution', t => {
  const scan = fixture(t);
  const calls = 'assert.equal(allowed(false), false); assert.equal(sibling(), 2);';
  const result = compare(scan(original, calls), scan(formatted, calls));
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.changed, []);
});

test('duplicate moved source is not assumed to correspond', t => {
  const scan = fixture(t);
  const duplicate = 'sibling();\n';
  const before = scan(original + duplicate + duplicate);
  const after = scan(duplicate + original + duplicate);
  const result = compare(before, after);
  assert.ok(result.failures.some(item => item.reason.includes('ambiguous')), JSON.stringify(result));
});

test('optional statement semicolons and trailing commas do not create new executable obligations', t => {
  const scan = fixture(t);
  const before = scan(original + 'export const values = [1, 2,];\n');
  const after = scan(formatted.replaceAll('return 2;', 'return 2').replaceAll('return true;', 'return true').replaceAll('return false;', 'return false') + 'export const values = [\n  1,\n  2\n]\n');
  const result = compare(before, after);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.changed, []);
});
