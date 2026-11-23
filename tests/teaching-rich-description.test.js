import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTeachingDescription} from '../web/teaching-description.js';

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
