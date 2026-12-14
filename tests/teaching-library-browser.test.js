import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';

async function launchChromium(){
  try{return await chromium.launch({headless:true});}
  catch(error){
    const installed='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    if(process.platform==='win32'&&existsSync(installed))
      return chromium.launch({headless:true,executablePath:installed});
    throw error;
  }
}

const root=resolve(import.meta.dirname,'../web');
const boot=`<script type="module">
import {createTeachingLibrary} from '/teaching-library.js';
import {mountAccountMenu} from '/account-menu.js';
const accountHost=document.getElementById('account-menu-host');
document.getElementById('account-actions').hidden=false;
window.fixtureAccountMenu=mountAccountMenu(accountHost);
window.fixtureAccountMenu.setUser({id:'teacher',display_name:'Test Teacher',default_schedule_timezone:'UTC'},{teacher:true});
const review=new URLSearchParams(location.search).has('review');
const responseDialog=review?document.createElement('dialog'):null;
if(responseDialog){
  responseDialog.id='shared-response-library-dialog';
  responseDialog.append(document.getElementById('teaching-library-host'));
  document.body.append(responseDialog);
}
document.body.classList.add('cloud-classes-mode');
const initial=['unit','assignment','response'].flatMap(type=>[
  {id:type,library_type:type,title:type+' lesson',description:[{type:'strong',children:[{type:'text',text:'Practice'}]}],tags:['ASL'],favorite:false,readiness:'ready'},
  {id:type+'-other',library_type:type,title:'Other '+type,description:[{type:'text',text:'Other'}],tags:[],favorite:false,readiness:'ready'}
]);
window.notices=[];window.exported=new Map();window.videoFiles=new Map();
window.requests=[];window.previewRequests=[];window.selectedEntries=[];
const request=async(path,options={})=>{
  const rows=JSON.parse(localStorage.getItem('server')||JSON.stringify(initial));
  if(!options.method)return {entries:rows};
  const body=options.body?JSON.parse(options.body):null;window.requests.push(body);if(body?.content){Object.assign(body,body.content);delete body.content;}
  if(options.method==='PATCH')Object.assign(rows.find(row=>row.id===decodeURIComponent(path.split('/').at(-1))),body);
  else if(options.method==='DELETE')rows.splice(rows.findIndex(row=>row.id===decodeURIComponent(path.split('/').at(-1))),1);
  else rows.push(body);
  localStorage.setItem('server',JSON.stringify(rows));return {ok:true};
};
const directory=prefix=>({getDirectoryHandle:async name=>directory(prefix+name+'/'),
  getFileHandle:async name=>({createWritable:async()=>({write:async data=>window.exported.set(prefix+name,data),close:async()=>{},abort:async()=>{}})})});
window.showDirectoryPicker=async()=>directory('');
window.library=createTeachingLibrary({request,storage:{user:{id:'teacher'},
  videoBlob:async id=>window.videoFiles.get(id),
  saveVideo:async file=>{const id='local:'+crypto.randomUUID();window.videoFiles.set(id,file);return {id,job_id:'job-'+id};},
  cachedPlaybackUrl:async id=>{window.previewRequests.push(id);return '';},mediaSession:{ready:Promise.resolve(),awaitSynced:()=>new Promise(()=>{})}
},notify:(message,error)=>window.notices.push({message,error}),
onOpen:()=>{document.body.classList.add('teaching-library-route');if(responseDialog&&!responseDialog.open)responseDialog.showModal();},
onClose:()=>{document.body.classList.remove('teaching-library-route');if(responseDialog?.open)responseDialog.close();},
onChoose:entry=>window.selectedEntries.push(entry.id)});
window.library.setUser();window.library.open(review?'response':'unit');window.ready=true;
if(responseDialog)responseDialog.addEventListener('close',()=>document.body.classList.remove('teaching-library-route'));
</script>`;

