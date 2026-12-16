import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {scan, compare} from '../scripts/quality/architecture.mjs';

function fixture(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'architecture-fixture-'));
  try {
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), {recursive: true});
      writeFileSync(join(root, path), source);
    }
    return fn(root);
  } finally { rmSync(root, {recursive: true, force: true}); }
}

test('real scanner allows public controls and injected domain dependencies', () => fixture({
  'web/app.js': "import {control} from './classes-data/views/controls.js'; control();",
  'web/classes-data/views/controls.js': 'export const control = () => 1;',
  'shared/domain.js': 'export const load = read => read();',
}, root => assert.deepEqual(scan(root).findings, [])));

test('real scanner detects private imports, cycles and runtime edges', () => fixture({
  'web/app.js': "import './classes-data/views/private.js'; import './b.js';",
  'web/b.js': "import './app.js';",
  'web/classes-data/views/private.js': 'export const value = 1;',
  'shared/domain.js': "import '../cloudflare/api.js';",
  'cloudflare/api.js': "import '../web/b.js';",
}, root => {
  const rules = scan(root).findings.map(item => item.rule);
  for (const rule of ['classes-private-views', 'no-circular', 'shared-does-not-import-runtime', 'worker-does-not-import-browser']) assert.ok(rules.includes(rule), rule);
}));

test('real scanner rejects indirect infrastructure access through an innocently named helper', () => fixture({
  'web/classes-data/views/list.js': "import '../format.js';",
  'web/classes-data/format.js': "import './preview.js';",
  'web/classes-data/preview.js': 'export const load = () => fetch("/");',
}, root => assert.ok(scan(root).findings.some(item => item.rule === 'domain-uses-injected-infrastructure' && item.to.endsWith('/preview.js')))));

test('individual edges cannot offset, fixed edges cannot return, and renames retain identity', () => {
  const a = {rule: 'private', from: 'a.js', to: 'private.js'};
  const b = {...a, from: 'b.js'};
  assert.deepEqual(compare([a], [b]).added, [b]);
  assert.deepEqual(compare([], [a]).added, [a]);
  assert.deepEqual(compare([a], [b], new Map([['a.js', 'b.js']])).added, []);
  assert.equal(compare([a], []).resolved.length, 1);
});

test('failed scanner cannot be mistaken for a clean scan', () => fixture({
  'shared/domain.js': 'export const value = 1;',
}, root => assert.throws(() => scan(root, join(root, 'missing-config.json')))));

test('real scanner reports unresolved imports', () => fixture({
  'shared/domain.js': "import './missing.js';",
}, root => assert.ok(scan(root).findings.some(item => item.rule === 'no-unresolved'))));

test('real scanner comparison rejects replacement and reintroduction, allows rename and resolution', () => fixture({
  'web/a.js': "import './classes-data/views/private.js';",
  'web/classes-data/views/private.js': 'export const value = 1;',
}, root => {
  const initial = scan(root).findings;
  rmSync(join(root, 'web/a.js'));
  writeFileSync(join(root, 'web/b.js'), "import './classes-data/views/private.js';");
  const replacement = scan(root).findings;
  assert.equal(compare(initial, replacement).added.length, 1);
  assert.equal(compare(initial, replacement, new Map([['web/a.js', 'web/b.js']])).added.length, 0);
  writeFileSync(join(root, 'web/b.js'), 'export const value = 1;');
  const fixed = scan(root).findings;
  assert.equal(compare(replacement, fixed).resolved.length, 1);
  writeFileSync(join(root, 'web/b.js'), "import './classes-data/views/private.js';");
  assert.equal(compare(fixed, scan(root).findings).added.length, 1);
}));

test('empty scope is a scanner failure', () => fixture({}, root => assert.throws(() => scan(root), /scope is empty/)));

test('only Classes internals may import the workspace store, even through a renamed helper', () => fixture({
  'web/library-page.js': "import './classes-data/library-catalog.js';",
  'web/classes-data/library-catalog.js': "import './workspace-store.js';",
  'web/classes-data/workspace-store.js': 'export const read = () => 1;',
}, root => {
  const allowed = scan(root).findings;
  assert.deepEqual(allowed, []);
  const to = 'web/classes-data/workspace-store.js';
  const rule = 'classes-private-workspace-store';
  const page = join(root, 'web/library-page.js');
  writeFileSync(page, "import './classes-data/workspace-store.js';");
  const direct = scan(root).findings;
  assert.deepEqual(compare(allowed, direct).added, [{rule, from: 'web/library-page.js', to}]);
  writeFileSync(page, "import './format.js';");
  writeFileSync(join(root, 'web/format.js'), "export * from './classes-data/workspace-store.js';");
  assert.deepEqual(compare(direct, scan(root).findings).added, [{rule, from: 'web/format.js', to}]);
}));
