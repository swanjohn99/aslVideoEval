import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {classroomBrowser} from './helpers/classroom-browser.mjs';
import {classRow, createPublishedAssignment} from './classroom-functional/support.mjs';

const types=['class','unit','lesson','assignment'];
const pathFor=type=>'/library?type='+type;
const createButton=(page)=>page.locator('[data-create-template]');
const savedTitle=type=>'Saved '+type+' template';
const libraryTimeout=20000;
const lessonManifestPath='/api/classes-data/teacher/library/revisions?type=lesson';
function isLessonManifest(request){
  const {pathname,search}=new URL(request.url());
  return request.method()==='GET'&&pathname+search===lessonManifestPath;
}
async function waitLibrary(page,type,reader=false){
  await page.locator('[data-manager-note]').waitFor();
  await page.waitForFunction(reader=>document.querySelector('[data-manager-note]').textContent.includes(reader?'Read-only tab':'Create or expand'),reader);
  await page.waitForFunction(()=>!document.querySelector('[data-refresh]').disabled);
  assert.equal(await createButton(page).isDisabled(),reader);
}
async function openPage(context,path){
  const page=await context.newPage();
  page.setDefaultTimeout(libraryTimeout);
  await page.goto(path);
  return page;
}
async function modalAction(page,button,value){
  await button.click();
  const dialog=page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill(value);
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state:'detached'});
}
async function refreshLibrary(page){
  await page.locator('.teaching-menu > summary').click();
  await page.locator('[data-refresh]').click();
  await page.locator('.teaching-menu > summary').click();
}
async function createEntry(page,type,title){
  await modalAction(page,createButton(page),title);
  await page.getByText(title,{exact:true}).first().waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-refresh]').disabled);
}
async function libraryStorage(page,type,accountId){
  return page.evaluate(async ({type,accountId})=>{
    const {libraryNamespace}=await import('/classes-data/library-workspace.js');
    const {createIndexedClassStorage}=await import('/classes-data/workspace-store.js');
    const store=createIndexedClassStorage(libraryNamespace({accountId,type}),indexedDB,{recordStore:'libraryEntries'});
    try{return await store.readAll();}finally{store.close();}
  },{type,accountId});
}
async function acceptedCount(page,type,count){
  await page.waitForFunction(async({type,count})=>{
    const response=await fetch('/api/classes-data/teacher/library/revisions?type='+type);
    return response.ok&&(await response.json()).entries.length===count;
  },{type,count});
}
async function waitForLessonSaves(page,expected){
  const deadline=Date.now()+libraryTimeout;
  while(Date.now()<deadline){
    const response=await page.request.get(lessonManifestPath,{timeout:Math.max(1,deadline-Date.now())});
    try{
      if(response.ok()){
        const {entries}=await response.json();
        if(entries.length===expected.length&&expected.every(({id,baseRevision,saveId})=>
          entries.some(entry=>entry.entry_id===id&&entry.revision===baseRevision+1&&entry.last_save_id===saveId)))return;
      }
    }finally{await response.dispose();}
    await delay(Math.max(0,Math.min(100,deadline-Date.now())));
  }
  assert.fail('the manifest must acknowledge both pending lesson saves within the Library timeout');
}
async function assertDisabled(locator){
  await locator.waitFor({state:'attached'});
  assert.equal(await locator.isDisabled(),true);
}