test('shared library controls save stars, filter, export and import formatted lessons and queued videos',async t=>{
  const classesHtml=await readFile(resolve(root,'classes.html'),'utf8');
  const libraryHtml=await readFile(resolve(root,'library.html'),'utf8');
  const host=libraryHtml.match(/<div id="teaching-library-host">[\s\S]*?<\/template><!-- \/html-partial --><\/div>/)?.[0];
  assert.ok(host,'shared library host exists');
  const extraTemplates=[...libraryHtml.matchAll(/<!-- html-partial: (?:library-confirmation-dialogs|unit-library)\.html -->[\s\S]*?<!-- \/html-partial -->/g)].map(m=>m[0]);
  assert.equal(extraTemplates.length,2);
  const html=classesHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('</main>',host+'</main>').replace('</body>',extraTemplates.join('\n')+'</body>');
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
  const browser=await launchChromium();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let acceptDialogs=true;page.on('dialog',dialog=>acceptDialogs?dialog.accept():dialog.dismiss());
  await page.goto('http://127.0.0.1:'+server.address().port+'/fixture');
  await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===2);
  for(const type of ['unit','assignment','response']){
    await page.evaluate(type=>window.library.open(type),type);
    const row=page.locator('[data-entry-id="'+type+'"]');
    const close=page.locator('#teaching-library-close');
    assert.equal(await close.textContent(),'×');
    assert.equal(await close.getAttribute('aria-label'),type==='response'?'Back to Review':'Back to Classes');
    assert.equal(await page.locator('.account-menu:visible').count(),1);
    assert.equal(await page.locator('#teaching-library-close:visible, #classes-back:visible').count(),1);
    assert.equal(await page.locator('.library-account-slot #account-menu-host').count(),1);
    await page.locator('.library-account-slot summary').click();
    assert.equal(await page.getByRole('button',{name:'Sign out',exact:true}).isVisible(),true);
    assert.equal(await page.getByRole('button',{name:'Set submission deadline',exact:true}).isVisible(),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.portal-topbar').isVisible(),false);
    for(const width of [1360,375,320]){
      await page.setViewportSize({width,height:700});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow at '+width);
      assert.equal(await page.locator('.teaching-library-toolbar').evaluate(el=>getComputedStyle(el).position),'sticky');
      if(width<900){
        const search=await page.locator('.library-search').boundingBox(), heading=await page.locator('#teaching-library-heading').boundingBox();
        assert.ok(search.y>=heading.y+heading.height,'mobile search occupies its own row');
      }
    }
    await page.setViewportSize({width:1360,height:1000});
    const select=row.getByRole('button',{name:'Select',exact:true});
    assert.equal(await select.isVisible(),true,'management mode keeps Select visible');
    assert.equal(await select.isDisabled(),true,'no receiving editor in management mode');
    assert.deepEqual(await row.locator('.library-row-media button:visible').allTextContents(),['Select','Record video','Upload video','Edit']);
    assert.equal(await row.getByRole('img',{name:'Text only'}).count(),1);
    await row.getByRole('button',{name:'Rename '+type+' lesson',exact:true}).click();
    const renameInput=row.getByRole('textbox',{name:'Entry name'});
    await renameInput.fill('Renamed '+type);
    await row.getByRole('button',{name:'Save',exact:true}).click();
    await row.getByRole('button',{name:'Renamed '+type,exact:true}).waitFor();
    assert.equal(await page.locator('#teaching-library-preview-panel').isVisible(),false);
    await row.getByRole('button',{name:'Rename Renamed '+type,exact:true}).click();
    await row.getByRole('textbox',{name:'Entry name'}).fill(type+' lesson');
    await row.getByRole('button',{name:'Save',exact:true}).click();
    await row.getByRole('button',{name:type+' lesson',exact:true}).waitFor();
    await row.getByRole('button',{name:'Edit',exact:true}).click();
    assert.equal(await page.locator('#teaching-library-preview-panel').isVisible(),true);
    assert.equal(await page.locator('#teaching-library-use').isVisible(),true);
    assert.equal(await page.locator('#teaching-library-use').isDisabled(),true);
    assert.deepEqual(await row.locator('.library-row-media button:visible').allTextContents(),['Select','Record video','Upload video','Edit']);
    await page.locator('#teaching-library-collapse').click();
    await row.locator('.library-extra-menu summary').click();
    assert.deepEqual(await row.locator('.library-extra-items button').allTextContents(),['Copy','Delete']);
    await row.getByRole('button',{name:'Copy',exact:true}).click();
    const copyTitle=page.locator('#teaching-library-title');
    assert.equal(await copyTitle.inputValue(),type+' lesson_copy');
    assert.equal(await copyTitle.evaluate(el=>el===document.activeElement),true);
    assert.equal(await page.locator('#teaching-library-save-new').count(),0);
    assert.equal(await page.locator('#teaching-library-save').isEnabled(),true);
    await page.locator('#teaching-library-save').click();
    const copiedRow=page.locator('.teaching-library-item').filter({has:page.getByRole('button',{name:type+' lesson_copy',exact:true})});
    await copiedRow.waitFor({state:'visible'});
    await copiedRow.locator('.library-extra-menu summary').click();
    await copiedRow.getByRole('button',{name:'Delete',exact:true}).click();
    await copiedRow.waitFor({state:'detached'});
    await row.locator('.library-chevron').click();
    await page.locator('#teaching-library-title').fill('Unsaved '+type);
    acceptDialogs=false;await close.click();
    assert.equal(await page.locator('#teaching-library-page').isVisible(),true);
    assert.equal(await page.locator('#teaching-library-title').inputValue(),'Unsaved '+type);
    acceptDialogs=true;await page.locator('#teaching-library-collapse').click();
    assert.equal(await row.locator('.library-chevron').evaluate(el=>el===document.activeElement),true);
    assert.deepEqual(await page.evaluate(()=>window.previewRequests),[],'no downloads for list or text-only editor');
    await close.click();
    assert.equal(await page.locator('.portal-topbar #account-menu-host').count(),1);
    assert.equal(await page.locator('.account-menu:visible').count(),1);
    await page.evaluate(type=>window.library.open(type),type);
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
  await page.reload();await page.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===3);
  assert.equal(await page.locator('.teaching-library-pending-row').filter({hasText:'Imported video'}).count(),1,'pending imported video survives in recovery after reload');
  await page.locator('#teaching-library-new-entry').click();
  assert.equal(await page.locator('#teaching-library-title').inputValue(),'');
  assert.equal(await page.locator('#teaching-library-save').isDisabled(),true);
  await page.locator('#teaching-library-clear').click();
  assert.equal(await page.locator('#teaching-library-preview-panel').isVisible(),false);
  await page.locator('[data-entry-id="unit"] .teaching-library-item-title').click();
  await page.locator('#teaching-library-title').fill('Do not save this title');
  await page.locator('#teaching-library-clear').click();
  assert.equal(await page.locator('[data-entry-id="unit"] .teaching-library-item-title').textContent(),'Unsaved title');
  assert.equal(await page.locator('.teaching-library-favorite:visible').count(),3);
  await page.evaluate(async()=>{
    const {createUnitLibrary}=await import('/unit-library.js');
    window.savedUnits=[];window.unitInserts=[];window.unitRefreshes=0;
    const request=async(path,options={})=>{
      if(path==='/api/teaching-library')return {entries:JSON.parse(localStorage.getItem('server')||'[]')};
      if(path==='/api/unit-library'&&!options.method)return {entries:window.savedUnits};
      const body=JSON.parse(options.body||'{}');
      if(path==='/api/unit-library'&&options.method==='POST'){window.savedUnits.push({...body,revision:1,items:body.items.map(item=>({id:item.id,title:JSON.parse(localStorage.getItem('server')).find(row=>row.id===item.id).title}))});return {id:body.id};}
      if(path.endsWith('/insert')){window.unitInserts.push(body);return {inserted:body.items?.length||2,unit_id:'inserted-unit'};}
      return {ok:true};
    };
    window.unitLibraryUI=createUnitLibrary({request,notify:()=>{},onInsert:()=>window.unitRefreshes++});
    await window.unitLibraryUI.open({id:'',classId:'class-1'});
  });
  await page.locator('.unit-library-dialog').waitFor({state:'visible'});
  await page.locator('.unit-library-editor summary').click();
  await page.locator('.unit-library-child').filter({hasText:'Lesson · Unsaved title'}).locator('input').check();
  await page.locator('.unit-library-child').filter({hasText:'Assignment · assignment lesson'}).locator('input').check();
  await page.locator('.unit-library-editor [data-title]').fill('Classroom unit');
  await page.locator('.unit-library-editor [data-tags]').fill('practice');
  await page.locator('.unit-library-editor [data-save]').click();
  await page.waitForFunction(()=>window.savedUnits.length===1);
  assert.deepEqual(await page.evaluate(()=>window.savedUnits[0].items.map(item=>item.id)),['unit','assignment']);
  await page.locator('.unit-library-card').getByRole('button',{name:'Add to class'}).click();
  await page.waitForFunction(()=>window.unitRefreshes===1);
  assert.deepEqual(await page.evaluate(()=>window.unitInserts),[{class_id:'class-1'}]);
  await mkdir(resolve(import.meta.dirname,'../test-results'),{recursive:true});
  await page.screenshot({path:resolve(import.meta.dirname,'../test-results/teaching-library-accordion.png'),fullPage:true});
  // Exercise a response library opened in a native dialog, with enough saved
  // video entries to scroll, and verify that browsing does not fetch media.
  const reviewPage=await browser.newPage({viewport:{width:375,height:650}});
  const reviewErrors=[];reviewPage.on('pageerror',error=>reviewErrors.push(error.message));
  await reviewPage.goto('http://127.0.0.1:'+server.address().port+'/fixture?review=1');
  await reviewPage.waitForFunction(()=>window.ready&&document.querySelectorAll('.teaching-library-item').length===2);
  await reviewPage.evaluate(()=>{
    const rows=Array.from({length:24},(_,i)=>({id:'video-'+i,library_type:'response',title:'Video '+i,
      asset_id:'asset-'+i,tags:[],description:[],readiness:'ready'}));
    localStorage.setItem('server',JSON.stringify(rows));
    window.library.close();window.library.open('response',{select:true});
  });
  await reviewPage.waitForFunction(()=>document.querySelectorAll('.teaching-library-item').length===24);
  const dialog=reviewPage.locator('#shared-response-library-dialog');
  const toolbar=dialog.locator('.teaching-library-toolbar');
  await dialog.evaluate(el=>el.scrollTop=550);
  assert.ok(await dialog.evaluate(el=>el.scrollTop>0));
  assert.ok(Math.abs((await toolbar.boundingBox()).y-(await dialog.boundingBox()).y)<=2,'header remains visible while scrolling');
  assert.deepEqual(await reviewPage.evaluate(()=>window.previewRequests),[]);
  await reviewPage.locator('[data-entry-id="video-12"] .library-chevron').click();
  await reviewPage.waitForFunction(()=>window.previewRequests.length===1);
  assert.deepEqual(await reviewPage.evaluate(()=>window.previewRequests),['asset-12']);
  assert.deepEqual(await reviewPage.locator('[data-entry-id="video-12"] .library-row-media button:visible').allTextContents(),['Select','Record video','Upload video','Edit']);
  await reviewPage.locator('#teaching-library-use').click();
  assert.deepEqual(await reviewPage.evaluate(()=>window.selectedEntries),['video-12']);
  await reviewPage.evaluate(()=>window.library.open('response',{select:true}));
  const directRow=reviewPage.locator('[data-entry-id="video-13"]');
  await directRow.getByRole('button',{name:'Select',exact:true}).waitFor();
  assert.equal(await directRow.getByRole('button',{name:'Select',exact:true}).isEnabled(),true);
  assert.deepEqual(await directRow.locator('.library-row-media button:visible').allTextContents(),['Select','Record video','Upload video','Edit']);
  await directRow.getByRole('button',{name:'Select',exact:true}).click();
  assert.deepEqual(await reviewPage.evaluate(()=>window.selectedEntries),['video-12','video-13']);
  assert.deepEqual(await reviewPage.evaluate(()=>window.previewRequests),['asset-12'],'direct selection does not open a video preview');
  assert.equal(await dialog.isVisible(),false);
  assert.equal(await reviewPage.locator('.portal-topbar #account-menu-host').count(),1);
  await reviewPage.evaluate(()=>window.library.open('response'));
  await dialog.waitFor({state:'visible'});
  await dialog.evaluate(el=>el.close());
  await reviewPage.waitForFunction(()=>document.querySelector('.portal-topbar #account-menu-host'));
  assert.equal(await reviewPage.locator('.account-menu:visible').count(),1);
  await reviewPage.evaluate(()=>window.library.open('response'));
  await reviewPage.evaluate(()=>{window.fixtureAccountMenu.setUser(null);document.getElementById('teaching-library-page').hidden=true;});
  await reviewPage.waitForFunction(()=>document.querySelector('.portal-topbar #account-menu-host'));
  assert.equal(await reviewPage.locator('.account-menu:visible').count(),0);
  await reviewPage.close();
  assert.deepEqual(reviewErrors,[]);
  assert.deepEqual(errors,[]);
});


