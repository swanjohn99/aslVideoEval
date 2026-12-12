import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {IMAGE_MAX_BYTES,ATTACHMENT_MAX_BYTES,attachmentUploadMaxBytes} from '../shared/classes-data/rich-text-attachment.js';
import {uploadRichTextAttachment} from '../cloudflare/rich-text-attachments.js';

test('new image upload limit is enforced before reading or storing bytes',async()=>{
  assert.equal(attachmentUploadMaxBytes('PHOTO.JPG'),IMAGE_MAX_BYTES);
  assert.equal(attachmentUploadMaxBytes('notes.pdf'),ATTACHMENT_MAX_BYTES);
  const req=new Request('https://test/attachment',{method:'PUT',headers:{
    'X-Attachment-Owner':'a','X-Attachment-Name':'photo.jpg','X-Attachment-Size':String(IMAGE_MAX_BYTES+1)
  }});
  const response=await uploadRichTextAttachment(req,{VIDEOS:{}},{id:'a'},'attachment:00000000-0000-4000-8000-000000000001');
  assert.equal(response.status,413);
});

test('browser image optimization caps dimensions and bytes and preserves PNG alpha',async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();
  const shared=await readFile(new URL('../shared/classes-data/rich-text-attachment.js',import.meta.url),'utf8');
  const optimizer=await readFile(new URL('../web/image-optimization.js',import.meta.url),'utf8');
  await page.route('http://localhost/**',route=>{
    const path=new URL(route.request().url()).pathname;
    const body=path==='/image-optimization.js'?optimizer:path==='/rich-text-attachment.js'?shared:'<!doctype html><title>Image optimization</title>';
    return route.fulfill({contentType:path.endsWith('.js')?'text/javascript':'text/html',body});
  });
  await page.goto('http://localhost/');
  const results=await page.evaluate(async()=>{
    const {optimizeAttachmentImage}=await import('/image-optimization.js');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const file=async(name,type)=>new File([await new Promise(r=>canvas.toBlob(r,type))],name,{type});
    const inspect=async output=>{
      const bitmap=await createImageBitmap(output);
      const info={name:output.name,type:output.type,size:output.size,width:bitmap.width,height:bitmap.height};
      const pixel=document.createElement('canvas');pixel.width=pixel.height=1;
      const p=pixel.getContext('2d');p.drawImage(bitmap,0,0);info.alpha=p.getImageData(0,0,1,1).data[3];bitmap.close();return info;
    };
    canvas.width=4000;canvas.height=2000;ctx.fillStyle='red';ctx.fillRect(0,0,4000,2000);
    const jpg=await inspect(await optimizeAttachmentImage(await file('wide.jpeg','image/jpeg')));
    canvas.width=12;canvas.height=8;
    const png=await inspect(await optimizeAttachmentImage(await file('transparent.png','image/png')));
    // A large incompressible, alpha-bearing PNG must shrink further to fit.
    canvas.width=2560;canvas.height=2560;
    const pixels=ctx.createImageData(2560,2560);
    for(let offset=0;offset<pixels.data.length;offset+=65536)
      crypto.getRandomValues(pixels.data.subarray(offset,offset+65536));
    ctx.putImageData(pixels,0,0);
    const huge=await file('noise.png','image/png');
    const reduced=await inspect(await optimizeAttachmentImage(huge));
    const doc=new File(['document'],'notes.pdf',{type:'application/pdf'});
    const untouched=await optimizeAttachmentImage(doc)===doc;
    let rejected=false;try{await optimizeAttachmentImage(new File(['invalid'],'bad.jpg',{type:'image/jpeg'}));}catch{rejected=true;}
    return {jpg,png,originalBytes:huge.size,reduced,untouched,rejected};
  });
  assert.equal(results.jpg.width,2560);assert.equal(results.jpg.height,1280);
  assert.equal(results.jpg.name,'wide.jpg');assert.equal(results.jpg.type,'image/jpeg');
  assert.ok(results.jpg.size<=IMAGE_MAX_BYTES);
  assert.equal(results.png.width,12);assert.equal(results.png.height,8);assert.equal(results.png.alpha,0);
  assert.ok(results.originalBytes>IMAGE_MAX_BYTES);assert.ok(results.reduced.size<=IMAGE_MAX_BYTES);
  assert.ok(results.reduced.width<2560);assert.equal(results.reduced.type,'image/png');
  assert.ok(results.untouched);assert.ok(results.rejected);
});
