import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {difference, cloneIdentities, scanDuplicates} from '../scripts/quality/duplication.mjs';

test('findings cannot offset and removed findings fail when reintroduced', () => {
  assert.deepEqual(difference(['old'], ['new']), {new: ['new'], existing: 0, resolved: 1});
  assert.deepEqual(difference([], ['old']).new, ['old']);
  assert.equal(difference(['a', 'a'], ['a']).resolved, 1);
});
test('clone identities ignore lines but preserve paths and fragment identity', () => {
  const report = {statistics:{total:{}}, duplicates:[{firstFile:{name:'a',start:2},secondFile:{name:'b',start:6},fragment:'let a = 1;',format:'javascript'}]};
  const before=cloneIdentities(report,'/tmp');
  report.duplicates[0].firstFile.start=30;
  assert.deepEqual(cloneIdentities(report,'/tmp'),before);
  report.duplicates[0].firstFile.name='renamed';
  assert.equal(difference(before,cloneIdentities(report,'/tmp')).new.length,1);
  assert.throws(()=>cloneIdentities({},'/tmp'));
});
test('real jscpd detects significant new clone', () => {
  const root=mkdtempSync(join(tmpdir(),'clone-fixture-'));
  try {
    mkdirSync(join(root,'shared'));
    const source=Array.from({length:20},(_,i)=>`console.log('distinct-${i}', ${i} + Math.random());`).join('\n');
    writeFileSync(join(root,'shared/a.js'),source);
    const before=scanDuplicates(root);
    assert.equal(before.length,0);
    writeFileSync(join(root,'shared/b.js'),source);
    assert.ok(difference(before,scanDuplicates(root)).new.length>0);
    assert.throws(()=>scanDuplicates(root,join(root,'missing-toolchain')));
  } finally {rmSync(root,{recursive:true,force:true});}
});
