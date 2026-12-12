import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createAttachmentUploadAdapter} from '../web/attachment-upload-adapter.js';

function fixture(prepareImage){
  const staged=[],registered=[];
  const store={listMedia:async()=>[],saveLocal:async record=>{staged.push(record);}};
  const session={ready:Promise.resolve(),store};
  const storage={user:{id:'account'},mediaSession:session,registerAttachment:node=>registered.push(node)};
  const adapter=createAttachmentUploadAdapter(storage,{prepareImage});
  adapter.start(session,'account');
  return {adapter,storage,staged,registered};
}
test('shared adapter stages only prepared bytes under a new immutable ID',async t=>{
  const original=new File(['original bytes'],'photo.png',{type:'image/png'});
  const optimized=new File(['out'],'photo.jpg',{type:'image/jpeg'});
  const notices=[];
  const f=fixture(async(input,{signal})=>{
    assert.equal(input,original);assert.equal(signal.aborted,false);
    assert.equal(f.staged.length,0);
    return {file:optimized,notices:['prepared']};
  });
  t.after(()=>f.adapter.stop());
  const node=await f.adapter.save(original,{onImageNotice:notice=>notices.push(notice)});
  assert.equal(node.name,'photo.jpg');assert.equal(node.size,optimized.size);
  assert.match(node.id,/^attachment:/);
  assert.equal(f.staged.length,1);
  assert.equal(f.staged[0].blob,optimized);
  assert.equal(f.staged[0].owner,'account');
  assert.equal(f.staged[0].kind,'attachment-upload');
  assert.deepEqual(f.staged[0].metadata.attachment,node);
  assert.deepEqual(f.registered,[node]);assert.deepEqual(notices,['prepared']);
  const pdf=new File(['PDF bytes'],'note.pdf',{type:'application/pdf'});
  await f.adapter.save(pdf);
  assert.equal(f.staged[1].blob,pdf);
});
test('failed preparation and cancelled editor/account never stage output',async t=>{
  const input=new File(['input'],'photo.jpg',{type:'image/jpeg'});
  let resolve;
  const f=fixture(()=>new Promise(r=>{resolve=r;}));
  t.after(()=>f.adapter.stop());
  const c=new AbortController(),pending=f.adapter.save(input,{signal:c.signal});
  c.abort();resolve({file:input,notices:[]});
  await assert.rejects(pending,{code:'IMAGE_CANCELLED'});
  assert.equal(f.staged.length,0);
  const second=f.adapter.save(input);
  f.adapter.stop();resolve({file:input,notices:[]});
  await assert.rejects(second,/Account changed/);
  assert.equal(f.staged.length,0);
  const bad=fixture(async()=>{throw Object.assign(Error('invalid picture'),{code:'IMAGE_INVALID'});});
  t.after(()=>bad.adapter.stop());
  await assert.rejects(bad.adapter.save(input),{code:'IMAGE_INVALID'});
  assert.equal(bad.staged.length,0);
});
test('editor entry points share saveAttachment instead of decoding or encoding pictures',async()=>{
  for(const path of ['teaching-description.js','studio-comment-rich-text.js']){
    const source=await readFile(new URL('../web/'+path,import.meta.url),'utf8');
    assert.match(source,/storage\.saveAttachment\(file,\{signal,onImageNotice/);
    assert.doesNotMatch(source,/createImageBitmap|toDataURL|convertToBlob|\.toBlob\(/);
    assert.match(source,/appendRichTextPicture\(/);
  }
});
