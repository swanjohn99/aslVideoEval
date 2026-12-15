import test from 'node:test';
import assert from 'node:assert/strict';
import {scanSource, compare} from '../scripts/quality/complexity.mjs';
const complex = (count, name = 'legacy') => `function ${name}(x) {${Array.from({length: count}, (_,i) => `if(x === ${i}) x++;`).join('')} return x;}`;
test('real scanner enforces new, worsening and improving functions individually', async () => {
  const before = await scanSource(complex(24));
  assert.equal(compare([], before).length, 1);
  assert.equal(compare(before, await scanSource(complex(25))).length, 1);
  assert.equal(compare(before, await scanSource(complex(23))).length, 0);
  assert.equal(compare(before, await scanSource('\n\n' + complex(24))).length, 0);
  const offset = await scanSource(complex(1) + complex(24, 'fresh'));
  assert.equal(compare(before, offset).length, 1);
  const fixed = await scanSource(complex(1));
  assert.equal(compare(fixed, before).length, 1);
});
test('parameters, depth and cognitive complexity use actual ESLint rules', async () => {
  const findings = await scanSource('function many(a,b,c,d,e,f) { if(a){if(b){if(c){if(d){if(e){return f;}}}}} }');
  for (const rule of ['max-params','max-depth','sonarjs/cognitive-complexity']) assert.ok(findings.some(f => f.rule === rule));
  assert.equal(compare([], findings).filter(f => f.rule === 'max-params').length, 1);
});
test('renames require current standards and scanner failure is not clean', async () => {
  const before = await scanSource(complex(24), 'shared/old.js');
  const after = await scanSource(complex(24), 'shared/new.js');
  assert.equal(compare(before, after).length, 1);
  await assert.rejects(scanSource('function broken( {'), /scanner error/);
});
test('ambiguous duplicate names cannot absorb an added violation', async () => {
  const before = await scanSource('const values = [' + complex(24) + ',' + complex(24) + '];');
  const after = await scanSource('const values = [' + complex(24) + ',' + complex(24) + ',' + complex(24) + '];');
  assert.equal(compare(before, after).length, 1);
});
test('deep nesting and cognitive limits block actual over-limit code', async () => {
  const source = 'function nested(x) {' + 'if(x){'.repeat(8) + 'return x;' + '}'.repeat(8) + '}';
  const findings = await scanSource(source);
  const failures = compare([], findings);
  assert.ok(failures.some(f => f.rule === 'max-depth'));
  assert.ok(failures.some(f => f.rule === 'sonarjs/cognitive-complexity'));
  const constructor = await scanSource('class Service { constructor(a,b,c,d,e,f) {} }');
  assert.ok(compare([], constructor).some(f => f.rule === 'max-params'));
  assert.ok((await scanSource('if(true){if(true){if(true){if(true){if(true){}}}}}')).some(f => f.function === '<module>'));
});

test('CRLF preserves duplicate function identities without concealing changes', async () => {
  const source = 'const values = [\n' + complex(24) + ',\n' + complex(24) + '\n];';
  const before = await scanSource(source);
  assert.equal(compare(before, await scanSource(source.replaceAll('\n', '\r\n'))).length, 0);
  assert.equal(compare(before, await scanSource(source.replace('];', ',' + complex(24) + '];').replaceAll('\n', '\r\n'))).length, 1);
});
