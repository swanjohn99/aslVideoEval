import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../../../'+path,import.meta.url),'utf8');
test('teacher and student Classes use a single native hierarchy template set',async()=>{
  const partial=(await read('web/templates/classes-hierarchy.html')).trimEnd(),html=await read('web/classes.html');
  assert.ok(html.includes('<!-- html-partial: classes-hierarchy.html -->'+partial+'<!-- /html-partial -->'));
  const ids=[...partial.matchAll(/<template id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,new Set(ids).size);
  for(const path of ['web/classes-data/preview.js','web/classes-data/student-classes-view.js','web/class-browser.js']){
    const js=await read(path);
    for(const match of js.matchAll(/cloneHtmlTemplate\('(hierarchy-[a-z-]+)'\)/g))assert.ok(ids.includes(match[1]),match[1]);
    assert.doesNotMatch(js,/createElementNS/);
  }
  for(const kind of ['class','unit','lesson','assignment'])assert.ok(ids.includes('hierarchy-icon-'+kind+'-template'));
});
