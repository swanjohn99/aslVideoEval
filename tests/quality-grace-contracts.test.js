import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scan} from '../scripts/quality/types.mjs';
import settings from '../config/quality/types.json' with {type:'json'};

test('teacher grace checks accept published items and reject malformed nested grace days', t => {
  const root = mkdtempSync(join(tmpdir(), 'grace-contracts-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const entries = ['shared/classes-data/scheduling.js', 'web/class-organization.js'];
  for (const path of ['shared/classes-data', entries[1], 'web/schedule-dates.js', 'web/collection-tag-model.js']) {
    cpSync(path, join(root, path), {recursive:true});
  }
  const caller = 'web/teacher.js';
  writeFileSync(join(root, caller), [
    "import {teacherGraceWarnings, teacherClassBoundary, openAssignmentCount} from './class-organization.js';",
    "import {scheduleConstraints} from '../shared/classes-data/scheduling.js';",
    "const published = {publication_state:'published'};",
    "const assignment = {...published, id:'a', type:'assignment', ends_at:10};",
    "teacherGraceWarnings({...published, timezone:'UTC', ends_at:10, units:[{...published, id:'u', ends_at:10, items:[{...assignment, grace_days:1}]}]}, 10);",
    "openAssignmentCount({...published, units:[{...published, assignments:[{...assignment, release_at:1}]}]});",
    "scheduleConstraints({kind:'unit', course:{}, item:{content_items:[{kind:'assignment', name:'Practice'}]}});",
    "const bad = {...published, ends_at:10, units:[{...published, items:[{...assignment, grace_days:'bad'}]}]};",
    'teacherGraceWarnings(bad, 10);',
    'teacherClassBoundary([bad], 10);'
  ].join('\n'));
  const {findings} = scan(root, {...settings, entries, roots:['web']});
  assert.deepEqual(findings.map(f => [f.file, f.line, f.code]), [[caller,9,2345], [caller,10,2322]]);
  for (const finding of findings) assert.match(finding.message, /grace_days/);
});
