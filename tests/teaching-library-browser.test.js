import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'../web');
const boot=`<script type="module">
import {createTeachingLibrary} from '/teaching-library.js';
const initial=['unit','assignment'].flatMap(type=>[
  {id:type,library_type:type,title:type+' lesson',description:[{type:'strong',children:[{type:'text',text:'Practice'}]}],tags:['ASL'],favorite:false},
  {id:type+'-other',library_type:type,title:'Other '+type,description:[{type:'text',text:'Other'}],tags:[],favorite:false}
]);
window.notices=[];window.exported=new Map();window.videoFiles=new Map();
window.requests=[];
const request=async(path,options={})=>{
  const rows=JSON.parse(localStorage.getItem('server')||JSON.stringify(initial));
  if(!options.method)return {entries:rows};
  const body=JSON.parse(options.body);window.requests.push(body);
  if(options.method==='PATCH')Object.assign(rows.find(row=>row.id===decodeURIComponent(path.split('/').at(-1))),body);
  else rows.push(body);
  localStorage.setItem('server',JSON.stringify(rows));return {ok:true};
};
const directory=prefix=>({getDirectoryHandle:async name=>directory(prefix+name+'/'),
  getFileHandle:async name=>({createWritable:async()=>({write:async data=>window.exported.set(prefix+name,data),close:async()=>{},abort:async()=>{}})})});
window.showDirectoryPicker=async()=>directory('');
window.library=createTeachingLibrary({request,storage:{user:{id:'teacher'},
  videoBlob:async id=>window.videoFiles.get(id),
  saveVideo:async file=>{const id='local:'+crypto.randomUUID();window.videoFiles.set(id,file);return {id,job_id:'job-'+id};},
  cachedPlaybackUrl:async()=>'',mediaSession:{ready:Promise.resolve(),awaitSynced:()=>new Promise(()=>{})}
},notify:(message,error)=>window.notices.push({message,error})});
window.library.setUser();window.library.open('unit');window.ready=true;
</script>`;

