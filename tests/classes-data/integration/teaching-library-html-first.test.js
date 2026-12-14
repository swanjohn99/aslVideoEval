import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read = path => readFile(new URL('../../../'+path,import.meta.url),'utf8');

test('both library hosts ship the same inert HTML shell and unique template IDs',async()=>{
  const partial=(await read('web/templates/teaching-library.html')).trimEnd();
  for(const path of ['web/library.html','web/index.html']){
    const html=await read(path);
    assert.ok(html.includes('<div id="teaching-library-host"><!-- html-partial: teaching-library.html -->'+partial+'<!-- /html-partial --></div>'),path);
    assert.equal(html.split('id="teaching-library-template"').length,2,path);
  }
  assert.match(partial,/<template id="teaching-library-template">\s*<section id="teaching-library-page"[^>]*hidden>/);
  const ids=[...partial.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const id of ['teaching-library-search','teaching-library-preview','teaching-library-description','teaching-library-save','teaching-library-close'])assert.ok(ids.includes(id),id);
});

test('controller clones static shell and binds existing controls without generating library page markup',async()=>{
  const js=await read('web/teaching-library.js');
  assert.match(js,/template\.content\.firstElementChild\.cloneNode\(true\)/);
  assert.doesNotMatch(js,/teaching-library-markup\.js/);
  assert.match(js,/if \(!\$\('teaching-library-page'\)\) mountTeachingLibrary/);
  assert.match(js,/page\.querySelector\('\.teaching-library-pending'\)/);
  assert.match(js,/studioCalloutBtn\.onclick/);
  assert.match(js,/function restoreAccount\(/);
  assert.match(js,/page\.closest\('dialog'\)\?\.addEventListener\('close'/);
});
