import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTeachingDescription,bindRichTextToolbar} from '../web/teaching-description.js';
import {readFileSync} from 'node:fs';
import {hasStudioText,renderCommentRichText} from '../web/studio-comment-rich-text.js';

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
  const html=readFileSync(new URL('../web/library.html',import.meta.url),'utf8');
  const library=readFileSync(new URL('../web/teaching-library.js',import.meta.url),'utf8');
  const markup=readFileSync(new URL('../web/templates/teaching-library.html',import.meta.url),'utf8');
  assert.match(library,/mountTeachingLibrary/);
  assert.match(markup,/teaching-library-page/);
  assert.doesNotMatch(html,/id="teaching-library-dialog"/);
  assert.match(markup,/teaching-library-close[\s\S]*Back to Classes/);
  assert.match(library,/page\.hidden\s*=\s*false/);
  assert.match(library,/onClose\?\.\(\{navigate,selectingEntry\}\)/);
  assert.doesNotMatch(library,/page\.showModal\(\)/);
  assert.match(library,/choiceDialog\.showModal\(\)/);
});

test('lesson editing requires explicit Save or Copy and offers duplicate-title recovery',()=>{
  const markup=readFileSync(new URL('../web/templates/teaching-library.html',import.meta.url),'utf8');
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
  assert.match(editor,/if\(!studioAuthored\(\)&&!mediaExists\(editor\)&&!hasTeachingDescription\(editor\.description\)\)/);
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
  for(const file of ['lesson-content-editor.js','teaching-library.js']){
    const source=readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
    assert.match(source,/createTeachingDescriptionEditor\(/);
    assert.match(source,/toolbar:\s*\{/);
    assert.doesNotMatch(source,/document\.execCommand\(/);
  }
});

test('Studio opening descriptions and comments use the same safe text renderer',()=>{
  const element=tag=>({tag,children:[],dataset:{},replaceChildren(){this.children=[];this.textContent='';},append(...nodes){this.children.push(...nodes);}});
  const original=globalThis.document;
  globalThis.document={createElement:element,createTextNode:text=>({text})};
  try{
    const formatted=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Read this'}]}]}];
    const prompt=element('div'),comment=element('div');
    renderCommentRichText(prompt,{is_prompt:true,description:formatted});
    renderCommentRichText(comment,{rich_text:formatted,body:'Read this'});
    // Compare rendered content, not separately allocated mock DOM methods.
    assert.deepEqual(JSON.parse(JSON.stringify(prompt.children)),JSON.parse(JSON.stringify(comment.children)));
    const image={type:'img',src:'data:image/jpeg;base64,AA=='};
    renderCommentRichText(prompt,{is_prompt:true,description:[
      image,{type:'img',src:'javascript:alert(1)'},{type:'script',children:[{type:'text',text:'unsafe'}]}
    ]});
    assert.equal(prompt.children.length,1);
    assert.equal(prompt.children[0].src,image.src);
    renderCommentRichText(prompt,{is_prompt:true,description:'Full legacy text'});
    assert.equal(prompt.textContent,'Full legacy text');
    renderCommentRichText(comment,{body:'Plain comment'});
    assert.equal(comment.textContent,'Plain comment');
    assert.equal(hasStudioText({is_prompt:true,description:[image]}),true);
    assert.equal(hasStudioText({is_prompt:true,asset_id:'video',description:[]}),false);
    assert.equal(hasStudioText({asset_id:'video',body:'Video comment'}),false);
    assert.equal(hasStudioText({asset_id:'video',body:'A caption'}),false);
    assert.equal(hasStudioText(null),false);
  }finally{if(original===undefined)delete globalThis.document;else globalThis.document=original;}
});

test('Studio has a single mounted text panel for opening prompts and selected comments',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const studio=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.equal((html.match(/data-focused-text hidden/g)||[]).length,1);
  assert.doesNotMatch(html,/data-description-body/);
  assert.doesNotMatch(studio,/renderVideoTextContent|data-description-body/);
  assert.ok(studio.includes('renderStageText(focusedComment||buildPromptComment(selected,blobState))'));
  assert.ok(studio.includes('renderStageText(buildPromptComment(next,null))'));
  assert.ok(studio.includes('renderCommentRichText(container,projected'));
});
