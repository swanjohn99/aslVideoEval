import test from 'node:test';
import assert from 'node:assert/strict';
import {attachmentBytesFailure,attachmentNameFailure,blobPictureReader,IMAGE_MAX_BYTES} from '../shared/classes-data/rich-text-attachment.js';
import {attachmentFailureKind,createAttachmentUploadAdapter} from '../web/attachment-upload-adapter.js';
import {uploadRichTextAttachment,canonicalAttachmentFailure} from '../cloudflare/rich-text-attachments.js';

const gif=new Blob(['GIF89a','data']);
const png=(animated=false)=>{
  const chunk=(type)=>[0,0,0,0,...Array.from(type,c=>c.charCodeAt(0)),0,0,0,0];
  return new Blob([Uint8Array.from([137,80,78,71,13,10,26,10,...chunk('IHDR'),...(animated?chunk('acTL'):[]),...chunk('IDAT')])]);
};
test('name and recognized bytes enforce policy independent of extension',async()=>{
  assert.equal(attachmentNameFailure('picture.JPG',IMAGE_MAX_BYTES+1).code,'IMAGE_TOO_LARGE');
  assert.equal(attachmentNameFailure('animation.apng',1).code,'IMAGE_UNSUPPORTED');
  assert.equal(attachmentNameFailure('paper.pdf',IMAGE_MAX_BYTES+1),null);
  for(const blob of [gif,png(true)])
    assert.equal((await attachmentBytesFailure('renamed.pdf',blob.size,blobPictureReader(blob))).code,'IMAGE_UNSUPPORTED');
  const staticPng=png();
  assert.equal(await attachmentBytesFailure('still.png',staticPng.size,blobPictureReader(staticPng)),null);
  const oversized=new Blob([Uint8Array.from([255,216,255]),new Uint8Array(IMAGE_MAX_BYTES)]);
  assert.equal((await attachmentBytesFailure('renamed.bin',oversized.size,blobPictureReader(oversized))).code,'IMAGE_TOO_LARGE');
});
test('direct PUT and canonical candidate both reject forbidden bytes before persistence',async()=>{
  const id='attachment:'+crypto.randomUUID();
  const req=new Request('https://example.com/api/attachments/upload/'+id,{method:'PUT',headers:{
    'X-Attachment-Owner':'a','X-Attachment-Name':'renamed.bin','X-Attachment-Size':String(gif.size)},body:gif});
  const env={VIDEOS:{get:async()=>({body:gif.stream(),size:gif.size})},DB:{prepare(){throw Error('Must not persist rejected bytes');}}};
  const response=await uploadRichTextAttachment(req,env,{id:'a'},id);
  assert.equal(response.status,415);
  assert.equal((await canonicalAttachmentFailure(env,{filename:'renamed.bin',size:gif.size},'objects/test')).code,'IMAGE_UNSUPPORTED');
});
test('classifies terminal, authentication, transient and cancellation separately',()=>{
  for(const status of [400,403,404,409,413,415,422])assert.equal(attachmentFailureKind({status}),'terminal');
  for(const status of [0,408,425,429,500,503])assert.equal(attachmentFailureKind({status}),'retry');
  assert.equal(attachmentFailureKind({status:401}),'authentication');
  assert.equal(attachmentFailureKind({code:'IMAGE_INVALID'}),'terminal');
  assert.equal(attachmentFailureKind({code:'IMAGE_CANCELLED'}),'cancelled');
});
test('terminal preflight persists and survives adapter restart without deleting bytes',async t=>{
  const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),name:'test.jpg',size:4,created_at:1};
  const blob=new Blob(['data']);
  const record={id:node.id,kind:'attachment-upload',status:'local',metadata:{attachment:node}};
  const calls=[],events=[];
  const store={listMedia:async()=>[record],readBlob:async()=>blob,
    fingerprintMedia:async()=>({digestAlg:'sha256-chunks-10m-v1',digest:'0'.repeat(64),size:4}),
    markAttachmentFailed:async(id,owner,failure)=>{assert.equal(id,node.id);assert.equal(owner,'a');record.metadata.attachmentFailure=failure;return record;}};
  const session={ready:Promise.resolve(),store};
  const storage={user:{id:'a'},mediaSession:session};
  const adapter=createAttachmentUploadAdapter(storage,{report:async(o,event)=>events.push({o,...event}),createTransport:()=>({
    preflightMedia:async()=>{calls.push(1);return {results:[{status:'error',httpStatus:413,code:'IMAGE_TOO_LARGE',message:'Too large.'}]};}
  })});
  t.after(()=>adapter.stop());
  adapter.start(session,'a');
  for(let i=0;i<100&&!events.some(e=>e.status==='error');i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(record.metadata.attachmentFailure?.code,'IMAGE_TOO_LARGE');
  assert.equal(events.find(e=>e.status==='error')?.o,'a');
  adapter.stop();adapter.start(session,'a');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(calls.length,1);
  assert.equal(await store.readBlob(),blob);
});
