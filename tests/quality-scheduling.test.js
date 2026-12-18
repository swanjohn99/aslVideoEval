import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scan} from '../scripts/quality/types.mjs';
import settings from '../config/quality/types.json' with {type: 'json'};

test('checkJs checks scheduling arguments and returned values in reverse callers', t => {
  const root = mkdtempSync(join(tmpdir(), 'scheduling-contract-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const entry = 'shared/classes-data/scheduling.js';
  mkdirSync(join(root, 'shared/classes-data'), {recursive: true});
  for (const name of ['scheduling', 'schedule-dates', 'contracts']) {
    const file = 'shared/classes-data/' + name + '.js';
    copyFileSync(file, join(root, file));
  }
  mkdirSync(join(root, 'web'));
  const caller = 'web/student.js';
  writeFileSync(join(root, caller), [
    "import {participationWindow, scheduleStatus} from '../shared/classes-data/scheduling.js';",
    "const bounds = participationWindow({}, {}, {type:'assignment', grace_days:1});",
    "const status = scheduleStatus({...bounds, due:bounds.end}, 0);",
    "participationWindow({}, {}, {grace_days:'one'});",
    "scheduleStatus({cutoff:'tomorrow'});",
    "/** @type {boolean} */ const closed = status;",
    "/** @type {string} */ const end = bounds.end;"
  ].join('\n'));
  const {scope, findings} = scan(root, {...settings, entries: [entry]});
  assert.ok(scope.includes(caller));
  assert.deepEqual(findings.map(({file, line, code}) => [file, line, code]),
    [4, 5, 6, 7].map(line => [caller, line, 2322]));
});
