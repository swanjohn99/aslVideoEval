import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ESLint} from 'eslint';
import {boundaries, requireModuleCoverage} from '../scripts/quality/module-scope.mjs';
import {scanSource, compare} from '../scripts/quality/complexity.mjs';
import {scan as types} from '../scripts/quality/types.mjs';
import {scan as architecture} from '../scripts/quality/architecture.mjs';
import {scanDeadCode} from '../scripts/quality/dead-code.mjs';
import {scanDuplicates} from '../scripts/quality/duplication.mjs';
import settings from '../config/quality/types.json' with {type:'json'};

const files = Object.keys(boundaries);
const root = process.cwd();
const inside = file => files.includes(file);

async function checkSource(base, file, entries) {
  assert.ok(entries.includes(file), 'Missing type entry ' + file);
  const source = readFileSync(join(base, file), 'utf8');
  assert.deepEqual(compare([], await scanSource(source, file)), []);
}

test('both module boundaries have explicit entries, exact exports and zero absolute findings', async () => {
  const lint = new ESLint();
  const extraSchedulingExports = ['initializeClassDates', 'validateClassDates'];
  for (const [file, names] of Object.entries(boundaries)) {
    await checkSource(root, file, settings.entries);
    const api = await import('../' + file);
    const expected = file === 'shared/classes-data/scheduling.js'
      ? [...new Set([...names, ...extraSchedulingExports])]
      : [...names];
    assert.deepEqual(Object.keys(api).sort(), expected.sort());
    assert.equal(await lint.isPathIgnored(file), false);
    const [report] = await lint.lintFiles([file]);
    assert.deepEqual(report.messages, []);
  }
  const result = types(root);
  for (const path of [...files, 'web/class-organizer-ui.js', 'shared/classes-data/class-projection.js',
    'cloudflare/response-comment-blobs.js']) assert.ok(result.scope.includes(path), path);
  assert.deepEqual(result.findings.filter(f => inside(f.file) || f.file === '<compiler>'), []);
  assert.deepEqual(architecture(root).findings.filter(f => inside(f.from) || inside(f.to)), []);
  assert.deepEqual(scanDeadCode(root).filter(key => inside(JSON.parse(key)[1])), []);
  assert.deepEqual(scanDuplicates(root).filter(key => JSON.parse(key)[0].some(inside)), []);
});

test('a declaration cannot replace an omitted entry, relocated source or clean scan', async t => {
  const base = mkdtempSync(join(tmpdir(), 'module-scope-'));
  t.after(() => rmSync(base, {recursive:true, force:true}));
  const file = 'web/class-organization.js';
  mkdirSync(join(base, 'web'));
  writeFileSync(join(base, 'web/renamed.js'), 'export const valid = true;');
  writeFileSync(join(base, 'refactor.json'), JSON.stringify({kind:'refactor', paths:[file]}));
  await assert.rejects(checkSource(root, file, []), /Missing type entry/);
  await assert.rejects(checkSource(base, file, files), {code:'ENOENT'});
  writeFileSync(join(base, file), 'export function broken(');
  await assert.rejects(checkSource(base, file, files), /scanner error/);
  writeFileSync(join(base, file), 'export function excessive(a,b,c,d,e,f) {return a;}');
  await assert.rejects(checkSource(base, file, files), /max-params/);
});

test('coverage rejects missing modules, unloaded files and absent export evidence', () => {
  const report = {files: files.map(file => ({file, functions:boundaries[file].map(kind => ({kind, hits:1}))}))};
  requireModuleCoverage(report);
  const last = report.files.pop();
  assert.throws(() => requireModuleCoverage(report), /Missing or unloaded/);
  report.files.push({...last, all:true});
  assert.throws(() => requireModuleCoverage(report), /Missing or unloaded/);
  report.files.pop();
  last.functions[0].hits = 0;
  report.files.push(last);
  assert.throws(() => requireModuleCoverage(report), /Missing function evidence/);
});