test('native tabs enforce independent Classes and Library ownership and preserve accepted content',{timeout:360000},async t=>{
  const {session}=await classroomBrowser(t,{headless:process.env.PW_HEADED!=='1',offlineShells:true});
  const teacher=await session('teacher');
  const {context,page:classes}=teacher;
  const ids=await createPublishedAssignment(teacher);
  const {user}=await (await context.request.get('/api/auth/status')).json();
  const editors=new Map(),readers=new Map();
  for(const type of types){
    const editor=await openPage(context,pathFor(type));
    await waitLibrary(editor,type);
    await createEntry(editor,type,savedTitle(type));
    await acceptedCount(editor,type,1);
    editors.set(type,editor);
  }
  const duplicateClasses=await openPage(context,'/classes?view=teaching');
  await duplicateClasses.waitForFunction(()=>document.querySelector('#notice').textContent.includes('Read-only tab'));
  await assertDisabled(duplicateClasses.locator('#add-class'));
  await classRow(duplicateClasses,ids.classId).locator('[data-class-focus-key]').click();
  await classRow(duplicateClasses,ids.unitId).locator('[data-class-focus-key]').click();
  assert.equal(await duplicateClasses.getByRole('button',{name:'Edit in Studio: Signed introduction',exact:true}).count(),0);
  assert.equal(await duplicateClasses.getByRole('button',{name:'View in Studio: Signed introduction',exact:true}).isEnabled(),true);
  assert.equal(await duplicateClasses.locator('#refresh').isEnabled(),true);
  assert.equal(await duplicateClasses.locator('#save').isVisible(),false);
  assert.equal(await duplicateClasses.locator('#discard-reload').isVisible(),false);
  for(const type of types){
    const reader=await openPage(context,pathFor(type));
    await waitLibrary(reader,type,true);
    const toggle=reader.locator('article > .accordion-row > .accordion-toggle');
    if(await toggle.count()){
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    }
    assert.equal(await reader.locator('article button:not([data-studio-open]):not(.accordion-toggle):not([disabled]):not([hidden])').count(),0);
    if(type==='lesson'||type==='assignment'){
      assert.equal(await reader.getByRole('button',{name:'Edit in Studio',exact:true}).count(),0);
      assert.equal(await reader.getByRole('button',{name:'View in Studio',exact:true}).isEnabled(),true);
    }
    await reader.locator('[data-search]').fill('not present');
    assert.equal(await reader.getByText(savedTitle(type),{exact:true}).count(),0);
    await reader.locator('[data-search]').fill('Saved');
    await reader.getByText(savedTitle(type),{exact:true}).first().waitFor();
    await refreshLibrary(reader);
    await waitLibrary(reader,type,true);
    readers.set(type,reader);
    assert.equal(await createButton(editors.get(type)).isEnabled(),true);
  }
  const editor=editors.get('lesson'),reader=readers.get('lesson');
  // Staging registers this worker automatically; the local fixture explicitly
  // installs the same generated worker and waits for it to control both tabs.
  await editor.evaluate(()=>navigator.serviceWorker.register('/library-offline-sw.js',{scope:'/library'}).then(()=>undefined));
  for(const page of [editor,reader]){
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/library-offline-sw.js'));
    assert.equal(await page.evaluate(async()=>{
      const name=(await caches.keys()).find(key=>key.startsWith('clipresponse-library-shell-'));
      if(!name)return false;
      const cache=await caches.open(name);
      return Boolean(await cache.match('/classes-data/workspace-compression-worker.js'));
    }),true,'the production offline cache must contain the compression worker');
  }
  const before=await libraryStorage(editor,'lesson',user.id);
  assert.equal(Object.keys(before.classes).length,1);
  const writes=[];
  reader.on('request',request=>{if(['PUT','DELETE'].includes(request.method())&&new URL(request.url()).pathname.includes('/teacher/library/'))writes.push(request.url());});
  // Diagnostic only: identify the script/import that fails in the real offline browser.
  const compressionPath=url=>new URL(url).pathname;
  const compressionAsset=url=>/^\/(classes-data|shared)\//.test(compressionPath(url));
  context.on('requestfailed',request=>{
    if(compressionAsset(request.url()))t.diagnostic('Offline script request failed: '+compressionPath(request.url())+' · '+request.failure()?.errorText);
  });
  context.on('response',response=>{
    if(compressionAsset(response.url())&&response.request().resourceType()==='script')
      t.diagnostic('Script response: '+compressionPath(response.url())+' · '+response.status()+' · service worker='+response.fromServiceWorker());
  });
  for(const [name,page] of [['editor',editor],['reader',reader]]){
    page.on('pageerror',failure=>t.diagnostic(name+' page error: '+failure.message));
    page.on('console',message=>{if(message.type()==='error')t.diagnostic(name+' console: '+message.text());});
    page.on('worker',worker=>t.diagnostic(name+' worker: '+compressionPath(worker.url())));
  }
  let expectedSaves,reconnectRefresh;
  await context.setOffline(true);
  try{
    await modalAction(editor,editor.locator('article [data-rename]'),'Unsaved local lesson');
    await editor.waitForFunction(()=>!document.querySelector('[data-refresh]').disabled);
    assert.equal(await editor.getByText('Unsaved local lesson',{exact:true}).first().isVisible(),true,await editor.locator('#teaching-library-host [data-status]').innerText());
    await createEntry(editor,'lesson','Unsaved new lesson');
    const pending=await libraryStorage(editor,'lesson',user.id);
    expectedSaves=Object.values(pending.classes).filter(record=>record.outbox).map(({id,outbox})=>({
      id,baseRevision:outbox.revision,saveId:outbox.save_id
    }));
    assert.equal(expectedSaves.length,2);
    await refreshLibrary(reader);
    await waitLibrary(reader,'lesson',true);
    await reader.getByText(savedTitle('lesson'),{exact:true}).first().waitFor();
    assert.equal(await reader.getByText('Unsaved local lesson',{exact:true}).count(),0);
    assert.equal(await reader.getByText('Unsaved new lesson',{exact:true}).count(),0);
    assert.deepEqual(await libraryStorage(reader,'lesson',user.id),pending);
    if(process.env.ASL_BROWSER_VERBOSE==='1'){
      t.diagnostic('Step: Reconnect, then select Refresh workspace in the read-only Lesson Library tab.');
      t.diagnostic('Look for: The renamed lesson appears and the tab stays read-only.');
    }
    reconnectRefresh=reader.waitForEvent('requestfinished',isLessonManifest);
  }finally{await context.setOffline(false);}
  await Promise.all([waitForLessonSaves(editor,expectedSaves),reconnectRefresh]);
  await waitLibrary(reader,'lesson',true);
  // Subscribe to request starts only after both saves and the automatic refresh finish.
  const [manifestRequest]=await Promise.all([reader.waitForRequest(isLessonManifest),refreshLibrary(reader)]);
  const manifestResponse=await manifestRequest.response();
  assert.ok(manifestResponse?.ok(),'the explicit refresh must fetch the lesson manifest');
  assert.equal(await manifestResponse.finished(),null);
  await reader.getByText('Unsaved local lesson',{exact:true}).first().waitFor();
  await waitLibrary(reader,'lesson',true);
  assert.deepEqual(writes,[]);
  // Closing the owners, not an elapsed timeout or an automatic takeover, permits a reload to edit.
  for(const type of types){
    await editors.get(type).close();
    await readers.get(type).reload();
    await waitLibrary(readers.get(type),type);
  }
  await classes.close();
  await duplicateClasses.reload();
  await duplicateClasses.waitForFunction(()=>!document.querySelector('#add-class').disabled);
  assert.equal(await duplicateClasses.locator('#add-class').isEnabled(),true);
});
