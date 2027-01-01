import test from 'node:test';
import assert from 'node:assert/strict';
import {validAttachmentNode,collectAttachmentNodes,ATTACHMENT_MAX_BYTES} from '../web/rich-text-attachment.js';
import {hasTeachingDescription} from '../web/teaching-description.js';
import {validateLibraryDescription} from '../cloudflare/library-description.js';
import {collectStudentPrefetchAssets} from '../web/student-media-prefetch.js';
import {hasAssignmentLessonContent} from '../web/assignment-lesson.js';

const node={type:'attachment',id:'attachment:00000000-0000-4000-8000-000000000001',name:'Backup.mp4',size:100,created_at:1};
test('attachment-only content is valid across existing rich-text surfaces',()=>{
  assert.ok(validAttachmentNode(node));
  assert.ok(hasTeachingDescription([node]));
  assert.ok(hasAssignmentLessonContent({descriptionNodes:[node]}));
  assert.ok(validateLibraryDescription([node],m=>new Error(m)).hasContent);
  assert.throws(()=>validateLibraryDescription([{...node,id:'https://example.org/file'}],m=>new Error(m)));
  assert.throws(()=>validateLibraryDescription([{...node,size:ATTACHMENT_MAX_BYTES+1}],m=>new Error(m)));
});
test('student prefetch discovers nested downloadable image attachments including text-only lessons',()=>{
  const imageNode={...node,id:'attachment:00000000-0000-4000-8000-000000000002',name:'Diagram.png'};
  assert.deepEqual(collectAttachmentNodes([{type:'p',children:[node,node]}]),[node]);
  const registered=[];
  assert.deepEqual(collectStudentPrefetchAssets({
    unitVideos:[{id:'lesson',comments:[{id:'inst',status:'published',content:{richText:[{type:'p',children:[imageNode]}],videos:[]}}]}],
    registerAttachment:item=>registered.push(item)
  }),[imageNode.id]);
  assert.deepEqual(registered,[imageNode]);
});
