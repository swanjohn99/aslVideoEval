import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTeachingDescription,bindRichTextToolbar} from '../web/teaching-description.js';
import {readFileSync} from 'node:fs';

test('empty formatted document does not qualify as a Library description',()=>{
  assert.equal(hasTeachingDescription([]),false);
  assert.equal(hasTeachingDescription([{type:'p',children:[{type:'br'}]}]),false);
  assert.equal(hasTeachingDescription([{type:'p',children:[{type:'text',text:'   '}]}]),false);
});

test('formatted text qualifies without a video',()=>{
  assert.equal(hasTeachingDescription([{type:'p',children:[
    {type:'strong',children:[{type:'text',text:'ASL numbers'}]}
  ]}]),true);
});

test('an inline image qualifies without a video or text',()=>{
  assert.equal(hasTeachingDescription([{type:'p',children:[
    {type:'img',src:'data:image/jpeg;base64,AA=='}
  ]}]),true);
});

test('malformed nodes do not falsely count as description content',()=>{
  assert.equal(hasTeachingDescription([{type:'p',children:[]}]),false);
  assert.equal(hasTeachingDescription([{type:'unsupported',children:[{type:'text',text:''}]}]),false);
});

test('teaching Libraries use a navigable full page instead of a modal',()=>{
  const html=readFileSync(new URL('../web/cloud-portal.html',import.meta.url),'utf8');
  const portal=readFileSync(new URL('../web/cloud-portal.js',import.meta.url),'utf8');
  const library=readFileSync(new URL('../web/teaching-library.js',import.meta.url),'utf8');
  const markup=readFileSync(new URL('../web/teaching-library-markup.js',import.meta.url),'utf8');
  assert.match(library,/mountTeachingLibrary/);
  assert.match(markup,/teaching-library-page/);
  assert.doesNotMatch(html,/id="teaching-library-dialog"/);
  assert.match(markup,/teaching-library-close[\s\S]*Back to Classes/);
  assert.match(portal,/history\.pushState\(/);
  assert.match(portal,/addEventListener\('popstate',syncTeachingLibraryRoute\)/);
  assert.match(portal,/skipNextEditorClose/);
  assert.match(library,/page\.hidden\s*=\s*false/);
  assert.match(library,/onClose\?\.\(\{navigate,selectingEntry\}\)/);
  assert.doesNotMatch(library,/page\.showModal\(\)/);
  assert.match(library,/choiceDialog\.showModal\(\)/);
});

test('lesson editing requires explicit Save or Copy and offers duplicate-title recovery',()=>{
  const markup=readFileSync(new URL('../web/teaching-library-markup.js',import.meta.url),'utf8');
  const editor=readFileSync(new URL('../web/teaching-library.js',import.meta.url),'utf8');
  for(const id of ['teaching-library-save','teaching-library-duplicate',
    'teaching-library-clear','teaching-library-open-existing','teaching-library-title-help'])
    assert.ok(markup.includes(id),`library markup contains ${id}`);
  assert.match(markup,/teaching-library-new-entry/);
  assert.match(markup,/Extra Options/);
  assert.doesNotMatch(markup,/teaching-library-grid-view/);
  assert.doesNotMatch(markup,/teaching-library-add-to-library/);
  assert.match(editor,/const dirty = \(\) => snapshot\(editor\)!==baseline/);
  assert.match(editor,/function clearEditor\(/);
  assert.match(editor,/function openExisting\(/);
  assert.match(editor,/const conflict=duplicate\(editor\.title,editor\.id\)/);
  assert.match(editor,/if\(!mediaExists\(editor\)&&!hasTeachingDescription\(editor\.description\)\)/);
  assert.doesNotMatch(editor,/function newEntry\(/);
  assert.doesNotMatch(editor,/function saveMetadata\(/);
  assert.doesNotMatch(editor,/function addToLibrary\(/);
});

test('shared rich-text controls preserve focus, dispatch changes and respect locks',()=>{
  const control=()=>({disabled:false,handlers:{},dataset:{},
    addEventListener(name,fn){this.handlers[name]=fn;}});
  const button=control(), imageButton=control(), imageInput=control();
  button.dataset.richTextFormat='bold';
  let focus=0,inputs=0,picks=0,prevented=0,allowed=true;
  const calls=[];
  const editor={contentEditable:'true',focus(){focus++;},dispatchEvent(event){
    assert.equal(event.type,'input');assert.equal(event.bubbles,true);inputs++;
  }};
  imageInput.click=()=>picks++;
  const original=globalThis.document;
  globalThis.document={execCommand(...args){calls.push(args);}};
  try{
    bindRichTextToolbar({editor,imageInput,formatButtons:[button],imageButton,canEdit:()=>allowed});
    button.handlers.mousedown({preventDefault(){prevented++;}});
    button.handlers.click();imageButton.handlers.click();
    assert.deepEqual(calls,[['bold',false,null]]);
    assert.deepEqual([focus,inputs,picks,prevented],[1,1,1,1]);
    editor.contentEditable='false';
    button.handlers.click();imageButton.handlers.click();
    editor.contentEditable='true';allowed=false;
    button.handlers.click();imageButton.handlers.click();
    allowed=true;button.disabled=true;imageInput.disabled=true;
    button.handlers.click();imageButton.handlers.click();
    button.disabled=false;button.dataset.richTextFormat='insertHTML';
    button.handlers.click();
    assert.deepEqual([focus,inputs,picks],[1,1,1]);
  }finally{if(original===undefined)delete globalThis.document;else globalThis.document=original;}
});

test('all teaching rich-text editors delegate toolbar commands to the common editor',()=>{
  for(const file of ['lesson-content-editor.js','unit-lesson-editor.js','teaching-library.js']){
    const source=readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
    assert.match(source,/createTeachingDescriptionEditor\(/);
    assert.match(source,/toolbar:\s*\{/);
    assert.doesNotMatch(source,/document\.execCommand\(/);
  }
});
