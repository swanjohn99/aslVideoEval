import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, cpSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scan, compare} from '../scripts/quality/types.mjs';
import settings from '../config/quality/types.json' with {type:'json'};

test('typed organizer rejects bad selections, preserves row fields and catches a broken unchanged caller', t => {
  const root = mkdtempSync(join(tmpdir(), 'organizer-contract-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const entry = 'web/class-organization.js';
  for (const path of ['shared/classes-data', entry, 'web/schedule-dates.js', 'web/collection-tag-model.js']) {
    cpSync(path, join(root, path), {recursive:true});
  }
  const caller = 'web/outline.js';
  writeFileSync(join(root, caller), [
    "import {organizerSelection, sortBrowserItems, openAssignmentCount} from './class-organization.js';",
    "const selection = organizerSelection({statuses:['draft']}, [], 'teaching');",
    "const rows = sortBrowserItems([{id:'a',extra:42}], selection.sort.classes);",
    '/** @type {number} */ const preserved = rows[0].extra;',
    "organizerSelection({statuses:42}, [], 'participating');",
    "sortBrowserItems(rows, {key:'date', direction:'sideways'});",
    '/** @type {string} */ const count = openAssignmentCount(rows[0]);',
    '/** @type {number} */ const size = selection.statuses.length;'
  ].join('\n'));
  const check = () => scan(root, {...settings, entries:[entry]}).findings;
  const prior = check();
  assert.deepEqual(prior.map(f => [f.file, f.line, f.code]), [5,6,7].map(line => [caller,line,2322]));
  const implementation = join(root, entry);
  const source = readFileSync(implementation, 'utf8');
  writeFileSync(implementation, source.replace('@returns {Selection}', '@returns {boolean}'));
  assert.ok(compare(prior, check()).added.some(f => f.file === caller && f.line === 8));
  writeFileSync(implementation, source);
  // A declaration must not replace the implementation in the checked graph.
  writeFileSync(join(root, 'web/class-organization.d.ts'),
    'export function organizerSelection(): never;');
  assert.throws(check, /shadowed module contract/);
});
