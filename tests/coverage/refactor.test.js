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
  put('tests/run.test.js', "import assert from 'node:assert/strict'; import {allowed, sibling} from '../shared/classes-data/model.js'; assert.equal(allowed(true), true); assert.equal(allowed(false), false); assert.equal(sibling(), 2);\n");
  let run = 0;
  return source => {put('shared/classes-data/model.js', source); return measure(root, join(root, 'run-' + run++), ['tests/run.test.js']);};
}
const original = 'export function allowed(member) {\n if (member) return true;\n return false;\n}\nexport function sibling() {\n return 2;\n}\n';

test('formatting, comments, braces and unambiguous function movement preserve executable obligations', t => {
  const scan = fixture(t);
  const before = scan(original);
  const after = scan('/* moved intact */\nexport function sibling() { return 2; }\n\nexport function allowed(\n member\n)\n{\n // formatting only\n if (\n member\n )\n return true;\n return false;\n}\n');
  assert.deepEqual(compare(before, after).failures, []);
  assert.ok(after.files[0].lines.every(line => !['{', '}', '// formatting only'].includes(line.text)));
  assert.deepEqual(compare(before, after).changed, []);
});

test('formatting cannot conceal a real uncovered guard or insufficient changed executable lines', t => {
  const scan = fixture(t);
  const before = scan(original);
  const after = scan(original.replace(' if (member)', ' if (member === null) {\n return true;\n }\n if (member)') + '\nexport function never() {\n return 9;\n}\n');
  const result = compare(before, after);
  assert.ok(result.failures.some(item => item.reason === 'new or changed critical branch uncovered'));
  assert.ok(result.failures.some(item => item.reason.includes('95%')));
});
