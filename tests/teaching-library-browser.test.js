import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {classroomBrowser} from './helpers/classroom-browser.mjs';
import {createPublishedAssignment, syntheticVideo} from './classroom-functional/support.mjs';

async function launchChromium(){
  try{return await launchBrowser(chromium);}
  catch(error){
    const installed='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    if(process.platform==='win32'&&existsSync(installed))
      return launchBrowser(chromium, {executablePath:installed});
    throw error;
  }
}

const root=resolve(import.meta.dirname,'../web');
const boot=`<script type="module">
import {createTeachingLibrary} from '/teaching-library.js';
import {openZipArchive} from '/library-zip.js';
const dialog=document.querySelector('#shared-response-library-dialog');
const initial=Array.from({length:24},(_,i)=>({
  id:'video-'+i,library_type:'response',title:'Video '+i,tags:i===0?['ASL']:[],
  description:[{type:'strong',children:[{type:'text',text:'Practice '+i}]}],
  asset_id:i===12||i===13?'asset-'+i:null,favorite:false,readiness:'ready'
}));
window.notices=[];window.exported=new Map();window.previewRequests=[];window.selectedEntries=[];
const request=async(path,options={})=>{
  const rows=JSON.parse(localStorage.getItem('server')||JSON.stringify(initial));
  if(!options.method)return {entries:rows};
  const body=options.body?JSON.parse(options.body):null;
  if(options.method==='PATCH')Object.assign(rows.find(row=>row.id===decodeURIComponent(path.split('/').at(-1))),body);
  else if(options.method==='DELETE')rows.splice(rows.findIndex(row=>row.id===decodeURIComponent(path.split('/').at(-1))),1);
  else rows.push(body);
  localStorage.setItem('server',JSON.stringify(rows));return {ok:true};
};
window.showSaveFilePicker=async()=>({createWritable:async()=>{
  const chunks=[];
  return {
    write:async data=>chunks.push(data instanceof Blob?data:new Blob([data])),
    close:async()=>{
      const archive=await openZipArchive(new Blob(chunks,{type:'application/zip'}));
      window.exported.set('library.json',await archive.readText('library.json'));
    },
    abort:async()=>{}
  };
}});
window.library=createTeachingLibrary({request,storage:{user:{id:'teacher'},
  videoBlob:async()=>new Blob(['synthetic video'],{type:'video/webm'}),
  attachmentBlob:async()=>new Blob(['attachment']),
  cachedPlaybackUrl:async id=>{window.previewRequests.push(id);return '';},
  mediaSession:{ready:Promise.resolve(),awaitSynced:()=>new Promise(()=>{})}
},notify:(message,error)=>window.notices.push({message,error}),
onOpen:()=>{if(!dialog.open)dialog.showModal();},onClose:()=>{if(dialog.open)dialog.close();},
onChoose:entry=>window.selectedEntries.push(entry.id)});
window.library.setUser();window.library.open('response');window.ready=true;
</script>`;

test('current Teacher Response Library supports filtering, persisted favorites, export and selection without eager media downloads', {timeout:90000},async t=>{
  const html=(await readFile(resolve(root,'index.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('</body>',boot+'</body>');
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/fixture'){res.setHeader('content-type','text/html');res.end(html);return;}
      const base=path.startsWith('/shared/')?resolve(root,'..'):root;
      const filename=resolve(base,'.'+path);
      if(!filename.startsWith(base+'/')&&!filename.startsWith(base+'\\')){res.writeHead(404).end();return;}
      res.setHeader('content-type',['.js','.mjs'].includes(extname(filename))?'text/javascript':extname(filename)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(filename));
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await launchChromium();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('http://127.0.0.1:'+server.address().port+'/fixture');
  const dialog=page.locator('#shared-response-library-dialog');
  await dialog.waitFor({state:'visible'});
  await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===24);
  assert.deepEqual(await page.evaluate(()=>window.previewRequests),[]);
  const row=page.locator('[data-entry-id="video-0"]');
  await row.locator('.teaching-library-favorite').click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('server')).find(row=>row.id==='video-0').favorite);
  await page.locator('#teaching-library-favorites').click();
  assert.equal(await page.locator('.teaching-library-item').count(),1);
  await page.locator('#teaching-library-search').fill('Other');
  assert.equal(await page.locator('.teaching-library-item').count(),0);
  await page.locator('#teaching-library-search').fill('');
  await page.locator('.teaching-library-header .library-extra-menu summary').click();
  await page.locator('#teaching-library-export').click();
  await page.waitForFunction(()=>document.querySelector('#teaching-library-transfer-status').textContent.startsWith('Exported 24 entries'));
  const exported=await page.evaluate(()=>JSON.parse([...window.exported].find(([path])=>path.endsWith('library.json'))[1]));
  assert.equal(exported.libraryType,'response');
  assert.equal(exported.entries.length,24);
  assert.equal(exported.entries.find(entry=>entry.title==='Video 0').favorite,true);
  assert.equal(exported.entries.find(entry=>entry.title==='Video 0').description[0].type,'strong');
  await page.reload();
  await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===24);
  assert.equal(await row.locator('.teaching-library-favorite').getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{window.library.close();window.library.open('response',{select:true});});
  await page.locator('[data-entry-id="video-12"] .library-chevron').click();
  await page.waitForFunction(()=>window.previewRequests.length===1);
  assert.deepEqual(await page.evaluate(()=>window.previewRequests),['asset-12']);
  await page.locator('#teaching-library-use').click();
  assert.deepEqual(await page.evaluate(()=>window.selectedEntries),['video-12']);
  await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>window.library.open('response',{select:true}));
  await page.locator('[data-entry-id="video-13"]').getByRole('button',{name:'Select',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.selectedEntries),['video-12','video-13']);
  assert.deepEqual(await page.evaluate(()=>window.previewRequests),['asset-12'],'direct selection does not fetch video');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
});

test('current Classes editor opens embedded Authoring and persists teacher instructional content', {timeout:180000},async t=>{
  const {session}=await classroomBrowser(t);
  const teacher=await session('teacher');
  await createPublishedAssignment(teacher);
  const page=teacher.page;
  const openEmbedded=async()=>{
    await page.getByRole('button',{name:'Edit Signed introduction in Studio',exact:true}).click();
    await page.locator('[data-authoring]').waitFor({state:'visible'});
  };
  await openEmbedded();
  const authoring=page.locator('[data-authoring]');
  await authoring.locator('[data-add-instruction]:visible').click();
  const text='Practice the introduction before responding.';
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill(text);
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText(text).waitFor({state:'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.reload();
  await page.getByRole('button',{name:'Expand to show units for Functional ASL'}).click();
  await page.getByRole('button',{name:'Expand to show lessons and assignments for Introductions'}).click();
  await openEmbedded();
  await authoring.locator('[data-comments]').getByText(text).waitFor({state:'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles(await syntheticVideo(page));
  await page.getByRole('dialog').getByRole('button',{name:'Use video',exact:true}).click();
  await authoring.locator('[data-comments] .unit-comment').filter({hasText:/Replace video/}).first().waitFor({timeout:120000});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state:'hidden'});

  await page.reload();
  await page.getByRole('button',{name:'Expand to show units for Functional ASL'}).click();
  await page.getByRole('button',{name:'Expand to show lessons and assignments for Introductions'}).click();
  await openEmbedded();
  await authoring.locator('[data-comments] .unit-comment').filter({hasText:/Replace video/}).first().waitFor({timeout:120000});
});
