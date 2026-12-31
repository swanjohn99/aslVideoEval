import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read = path => readFile(new URL('../../../'+path,import.meta.url),'utf8');

test('library host ships the inert HTML shell and unique template IDs',async()=>{
  const partial=(await read('web/templates/teaching-library.html')).trimEnd();
  for(const path of ['web/library.html']){
    const html=await read(path);
    assert.ok(html.includes('<div id="teaching-library-host"><!-- html-partial: teaching-library.html -->'+partial+'<!-- /html-partial --></div>'),path);
    assert.equal(html.split('id="teaching-library-template"').length,2,path);
  }
  assert.match(partial,/<template id="teaching-library-template">\s*<section id="teaching-library-page"[^>]*hidden>/);
  const ids=[...partial.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const id of ['teaching-library-search','teaching-library-preview','teaching-library-description','teaching-library-save','teaching-library-close'])assert.ok(ids.includes(id),id);
});

test('controller uses static shell without generating legacy library page markup',async()=>{
  const js=await read('web/class-library-ui.js');
  assert.doesNotMatch(js,/teaching-library-markup\.js/);
  assert.match(js,/classes-node-editor-template/);
});