test('shared library controls save stars, filter, export and import formatted lessons and queued videos',async t=>{
  const html=(await readFile(resolve(root,'cloud-portal.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/fixture'){res.setHeader('content-type','text/html');res.end(html+boot);return;}
      const filename=resolve(root,'.'+path);
      if(!filename.startsWith(root+'\\')&&!filename.startsWith(root+'/')){res.writeHead(404);res.end();return;}
      res.setHeader('content-type',['.js','.mjs'].includes(extname(filename))?'text/javascript':extname(filename)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(filename));
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('http://127.0.0.1:'+server.address().port+'/fixture');
  await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===2);
  for(const type of ['unit','assignment']){
    await page.evaluate(type=>window.library.open(type),type);
    const row=page.locator('[data-entry-id="'+type+'"]');
    const tag=page.locator('#teaching-library-tag-filters [data-tag="asl"]');
    assert.equal(await page.locator('#teaching-library-tag-filters > button').first().getAttribute('id'),'teaching-library-favorites');
    assert.equal(await tag.textContent(),'ASL1');
    await tag.click();
    assert.equal(await page.locator('.teaching-library-item').count(),1,'tag filters matching entries');
    assert.equal(await tag.getAttribute('aria-pressed'),'true');
    await page.locator('#teaching-library-search').fill('Other');
    assert.equal(await page.locator('.teaching-library-item').count(),0,'search combines with selected tags');
    await page.locator('#teaching-library-search').fill('');
    await tag.click();
    await row.locator('.teaching-library-favorite').click();
    await page.waitForFunction(type=>JSON.parse(localStorage.getItem('server')).find(row=>row.id===type).favorite,type);
    await page.locator('#teaching-library-favorites').click();
    assert.equal(await page.locator('.teaching-library-item').count(),1);
    await page.locator('.teaching-library-header .library-extra-menu summary').click();
    await page.locator('#teaching-library-export').click();
    await page.waitForFunction(()=>document.querySelector('#teaching-library-transfer-status').textContent.startsWith('Exported 2 entries'));
    const catalog=await page.evaluate(()=>JSON.parse([...window.exported].filter(([path])=>path.endsWith('library.json')).at(-1)[1]));
    assert.equal(catalog.libraryType,type);assert.equal(catalog.entries.length,2,'export ignores the Favorites filter');
    assert.equal(catalog.entries.find(entry=>entry.title===type+' lesson').favorite,true);
    assert.equal(catalog.entries[0].description[0].type,'strong');
    assert.equal(await page.locator('#teaching-library-tag-filters').evaluate(node=>node.previousElementSibling.classList.contains('teaching-library-header')),
      true,'tag filters appear directly below search controls');
  }
  await page.reload();await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===2);
  assert.equal(await page.locator('[data-entry-id="unit"] .teaching-library-favorite').getAttribute('aria-pressed'),'true');
  // A portable video-only import exercises actual media probing and local-first queueing.
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=64;canvas.height=64;
    canvas.getContext('2d').fillRect(0,0,64,64);
    const stream=canvas.captureStream(10),recorder=new MediaRecorder(stream,{mimeType:'video/webm'}),chunks=[];
    let frame=0;
    const drawing=setInterval(()=>{
      const context=canvas.getContext('2d');context.fillStyle=frame++%2?'red':'blue';context.fillRect(0,0,64,64);
    },60);
    const video=await new Promise(resolve=>{
      recorder.ondataavailable=event=>chunks.push(event.data);
      recorder.onstop=()=>resolve(new File(chunks,'clip.webm',{type:'video/webm'}));
      recorder.start();setTimeout(()=>recorder.stop(),400);
    });
    clearInterval(drawing);stream.getTracks().forEach(track=>track.stop());
    const catalog={format:'clipresponse-library',version:1,libraryType:'unit',entries:[
      {title:'Imported formatted',favorite:true,tags:['imported'],description:[{type:'ol',children:[{type:'li',children:[{type:'strong',children:[{type:'text',text:'Keep formatting'}]}]}]},{type:'img',src:'data:image/jpeg;base64,AA=='}]},
      {title:'Imported video',favorite:true,description:[],media_file:'media/clip.webm',asset_id:'foreign-asset'},
      {title:'unit lesson',description:[{type:'text',text:'Duplicate should be skipped'}]}
    ]};
    const file=new File([JSON.stringify(catalog)],'library.json',{type:'application/json'});
    Object.defineProperty(file,'webkitRelativePath',{value:'export/library.json'});
    Object.defineProperty(video,'webkitRelativePath',{value:'export/media/clip.webm'});
    const transfer=new DataTransfer();transfer.items.add(file);transfer.items.add(video);
    const input=document.querySelector('#teaching-library-import-files');input.files=transfer.files;input.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(()=>/^(Imported|Import failed)/.test(document.querySelector('#teaching-library-transfer-status').textContent),null,{timeout:20000});
  assert.match(await page.locator('#teaching-library-transfer-status').textContent(),/Imported 2 entries; 1 skipped; 0 failed\./,
    JSON.stringify(await page.evaluate(()=>window.notices)));
  const result=await page.evaluate(()=>({
    saved:JSON.parse(localStorage.getItem('server')).find(row=>row.title==='Imported formatted'),
    pending:JSON.parse(localStorage.getItem('clipresponse-teaching-library-pending-v1:teacher'))
  }));
  assert.equal(result.saved.favorite,true);assert.equal(result.saved.description[0].type,'ol');
  assert.doesNotMatch(JSON.stringify(result.saved.description),/base64|"img"/);
  assert.equal(result.pending[0].title,'Imported video');assert.ok(result.pending[0].job_id);
  assert.equal(result.pending[0].asset_id,null);assert.equal(result.pending[0].favorite,true);
  assert.equal(await page.locator('#teaching-library-preview-panel').isVisible(),false);
  await page.locator('[data-entry-id="unit"] .teaching-library-item-title').click();
  assert.equal(await page.locator('[data-entry-id="unit"] #teaching-library-title').count(),1);
  assert.equal(await page.locator('[data-entry-id="unit"] .teaching-library-item-title').count(),0);
  await page.locator('#teaching-library-title').fill('Unsaved title');
  await page.locator('[data-entry-id="unit"] .teaching-library-favorite').click();
  assert.equal(await page.locator('#teaching-library-title').inputValue(),'Unsaved title');
  await page.locator('#teaching-library-save').click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('server')).find(row=>row.id==='unit').title==='Unsaved title');
  await page.waitForFunction(()=>document.querySelector('#teaching-library-preview-panel').hidden);
  const updated=await page.evaluate(()=>JSON.parse(localStorage.getItem('server')).find(row=>row.id==='unit'));
  assert.equal(updated.favorite,false);assert.equal(updated.description[0].type,'strong');
  await page.reload();await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===4);
  assert.equal(await page.locator('.teaching-library-item').filter({hasText:'Uploading'}).count(),1,'pending imported video survives reload');
  await page.locator('#teaching-library-new-entry').click();
  assert.equal(await page.locator('#teaching-library-title').inputValue(),'');
  assert.equal(await page.locator('#teaching-library-save-new').isDisabled(),true);
  await page.locator('#teaching-library-clear').click();
  assert.equal(await page.locator('#teaching-library-preview-panel').isVisible(),false);
  await page.locator('[data-entry-id="unit"] .teaching-library-item-title').click();
  await page.locator('#teaching-library-title').fill('Do not save this title');
  await page.locator('#teaching-library-clear').click();
  assert.equal(await page.locator('[data-entry-id="unit"] .teaching-library-item-title').textContent(),'Unsaved title');
  assert.equal(await page.locator('.teaching-library-favorite').count(),4);
  await mkdir(resolve(import.meta.dirname,'../test-results'),{recursive:true});
  await page.screenshot({path:resolve(import.meta.dirname,'../test-results/teaching-library-accordion.png'),fullPage:true});
  assert.deepEqual(errors,[]);
});
