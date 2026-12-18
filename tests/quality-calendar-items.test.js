import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scan} from '../scripts/quality/types.mjs';
import settings from '../config/quality/types.json' with {type:'json'};

test('calendar constraints reject numeric kinds through a projected unit variable', t => {
  const root = mkdtempSync(join(tmpdir(), 'calendar-items-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  cpSync('shared/classes-data', join(root, 'shared/classes-data'), {recursive:true});
  mkdirSync(join(root, 'web'));
  writeFileSync(join(root, 'web/calendar.js'), [
    "import {scheduleConstraints} from '../shared/classes-data/scheduling.js';",
    "const item = {content_items:[{kind:123, name:'Practice', ends_at:1}]};",
    "scheduleConstraints({kind:'unit', course:{}, item});"
  ].join('\n'));
  const {findings} = scan(root, {...settings, entries:['shared/classes-data/scheduling.js'], roots:['web']});
  assert.deepEqual(findings.map(f => [f.file, f.line, f.code]), [['web/calendar.js', 3, 2322]]);
  assert.match(findings[0].message, /kind/);
});
