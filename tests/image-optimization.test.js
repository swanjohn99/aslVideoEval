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

test('teaching pictures notify the Library once after preparation and ignore stale selections',async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();
  const paths=['web/teaching-description.js','web/rich-text-attachment.js','shared/classes-data/rich-text-attachment.js'];
  const sources=new Map(await Promise.all(paths.map(async path=>['/'+path,
    await readFile(new URL('../'+path,import.meta.url),'utf8')])));
  await page.route('http://localhost/**',route=>{
    const path=new URL(route.request().url()).pathname;
    return route.fulfill({contentType:path.endsWith('.js')?'text/javascript':'text/html',
      body:sources.get(path)||'<!doctype html><div><input id="pictures" type="file"></div><div id="editor"></div>'});
  });
  await page.goto('http://localhost/');
  const results=await page.evaluate(async()=>{
    const {createTeachingDescriptionEditor}=await import('/web/teaching-description.js');
    const editor=document.getElementById('editor'),imageInput=document.getElementById('pictures');
    const saves=[],inputs=[],changes=[],errors=[];
    const storage={saveAttachment:file=>new Promise(resolve=>{
      const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),name:file.name,size:file.size,created_at:Date.now()};
      saves.push(()=>resolve(node));
    })};
    const controller=createTeachingDescriptionEditor({editor,imageInput,storage,
      onChange:(id,nodes)=>changes.push({id,nodes}),notify:message=>errors.push(message)});
    // The Library reads get() synchronously on input to enable Save and report errors.
    editor.addEventListener('input',()=>{
      try{inputs.push(controller.get());}catch(error){errors.push(error.message);}
    });
    const blocked=()=>{try{controller.get();return false;}catch{return true;}};
    const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
    controller.select('first',[]);
    const insertion=controller.insertImages([
      new File(['first'],'first.jpg',{type:'image/jpeg'}),
      new File(['second'],'second.png',{type:'image/png'})
    ]);
    const before={blocked:blocked(),inputs:inputs.length,changes:changes.length};
    saves[0]();await settle();
    const between={blocked:blocked(),inputs:inputs.length,changes:changes.length,pending:saves.length};
    saves[1]();await insertion;
    // A completion event must not leave a debounced duplicate save behind.
    await new Promise(resolve=>setTimeout(resolve,700));
    const completed={inputs:structuredClone(inputs),changes:structuredClone(changes),errors:[...errors],nodes:controller.get()};

    const staleInsertion=controller.insertImages([new File(['stale'],'stale.jpg',{type:'image/jpeg'})]);
    const replacement=[{type:'text',text:'The newly selected document'}];
    controller.select('second',replacement);
    inputs.length=0;changes.length=0;errors.length=0;
    const selectedImmediately=controller.get();
    const newInsertion=controller.insertImages([new File(['new'],'new.png',{type:'image/png'})]);
    saves[2]();await staleInsertion;
    const stale={blocked:blocked(),inputs:[...inputs],changes:[...changes],errors:[...errors]};
    saves[3]();await newInsertion;
    const selectedCompleted={inputs:[...inputs],changes:[...changes],errors:[...errors],nodes:controller.get()};

    const obsoleteInsertion=controller.insertImages([new File(['old'],'obsolete.jpg',{type:'image/jpeg'})]);
    const restored=[{type:'text',text:'Restored document'}];
    controller.restore('second',restored);
    inputs.length=0;changes.length=0;errors.length=0;
    const restoredImmediately=controller.get();
    const restoredInsertion=controller.insertImages([new File(['restored'],'restored.png',{type:'image/png'})]);
    saves[4]();await obsoleteInsertion;
    const obsolete={blocked:blocked(),inputs:[...inputs],changes:[...changes],errors:[...errors]};
    saves[5]();await restoredInsertion;
    const restoredCompleted={inputs:[...inputs],changes:[...changes],errors:[...errors],nodes:controller.get()};

    // Ordinary Attach file keeps its immediate change notification.
    inputs.length=0;changes.length=0;errors.length=0;
    document.querySelector('button[data-attachment-control]').click();
    const attachmentInput=document.querySelector('input[data-attachment-control]');
    const transfer=new DataTransfer();transfer.items.add(new File(['pdf'],'notes.pdf',{type:'application/pdf'}));
    attachmentInput.files=transfer.files;attachmentInput.dispatchEvent(new Event('change'));
    saves[6]();await settle();
    const ordinary={inputs:[...inputs],changes:[...changes],errors:[...errors],nodes:controller.get()};
    controller.select(null,[]);
    return {before,between,completed,stale,selectedImmediately,selectedCompleted,replacement,
      obsolete,restoredImmediately,restoredCompleted,restored,ordinary};
  });
  assert.deepEqual(results.before,{blocked:true,inputs:0,changes:0});
  assert.deepEqual(results.between,{blocked:true,inputs:0,changes:0,pending:2});
  assert.deepEqual(results.completed.errors,[]);
  assert.equal(results.completed.inputs.length,1);
  assert.deepEqual(results.completed.inputs[0],results.completed.nodes);
  assert.deepEqual(results.completed.nodes.map(node=>node.name),['first.jpg','second.png']);
  assert.deepEqual(results.completed.changes,[{id:'first',nodes:results.completed.nodes}]);
  assert.deepEqual(results.selectedImmediately,results.replacement);
  assert.deepEqual(results.stale,{blocked:true,inputs:[],changes:[],errors:[]});
  assert.deepEqual(results.selectedCompleted.errors,[]);
  assert.deepEqual(results.selectedCompleted.inputs,[results.selectedCompleted.nodes]);
  assert.deepEqual(results.selectedCompleted.changes,[{id:'second',nodes:results.selectedCompleted.nodes}]);
  assert.deepEqual(results.selectedCompleted.nodes.slice(0,-1),results.replacement);
  assert.equal(results.selectedCompleted.nodes.at(-1).name,'new.png');
  assert.deepEqual(results.restoredImmediately,results.restored);
  assert.deepEqual(results.obsolete,{blocked:true,inputs:[],changes:[],errors:[]});
  assert.deepEqual(results.restoredCompleted.errors,[]);
  assert.deepEqual(results.restoredCompleted.inputs,[results.restoredCompleted.nodes]);
  assert.deepEqual(results.restoredCompleted.changes,[{id:'second',nodes:results.restoredCompleted.nodes}]);
  assert.deepEqual(results.restoredCompleted.nodes.slice(0,-1),results.restored);
  assert.equal(results.restoredCompleted.nodes.at(-1).name,'restored.png');
  assert.deepEqual(results.ordinary.errors,[]);
  assert.deepEqual(results.ordinary.inputs,[results.ordinary.nodes]);
  assert.deepEqual(results.ordinary.changes,[{id:'second',nodes:results.ordinary.nodes}]);
  assert.equal(results.ordinary.nodes.at(-1).name,'notes.pdf');
});
