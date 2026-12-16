import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {difference, cloneIdentities, scanDuplicates, scanDuplicationReport} from '../scripts/quality/duplication.mjs';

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

test('real jscpd scans authoritative HTML once and detects manual and template clones', () => {
  const root = mkdtempSync(join(tmpdir(), 'html-clone-fixture-'));
  try {
    const web = join(root, 'web'), templates = join(web, 'templates');
    mkdirSync(templates, {recursive: true});
    const source = Array.from({length: 20}, (_, i) =>
      '<section data-entry="' + i + '"><h2>Instruction ' + i + '</h2><button type="button">Open</button></section>'
    ).join('\n');
    const block = '<!-- html-partial: editor.html -->' + source + '<!-- /html-partial -->';
    writeFileSync(join(templates, 'editor.html'), source);
    for (const page of ['classes.html', 'library.html', 'index.html']) writeFileSync(join(web, page), block);
    const before = scanDuplicates(root);
    assert.deepEqual(before, []);
    assert.equal(readFileSync(join(web, 'classes.html'), 'utf8'), block);
    writeFileSync(join(web, 'manual.html'), source);
    const manual = scanDuplicationReport(root).duplicates;
    assert.ok(manual.some(clone => clone.format === 'markup' &&
      [clone.firstFile.name, clone.secondFile.name].some(name => name.endsWith('manual.html')) &&
      [clone.firstFile.name, clone.secondFile.name].some(name => name.endsWith('templates/editor.html'))));
    rmSync(join(web, 'manual.html'));
    writeFileSync(join(web, 'classes.html'), block + '\n' + source);
    assert.ok(scanDuplicationReport(root).duplicates.some(clone =>
      [clone.firstFile.name, clone.secondFile.name].some(name => name.endsWith('classes.html'))));
    writeFileSync(join(web, 'classes.html'), block);
    writeFileSync(join(templates, 'copy.html'), source);
    assert.ok(difference(before, scanDuplicates(root)).new.length > 0);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('duplication scan rejects invalid generated snapshots rather than hiding them', () => {
  const root = mkdtempSync(join(tmpdir(), 'html-stale-fixture-'));
  try {
    const web = join(root, 'web'), templates = join(web, 'templates');
    mkdirSync(templates, {recursive: true});
    const path = join(web, 'classes.html');
    writeFileSync(join(templates, 'editor.html'), '<div>source</div>');
    writeFileSync(path, '<!-- html-partial: editor.html --><div>tampered</div><!-- /html-partial -->');
    assert.throws(() => scanDuplicates(root), /Stale HTML partial/);
    writeFileSync(path, '<!-- html-partial: editor.html -->');
    assert.throws(() => scanDuplicates(root), /Malformed HTML partial/);
    writeFileSync(path, '<!-- html-partial: missing.html --><div>source</div><!-- /html-partial -->');
    assert.throws(() => scanDuplicates(root), /ENOENT/);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
