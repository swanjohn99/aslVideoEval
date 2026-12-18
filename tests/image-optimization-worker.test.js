import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {fitImageDimensions,encodePictureWithinLimit} from '../web/image-optimization.js';
import {prepareAttachmentImage} from '../web/image-optimization-client.js';
import {IMAGE_MAX_BYTES} from '../shared/classes-data/rich-text-attachment.js';

test('fit dimensions without stretching or upscaling',()=>{
  assert.deepEqual(fitImageDimensions(5000,2500),{width:2560,height:1280});
  assert.deepEqual(fitImageDimensions(1,5000),{width:1,height:2560});
  assert.deepEqual(fitImageDimensions(100,200),{width:100,height:200});
  assert.throws(()=>fitImageDimensions(0,5),{code:'IMAGE_INVALID'});
});
test('one default encoding and at most one stronger encoding, exact byte limit',async()=>{
  for(const lossless of [false,true]){
    const calls=[];
    const result=await encodePictureWithinLimit(async spec=>{
      calls.push(spec);return {size:calls.length===1?IMAGE_MAX_BYTES+1:IMAGE_MAX_BYTES};
    },{width:2560,height:1280,lossless});
    assert.equal(result.size,IMAGE_MAX_BYTES);
    assert.deepEqual(calls,[
      {width:2560,height:1280,quality:lossless?undefined:0.85},
      {width:lossless?1280:2560,height:lossless?640:1280,quality:lossless?undefined:0.425}
    ]);
  }
  let calls=0;
  await encodePictureWithinLimit(async()=>{calls++;return {size:IMAGE_MAX_BYTES};},{width:1,height:1,lossless:false});
  assert.equal(calls,1);
  calls=0;
  await assert.rejects(encodePictureWithinLimit(async()=>{calls++;return {size:IMAGE_MAX_BYTES+1};},{width:1,height:1,lossless:false}),{code:'IMAGE_TOO_LARGE'});
  assert.equal(calls,2);
  calls=0;
  await assert.rejects(encodePictureWithinLimit(async()=>{calls++;throw Error('encoder stopped');},{width:1,height:1,lossless:false}),/encoder stopped/);
  assert.equal(calls,1);
});
test('client bypasses non-images, terminates on cancel and rejects unavailable workers',async()=>{
  const pdf=new File(['pdf'],'a.pdf',{type:'application/pdf'});
  assert.equal((await prepareAttachmentImage(pdf,{WorkerClass:null})).file,pdf);
  const file=new File(['image'],'a.jpg',{type:'image/jpeg'});
  await assert.rejects(prepareAttachmentImage(file,{WorkerClass:null}),{code:'IMAGE_WORKER_UNAVAILABLE'});
  let terminated=0;
  class PendingWorker{postMessage(){} terminate(){terminated++;}}
  const controller=new AbortController();
  const pending=prepareAttachmentImage(file,{signal:controller.signal,WorkerClass:PendingWorker});
  controller.abort();
  await assert.rejects(pending,{code:'IMAGE_CANCELLED'});
  assert.equal(terminated,1);
  await assert.rejects(prepareAttachmentImage(file,{signal:controller.signal,WorkerClass:PendingWorker}),{code:'IMAGE_CANCELLED'});
  assert.equal(terminated,1);
  class BrokenWorker{postMessage(){this.onerror();}terminate(){terminated++;}}
  await assert.rejects(prepareAttachmentImage(file,{WorkerClass:BrokenWorker}),{code:'IMAGE_WORKER_FAILED'});
  assert.equal(terminated,2);
});
test('Chromium module worker prepares real images and rejects invalid inputs',async t=>{
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const page=await browser.newPage();
  const paths=['web/image-optimization.js','web/image-optimization-worker.js','web/image-optimization-client.js','web/rich-text-attachment.js','shared/classes-data/rich-text-attachment.js'];
  const sources=new Map(await Promise.all(paths.map(async path=>['/'+path,await readFile(new URL('../'+path,import.meta.url),'utf8')])));
  await page.route('http://localhost/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(sources.has(path))return route.fulfill({contentType:'text/javascript',body:sources.get(path)});
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Image worker test</title>'});
    return route.fulfill({status:404,body:'not found'});
  });
  await page.goto('http://localhost/');
  const results=await page.evaluate(async()=>{
    const {prepareAttachmentImage:prepare}=await import('/web/image-optimization-client.js');
    const make=async(w,h,type,name,paint)=>{
      const canvas=new OffscreenCanvas(w,h);paint(canvas.getContext('2d'));
      return new File([await canvas.convertToBlob({type})],name,{type,lastModified:123});
    };
    const info=async file=>{
      const b=await createImageBitmap(file);
      const canvas=new OffscreenCanvas(1,1),ctx=canvas.getContext('2d');
      ctx.drawImage(b,0,0);
      const result={width:b.width,height:b.height,name:file.name,type:file.type,size:file.size,alpha:ctx.getImageData(0,0,1,1).data[3],lastModified:file.lastModified};
      b.close();return result;
    };
    const jpg=await make(4000,2000,'image/jpeg','large.jpg',ctx=>{ctx.fillStyle='#224477';ctx.fillRect(0,0,4000,2000);});
    const png=await make(40,30,'image/png','alpha.png',ctx=>{ctx.fillStyle='#f00';ctx.fillRect(10,10,10,10);});
    const gif=new File([Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),c=>c.charCodeAt(0))],'small.gif',{type:'image/gif'});
    const renamedGif=new File([gif],'renamed.png',{type:'image/png'});
    const disguisedGif=new File([gif],'renamed.pdf',{type:'application/pdf'});
    const namedGif=new File(['invalid'],'named.gif',{type:'application/octet-stream'});
    const typedGif=new File(['invalid'],'typed.bin',{type:'image/gif'});
    // Genuine two-frame APNG (2x2, red then blue).
    const apng=new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAAEACgAA6FTcAAAAABRJREFUeJxj/M/A8J+BgYGBiQEKAB8XAgJPlM6+AAAAGmZjVEwAAAABAAAAAgAAAAIAAAAAAAAAAAABAAoAAHMnNtQAAAAYZmRBVAAAAAJ4nGNkYPj/n4GBgYGJAQoAHRkCAunm7jEAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'animated.png',{type:'image/png'});
    const disguisedApng=new File([apng],'renamed.pdf',{type:'application/pdf'});
    const namedApng=new File(['invalid'],'named.apng',{type:'application/octet-stream'});
    const typedApng=new File(['invalid'],'typed.bin',{type:'image/apng'});
    const webp=await make(40,30,'image/webp','alpha.webp',ctx=>{ctx.fillStyle='#f00';ctx.fillRect(10,10,10,10);});
    const webpResult=await prepare(webp);
    const errors=[];
    for(const file of [new File(['broken'],'bad.png',{type:'image/png'}),new File(['<svg/>'],'bad.svg',{type:'image/svg+xml'}),gif,renamedGif,disguisedGif,namedGif,typedGif,apng,disguisedApng,namedApng,typedApng]){
      try{await prepare(file);errors.push('unexpected success');}catch(e){errors.push(e.code);}
    }
    return {jpg:await info((await prepare(jpg)).file),png:await info((await prepare(png)).file),
      webp:await info(webpResult.file),webpNotices:webpResult.notices,errors};
  });
  assert.deepEqual([results.jpg.width,results.jpg.height,results.jpg.type,results.jpg.name,results.jpg.lastModified],[2560,1280,'image/jpeg','large.jpg',123]);
  assert.ok(results.jpg.size<=IMAGE_MAX_BYTES);
  assert.deepEqual([results.png.width,results.png.height,results.png.alpha,results.png.type],[40,30,0,'image/png']);
  assert.equal(results.webp.alpha,0);
  assert.equal(results.webp.name,'alpha.png');
  assert.equal(results.webpNotices.length,1);
  assert.deepEqual(results.errors,['IMAGE_INVALID',...Array(10).fill('IMAGE_UNSUPPORTED')]);
});
