import test from 'node:test';
import assert from 'node:assert/strict';
import {offsetSrt, readRows} from '../../scripts/video-review/assemble.mjs';

test('mixed review results preserve order and incomplete evidence', () => {
  const rows = readRows('| Role | Script | Video and subtitles |\n| --- | --- | --- |\n| teacher | PASS | teacher.mp4 |\n| student | FAIL | Incomplete |');
  assert.deepEqual(rows, [{name:'teacher', status:'PASS'}, {name:'student', status:'FAIL'}]);
});

test('second clip subtitles carry across minute boundary and renumber', () => {
  assert.equal(offsetSrt('1\n00:00:00,200 --> 00:00:01,800\nLook here', 59900, 2),
    '3\n00:01:00,100 --> 00:01:01,700\nLook here');
});

import {gzipSync} from 'node:zlib';
import {ownedDocument, selectedChecks} from '../../scripts/prototype-review/suites.mjs';

test('cleanup refuses stale names and unrelated document IDs', () => {
  const bytes = gzipSync(JSON.stringify({id:'new', title:'Review 123'}));
  assert.throws(() => ownedDocument(bytes, 'old', 'Review 123'));
  assert.throws(() => ownedDocument(bytes, 'new', 'Renamed'));
  assert.equal(ownedDocument(bytes, 'new', 'Review 123').id, 'new');
});

test('only explicit live suites run writes', () => {
  assert.deepEqual(selectedChecks('roles'), ['teacher','student']);
  assert.deepEqual(selectedChecks('all'), ['teacher','student','classroom','media','library','offline','accessibility']);
  assert.throws(() => selectedChecks('unknown'));
});