test('Classes inline lesson and assignment editors wire record, upload, import and Library save',async t=>{
  const html=await readFile(resolve(root,'cloud-portal.html'),'utf8');
  const moduleStubs={
    '/lifecycle-app-gate.js':'export async function runGuardedLifecycleApp({initialize}){return initialize();}',
    '/cloudflare-storage.js':[
      'export async function probeVideo(){return {duration:5,width:640,height:480};}',
      'export class CloudflareStorage {',
      'constructor(){window.mediaWrites=[];this.mediaSession={ready:Promise.resolve(),awaitSynced:()=>new Promise(()=>{})};}',
      'setUser(user){this.user=user;}',
      'async saveVideo(file,destination){const id=String(window.mediaWrites.length+1);window.mediaWrites.push({name:file.name,destination});return {id:"local:"+id,job_id:"job-"+id};}',
      'async cachedPlaybackUrl(){return "data:video/webm;base64,AA==";}',
      '}'
    ].join('\n'),
    '/student-recorder.js':[
      'export async function recordStudentSubmission({title,onSubmit}){',
      'window.recordCalls=(window.recordCalls||[]).concat(title);',
      'return onSubmit(new File(["recorded"],"recorded.webm",{type:"video/webm"}));}'
    ].join('\n')
  };
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/classes'){res.setHeader('content-type','text/html');res.end(html);return;}
      if(Object.hasOwn(moduleStubs,path)){res.setHeader('content-type','text/javascript');res.end(moduleStubs[path]);return;}
      const filename=resolve(root,'.'+path);
      if(!filename.startsWith(root+'/')&&!filename.startsWith(root+'\\')){res.writeHead(404);res.end();return;}
      res.setHeader('content-type',['.js','.mjs'].includes(extname(filename))?'text/javascript':extname(filename)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(filename));
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await launchChromium();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  const description=[{type:'p',children:[{type:'text',text:'Imported instructions'}]}];
  const assignment={id:'assignment-1',kind:'assignment',title:'Existing assignment',instructions:'Assignment instructions',extra_time_seconds:null,max_attempts:1,quiz_question_count:0,replacement_not_allowed:false,has_submissions:false};
  const lesson={id:'lesson-1',base_title:'Existing lesson',base_description:description,title_override:null,description_override:null,video_mode:'inherit',base_asset_id:null};
  const unit={id:'unit-1',title:'Unit A',lessons_revision:0,assignments:[assignment],content_items:[{id:lesson.id,kind:'lesson',title:lesson.base_title},assignment]};
  const user={id:'teacher',display_name:'Test Teacher',email:'teacher@example.test',default_schedule_timezone:'UTC',default_submission_deadline_time:'00:00',submission_defaults_pending:false};
  const entries=['unit','assignment'].map(type=>({id:'library-'+type,library_type:type,title:'Library '+type,description,tags:[],content_revision_id:'library-rev-'+type}));
  const libraryWrites=[],lessonWrites=[],assignmentWrites=[],lessonCreates=[];
  let lockRead=null,lockOnPatch=false;
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
    const json=value=>route.fulfill({json:value});
    if(path==='/api/auth/status')return json({user});
    if(path==='/api/lms/dashboard')return json({user,classes_teaching:[{id:'class-1',name:'Class A',status:'current',created_at:1,schedule_timezone:'UTC',submission_deadline_time:'00:00',starts_at:null,ends_at:null,members:[],units:[unit]},{id:'class-2',name:'American Sign Language — Intermediate Communication, Conversational Skills, Deaf Culture and Advanced Vocabulary',status:'future',created_at:2,schedule_timezone:'America/New_York',submission_settings_configured:true,submission_deadline_time:'20:00',starts_at:1799996400000,ends_at:1811736000000,members:[{id:'member-1',email:'student@example.test',status:'pending'}],units:[]}]});
    if(path==='/api/media/replacement-lock')return lockRead===null?route.fulfill({status:503,json:{error:'Temporary read failure'}}):json({replacement_not_allowed:lockRead});
    if(path==='/api/teaching-library'&&method==='GET')return json({entries});
    if(path==='/api/teaching-library'&&method==='POST'){const item=request.postDataJSON();libraryWrites.push(item);entries.push(item);return json({id:item.id});}
    if(path==='/api/units/unit-1/lessons'&&method==='GET')return json({unit:{title:unit.title,revision:lessonCreates.length},lessons:[lesson,...lessonCreates.map(item=>({id:item.id,base_title:item.title,base_description:[],video_mode:'inherit',publication_state:'draft'}))]});
    if(path==='/api/units/unit-1/lessons'&&method==='POST'){
      const item=request.postDataJSON();lessonCreates.push(item);
      unit.content_items.push({id:item.id,kind:'lesson',title:item.title,publication_state:'draft'});return json({id:item.id});
    }
    if(path==='/api/units/unit-1/lessons'&&method==='PUT'){lessonWrites.push(request.postDataJSON());return json({revision:1});}
    if(path==='/api/assignments/assignment-1'&&method==='PATCH'){
      if(lockOnPatch){lockOnPatch=false;lockRead=true;assignment.replacement_not_allowed=true;
        return route.fulfill({status:409,json:{error:'Student participation locked this assignment.',code:'CONTENT_CHANGED'}});}
      assignmentWrites.push(request.postDataJSON());return json({id:assignment.id});
    }
    return route.fulfill({status:404,json:{error:'Unexpected fixture route: '+path}});
  });
  await page.goto('http://127.0.0.1:'+server.address().port+'/classes');
  // Fail with the actual startup error rather than timing out at the first accordion click.
  await page.waitForFunction(()=>!document.getElementById('dashboard').hidden||!document.getElementById('auth').hidden||document.getElementById('auth-message').textContent).catch(error=>{throw new Error('Classes fixture startup: '+JSON.stringify(errors)+'; '+error.message);});
  assert.equal(await page.locator('#dashboard').isVisible(),true,JSON.stringify(errors)+' '+await page.locator('#auth-message').textContent());
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Classes must fit viewport at '+width);
    const row=page.locator('.class-accordion-row').first();
    assert.equal(await row.evaluate(el=>getComputedStyle(el).display),'grid');
    await mkdir(resolve(import.meta.dirname,'../test-results'),{recursive:true});
    await page.screenshot({path:resolve(import.meta.dirname,'../test-results/classes-layout-'+width+'.png'),fullPage:true});
  }
  await page.setViewportSize({width:1360,height:1000});
  await page.getByRole('button',{name:'Rename Class A',exact:true}).click();
  await page.getByRole('textbox',{name:'Class name',exact:true}).fill('Unsaved rename');
  page.removeAllListeners('dialog');page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Edit Class A settings',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'Class name',exact:true}).inputValue(),'Unsaved rename');
  await page.locator('.inline-rename').getByRole('button',{name:'Cancel',exact:true}).click();
  page.on('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Edit Class A settings',exact:true}).click();
  page.removeAllListeners('dialog');
  const settings=page.locator('#class-settings-dialog');
  assert.equal(await settings.locator('.schedule-calendar-trigger').count(),2,'class settings use the shared calendar controls');
  await page.locator('#class-settings-name').fill('Unsaved class');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.locator('#class-settings-cancel').click();
  assert.equal(await settings.isVisible(),true,'declining discard keeps settings open');
  assert.equal(await page.locator('#class-settings-name').inputValue(),'Unsaved class');
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#class-settings-name').press('Escape');
  assert.equal(await settings.isVisible(),false,'Escape confirms before discarding');
  await page.getByRole('button',{name:'Edit Class A settings',exact:true}).click();
  assert.equal(await page.locator('#class-settings-name').inputValue(),'Class A');
  await page.locator('#class-settings-cancel').click();
  assert.equal(await settings.isVisible(),false,'untouched settings close without prompting');
  page.on('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Expand Class A',exact:true}).click();
  await page.getByRole('button',{name:'Expand Unit A',exact:true}).click();
  await page.locator('.unit-accordion-row').first().getByRole('button',{name:'Edit',exact:true}).click();
  assert.equal(await page.locator('.unit-settings-dialog .schedule-calendar-trigger').count(),1,'unit settings use the shared calendar control');
  await page.locator('.unit-settings-dialog').getByRole('button',{name:'Cancel',exact:true}).click();
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'expanded Classes fit '+width);
    await page.screenshot({path:resolve(import.meta.dirname,'../test-results/classes-expanded-'+width+'.png'),fullPage:true});
  }
  await page.setViewportSize({width:1360,height:1000});
  for(const [kind,prefix,dialogId] of [['lesson','unit-lesson','unit-lessons-dialog'],['assignment','assignment','text-dialog']]){
    const isLesson=kind==='lesson';
    await page.getByRole('button',{name:'Expand '+kind+': Existing '+kind,exact:true}).click();
    const editor=page.locator('#'+dialogId);
    await editor.waitFor({state:'visible'});
    assert.equal(await editor.evaluate(el=>el.matches(':modal')),false,'inline editor is not modal');
    assert.equal(await editor.evaluate(el=>el.parentElement.classList.contains('inline-assignment-host')),true);
    const record=editor.locator('#'+prefix+(isLesson?'-record':'-video-record'));
    const upload=editor.locator('#'+prefix+(isLesson?'-upload':'-video-upload'));
    const fromUnit=editor.locator('#'+prefix+(isLesson?'-from-unit':'-video-library'));
    const fromAssignment=editor.locator('#'+prefix+(isLesson?'-from-assignment':'-video-assignment-library'));
    const saveLibrary=editor.locator('#'+prefix+(isLesson?'-save-library':'-video-save-library'));
    const title=editor.locator(isLesson?'#unit-lesson-title':'#assignment-lesson-title');
    const desc=editor.locator(isLesson?'#unit-lesson-description':'#assignment-lesson-description');
    await record.waitFor({state:'visible'});
    assert.equal(await editor.locator('#assignment-extras').count(),isLesson?0:1);
    if(!isLesson)assert.equal(await editor.locator('#assignment-lock-notice').isVisible(),false);
    assert.equal(await (isLesson?fromAssignment:fromUnit).isVisible(),false);
    for(const [button,type] of [[isLesson?fromUnit:fromAssignment,isLesson?'unit':'assignment']]){
      await button.click();
      const row=page.locator('[data-entry-id="library-'+type+'"]');
      await row.locator('.library-extra-menu summary').click();
      assert.equal(await page.locator('.library-account-slot #account-menu-host').count(),1);
      assert.equal(await page.locator('.portal-topbar').isVisible(),false);
      await row.locator('.library-extra-menu summary').click();
      assert.deepEqual(await row.locator('.library-row-media button:visible').allTextContents(),['Add to class…','Record video','Upload video','Edit']);
      await row.getByRole('button',{name:'Add to class…'}).click();
      const chooser=page.locator('.library-choice-dialog');
      await chooser.getByText('Make a separate copy').click();
      await chooser.getByRole('button',{name:isLesson?'Add lesson':'Add assignment'}).click();
      await editor.waitFor({state:'visible'});
      assert.equal(await page.locator('.portal-topbar #account-menu-host').count(),1);
      assert.equal(await page.locator('.account-menu:visible').count(),1);
      assert.match(await desc.textContent(),/Imported instructions/);
    }
    await title.fill('Saved '+kind);
    await saveLibrary.click();
    await page.waitForFunction(type=>document.querySelector('#message').textContent.includes('Saved to '+(type==='unit'?'Lesson Library':'Assignment Library')),isLesson?'unit':'assignment');
    assert.equal(libraryWrites.at(-1).library_type,isLesson?'unit':'assignment');
    await record.click();
    await page.waitForFunction(count=>window.mediaWrites.length===count,isLesson?1:3);
    const chooserPromise=page.waitForEvent('filechooser');
    await upload.click();
    const chooser=await chooserPromise;
    await chooser.setFiles({name:'uploaded.webm',mimeType:'video/webm',buffer:Buffer.from('uploaded')});
    await page.waitForFunction(count=>window.mediaWrites.length===count,isLesson?2:4);
    assert.deepEqual(await page.evaluate(()=>window.mediaWrites.slice(-2).map(item=>item.name)),['recorded.webm','uploaded.webm']);
    await editor.getByRole('button',{name:'Save',exact:true}).click();
    await editor.waitFor({state:'hidden'});
  }
  assert.equal(lessonWrites[0].lessons[0].title_override,'Saved lesson');
  assert.equal(lessonWrites[0].lessons[0].pending_job_id,'job-2');
  assert.equal(assignmentWrites[0].content.title,'Saved assignment');
  assert.equal(await page.evaluate(()=>window.recordCalls.length),2);
  // A lock may win between the client check and the server's content PATCH.
  lockRead=false;lockOnPatch=true;
  await page.getByRole('button',{name:'Expand assignment: Existing assignment',exact:true}).click();
  const lockedEditor=page.locator('#text-dialog');
  await lockedEditor.locator('#assignment-lesson-title').fill('Unsaved title');
  await lockedEditor.locator('#assignment-lesson-description').fill('Unsaved instructions');
  await lockedEditor.getByRole('button',{name:'Save',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#assignment-lesson-title').readOnly);
  const notice=lockedEditor.locator('#assignment-lock-notice');
  assert.equal(await notice.isVisible(),true);
  assert.equal(await notice.textContent(),'Student submission already started. Modification no longer possible');
  assert.equal(await lockedEditor.locator('#assignment-lesson-title').inputValue(),'Unsaved title');
  assert.equal(await lockedEditor.locator('#assignment-lesson-description').textContent(),'Unsaved instructions');
  assert.equal(await lockedEditor.locator('#assignment-lesson-description').getAttribute('contenteditable'),'false');
  for(const id of ['assignment-video-record','assignment-video-upload','assignment-video-library','assignment-video-assignment-library','assignment-lesson-insert-image','assignment-lesson-clear-description'])
    assert.equal(await lockedEditor.locator('#'+id).isDisabled(),true,id);
  assert.equal(await lockedEditor.locator('#assignment-video-save-library').isEnabled(),true);
  assert.equal(assignmentWrites.length,1,'racing content was not saved');
  await lockedEditor.getByRole('button',{name:'Cancel',exact:true}).click();
  await lockedEditor.waitFor({state:'hidden'});
  // Reopening locked content does not permit authored or settings changes.
  await page.getByRole('button',{name:'Expand assignment: Existing assignment',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#assignment-lesson-title').readOnly);
  assert.equal(await notice.isVisible(),true);
  const writesBefore=assignmentWrites.length;
  await lockedEditor.getByRole('button',{name:'Save',exact:true}).click();
  assert.equal(assignmentWrites.length,writesBefore);
  await lockedEditor.getByRole('button',{name:'Cancel',exact:true}).click();await lockedEditor.waitFor({state:'hidden'});
  // Creating an assignment uses the same inline host and remains a draft until Save.
  const assignmentCount=assignmentWrites.length;
  await page.getByLabel('Add assignment',{exact:true}).click();
  await page.getByRole('button',{name:'Create new assignment',exact:true}).click();
  await lockedEditor.waitFor({state:'visible'});
  assert.equal(await lockedEditor.evaluate(el=>el.matches(':modal')),false);
  assert.equal(await lockedEditor.evaluate(el=>el.parentElement.classList.contains('inline-assignment-host')),true);
  assert.equal(await lockedEditor.locator('#assignment-lesson-title').evaluate(el=>document.activeElement===el),true);
  await lockedEditor.getByRole('button',{name:'Cancel',exact:true}).click();
  await lockedEditor.waitFor({state:'hidden'});
  assert.equal(assignmentWrites.length,assignmentCount);
  // Creating a lesson requires only its name, without opening the content editor.
  await page.getByLabel('Add lesson',{exact:true}).click();
  await page.getByRole('button',{name:'Create new lesson',exact:true}).click();
  const create=page.locator('#create-lesson-dialog');
  await create.waitFor({state:'visible'});
  assert.equal(await create.evaluate(el=>el.matches(':modal')),true);
  assert.equal(await create.locator('input').count(),1);
  assert.equal(await page.locator('#unit-lessons-dialog').isVisible(),false);
  await create.getByLabel('Lesson name').fill('Name-only lesson');
  await create.getByRole('button',{name:'Create Lesson',exact:true}).click();
  await create.waitFor({state:'hidden'});
  assert.equal(lessonCreates.length,1);
  assert.equal(lessonCreates[0].title,'Name-only lesson');
  assert.deepEqual(Object.keys(lessonCreates[0]).sort(),['id','title']);
  assert.equal(await page.locator('#unit-lessons-dialog').isVisible(),false);
  await page.getByRole('button',{name:'Edit lesson: Name-only lesson',exact:true}).click();
  await page.locator('#unit-lessons-dialog').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#unit-lesson-title').value==='Name-only lesson');
  assert.equal(await page.locator('#unit-lessons-dialog').evaluate(el=>el.matches(':modal')),true);
  await page.locator('#unit-lessons-cancel').click();
  assert.deepEqual(errors,[]);
});
