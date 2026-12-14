import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../../../'+path,import.meta.url),'utf8');
test('Classes organizer ships shared toolbar, date range and sort templates',async()=>{
  const partial=(await read('web/templates/classes-organizer.html')).trimEnd(),html=await read('web/classes.html');
  assert.ok(html.includes('<!-- html-partial: classes-organizer.html -->'+partial+'<!-- /html-partial -->'));
  const ids=[...partial.matchAll(/<template id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,new Set(ids).size);
  assert.match(partial,/data-organizer-focus="draft"/);
  assert.match(partial,/type="date" required aria-label="From"/);
  assert.match(partial,/type="date" required aria-label="To"/);
  assert.match(partial,/data-sort="name"[\s\S]*data-sort="date"[\s\S]*data-sort="status"/);
  for(const file of ['web/class-organizer-ui.js','web/class-browser.js']){
    const js=await read(file);
    for(const m of js.matchAll(/cloneHtmlTemplate\('(organizer-[a-z-]+)'\)/g))assert.ok(ids.includes(m[1]),m[1]);
  }
  const js=await read('web/class-organizer-ui.js');
  assert.doesNotMatch(js,/document\.createElement\('(div|form|input|button)'\)/);
  assert.match(js,/onJump\(year\)/);
  assert.match(js,/operations\.saveSelection\(snapshot\)/);
});
