import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTeachingDescription} from '../web/teaching-description.js';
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
  assert.match(html,/<section id="teaching-library-page"[^>]+hidden>/);
  assert.doesNotMatch(html,/id="teaching-library-dialog"/);
  assert.match(html,/id="teaching-library-close"[^>]*>Back to Classes<\/button>/);
  assert.match(portal,/history\.pushState\(/);
  assert.match(portal,/addEventListener\('popstate',syncTeachingLibraryRoute\)/);
  assert.match(portal,/skipNextEditorClose/);
  assert.match(library,/page\.hidden = false/);
  assert.match(library,/onClose\?\.\(\{navigate\}\)/);
  assert.doesNotMatch(library,/showModal\(\)/);
});
