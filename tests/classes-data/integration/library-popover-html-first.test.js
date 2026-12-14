import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../../../'+path,import.meta.url),'utf8');

test('tag picker template is shared by Classes, Studio and all libraries',async()=>{
  const partial=(await read('web/templates/collection-tag-picker.html')).trimEnd();
  for(const page of ['classes.html','index.html','library.html']){
    const html=await read('web/'+page);
    assert.ok(html.includes('<!-- html-partial: collection-tag-picker.html -->'+partial+'<!-- /html-partial -->'),page);
    assert.equal(html.split('id="collection-tag-picker-template"').length,2,page);
  }
  const parts=[...partial.matchAll(/data-tag-part="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(parts,['tag-popover','tag-count','existing-tags','new-tag-input','add-tag','tag-note','cancel-tags','save-tags']);
  for(const path of ['web/collection-tags.js','web/class-organizer-ui.js','web/teaching-library.js']){
    const js=await read(path);
    assert.doesNotMatch(js,/tagPickerMarkup/);
    assert.match(js,/createTagPicker/);
  }
});

test('Unit Library and confirmation dialogs use native templates with original action semantics',async()=>{
  const unit=await read('web/templates/unit-library.html'),dialogs=await read('web/templates/library-confirmation-dialogs.html');
  assert.match(unit,/unit-library-card-template/);
  assert.match(unit,/unit-library-child-template/);
  assert.match(unit,/data-insert>Add to class/);
  assert.match(dialogs,/name="reuse" value="link" checked/);
  assert.match(dialogs,/name="reuse" value="copy"/);
  assert.match(dialogs,/type="submit" value="confirm"/);
  const unitJs=await read('web/unit-library.js'),teachingJs=await read('web/teaching-library.js');
  assert.doesNotMatch(unitJs,/innerHTML|createElement\(/);
  assert.doesNotMatch(teachingJs,/(?:impactDialog|choiceDialog)\.innerHTML/);
  assert.match(teachingJs,/impactDialog\.returnValue==='confirm'/);
});
