import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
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

test('real editor hosts block save while preparing and cancel stale work',async t=>{
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route('http://localhost/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="teaching"></div><div><input id="images" type="file"></div>'});
    if(!/^\/(web|shared)\/[a-zA-Z0-9_/-]+\.js$/.test(path))return route.fulfill({status:404});
    try{return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..'+path,import.meta.url),'utf8')});}
    catch{return route.fulfill({status:404});}
  });
  const page=await context.newPage();await page.goto('http://localhost/');
  const result=await page.evaluate(async()=>{
    const {createCommentEditor}=await import('/web/studio-comment-rich-text.js');
    const {createTeachingDescriptionEditor}=await import('/web/teaching-description.js');
    const {prepareAttachmentImage}=await import('/web/image-optimization-client.js');
    const image=new OffscreenCanvas(40,20);
    image.getContext('2d').fillRect(0,0,40,20);
    const file=new File([await image.convertToBlob({type:'image/png'})],'picture.png',{type:'image/png'});
    const errors=[],stored=new Map();
    let unblock;
    const storage={user:{id:'a'},registerAttachment(){},
      attachmentBlob:async node=>stored.get(node.id),
      async saveAttachment(file,{signal}){
        await new Promise(resolve=>{unblock=resolve;});
        const result=await prepareAttachmentImage(file,{signal});
        const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),name:result.file.name,size:result.file.size,created_at:Date.now()};
        stored.set(node.id,result.file);return node;
      }};
    const drop=editor=>{
      const transfer=new DataTransfer();transfer.items.add(file);
      editor.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));
    };
    const wait=async predicate=>{
      for(let i=0;i<100&&!predicate();i++)await new Promise(r=>setTimeout(r,20));
      if(!predicate())throw Error('Editor did not settle');
    };
    const comment=createCommentEditor({storage,onError:message=>errors.push(message)});
    document.body.append(comment.element);
    drop(comment.editor);
    const commentBlocked=!comment.isValid()&&comment.hasPending();
    unblock();await wait(()=>!comment.hasPending());
    const commentSaved=comment.read().rich_text[0].type==='attachment';
    drop(comment.editor);
    comment.set({body:'replacement'});
    unblock();await new Promise(r=>setTimeout(r,100));
    const commentUnchanged=comment.read().body==='replacement'&&!comment.hasPending();
    const teaching=document.querySelector('#teaching');
    const description=createTeachingDescriptionEditor({editor:teaching,imageInput:document.querySelector('#images'),storage,
      notify:message=>errors.push(message),onChange(){}});
    description.select('a',[]);
    const preparing=description.insertImages([file]);
    let teachingBlocked=false;
    try{description.get();}catch{teachingBlocked=true;}
    unblock();await preparing;
    const teachingSaved=description.get()[0].type==='attachment';
    const cancelled=description.insertImages([file]);
    description.select('b',[]);unblock();await cancelled;
    return {commentBlocked,commentSaved,commentUnchanged,teachingBlocked,teachingSaved,teachingUnchanged:description.get().length===0,errors};
  });
  assert.deepEqual(result,{commentBlocked:true,commentSaved:true,commentUnchanged:true,teachingBlocked:true,teachingSaved:true,teachingUnchanged:true,errors:[]});
});
