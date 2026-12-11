import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCommentRichText,commentPlainText,commentPreview,commentAttachments,publishedCommentAttachmentIds,attachmentMime} from '../shared/classes-data/comment-rich-text.js';

const pdf={type:'attachment',id:'attachment:00000000-0000-4000-8000-000000000001',name:'Practice.pdf',size:200,created_at:1};
const image={...pdf,id:'attachment:00000000-0000-4000-8000-000000000002',name:'Reference.png'};
const doc=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Study this'}]}]},pdf,image];

test('rich text uses structured formatting and attachment references, with a compact legacy-compatible preview',()=>{
  assert.deepEqual(normalizeCommentRichText(doc),doc);
  assert.equal(commentPreview({rich_text:doc}),'Study this');
  assert.equal(commentPreview({body:'x'.repeat(200)}).length,180);
  assert.deepEqual(commentAttachments(doc),[pdf,image]);
  assert.equal(commentPlainText([pdf]).trim(),'[Practice.pdf]');
});
test('file allowlist excludes video and active document types; unsafe links and nodes fail validation',()=>{
  for(const name of ['movie.mp4','page.html','script.svg','x.constructor']){
    assert.equal(attachmentMime(name),null);
    assert.throws(()=>normalizeCommentRichText([{...pdf,name}]));
  }
  assert.throws(()=>normalizeCommentRichText([{type:'a',href:'javascript:alert(1)',children:[]}]));
  assert.throws(()=>normalizeCommentRichText([{type:'iframe'}]));
  assert.throws(()=>normalizeCommentRichText([{...image,size:11*1024*1024}]));
});
test('the attachment access projection excludes drafts and deduplicates published references',()=>{
  assert.deepEqual(publishedCommentAttachmentIds([{status:'draft',rich_text:doc}]),[]);
  assert.deepEqual(publishedCommentAttachmentIds([{status:'published',rich_text:doc},{rich_text:doc}]),[pdf.id,image.id]);
  assert.deepEqual(publishedCommentAttachmentIds([{body:'legacy text'}]),[]);
});
