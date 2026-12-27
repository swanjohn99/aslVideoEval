import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

function phase(step,look){
  if(process.env.ASL_BROWSER_VERBOSE==='1'){
    console.log('[Library live copy] Step '+step);
    console.log('[Library live copy] Look for '+look);
  }
}

const card=(page,id)=>page.locator('[data-library-entry-id="'+id+'"]');
const title=(page,id)=>card(page,id).locator('[data-title]');
const filter=page=>page.getByTestId('filter-library-favorites');

async function add(source,name,favorite=true){
  return source.evaluate(async({name,favorite})=>{
    const {createLibraryCatalog}=await import('/classes-data/library-catalog.js');
    const {user}=await (await fetch('/api/auth/status')).json();
    const catalog=createLibraryCatalog({accountId:user.id,canExport:()=>true});
    try{
      const result=await catalog.addCopy({title:name,units:[]},'class',{favorite});
      if(result.status!=='saved')throw result.error||Error(result.status);
      return result.record.id;
    }finally{catalog.close();}
  },{name,favorite});
}

async function saved(source,id){
  return source.evaluate(async id=>{
    const {createLibraryTransport}=await import('/classes-data/library-workspace.js');
    const {decodeLibraryEntry}=await import('/classes-data/workspace-compression-worker.js');
    const {bytes,revision}=await createLibraryTransport().read(id);
    return {title:(await decodeLibraryEntry(bytes)).title,revision};
  },id);
}

async function resend(source,id){
  await source.evaluate(async id=>{
    const {namespaceKey}=await import('/classes-data/workspace-store.js');
    const {libraryNamespace}=await import('/classes-data/library-workspace.js');
    const {user}=await (await fetch('/api/auth/status')).json();
    const namespace=libraryNamespace({accountId:user.id,type:'class'});
    const channel=new BroadcastChannel('clipresponse:library:'+namespaceKey(namespace));
    for(let i=0;i<2;i++)channel.postMessage({type:'library-copy',library_type:'class',id});
    channel.close();
  },id);
}

async function openLibrary(page,id){
  page.setDefaultTimeout(10000);
  await page.setViewportSize({width:1200,height:520});
  await page.goto('/library?type=class');
  await title(page,id).waitFor();
  await page.locator('[data-refresh]:enabled').waitFor({state:'attached'});
  await page.locator('[data-search]').fill('Course');
  await filter(page).click();
  await card(page,id).locator('[data-class-focus-key="class:'+id+'"]').click();
}

async function fieldState(field){
  return field.evaluate(input=>({
    focused:document.activeElement===input,value:input.value,
    start:input.selectionStart,end:input.selectionEnd,scroll:window.scrollY
  }));
}

test('Class Library keeps drafts and saved-only readers separate while independent copies arrive',{timeout:120000},async t=>{
  const {session}=await classroomBrowser(t);
  const {context,page:source}=await session('teacher');
  await source.goto('/runtime-config.js');
  phase('1. Open the same Class Library twice. Search for Course and select Favorites.',
    'The first tab can edit. The second is read-only. Course M is expanded in both.');
  const original='Course M';
  const id=await add(source,original);
  for(const letter of 'ABCDEFGHIJKL')await add(source,'Course '+letter);
  const editor=await context.newPage(),reader=await context.newPage();
  await openLibrary(editor,id);
  await openLibrary(reader,id);
  assert.equal(await editor.locator('[data-create-template]').isEnabled(),true);
  assert.equal(await reader.locator('[data-create-template]').isDisabled(),true);
  const hiddenBySearch=await add(source,'Unrelated');
  const hiddenByFavorite=await add(source,'Course hidden',false);
  const copies=[];
  for(const [step,action] of [[2,'cancel'],[5,'save']]){
    phase(step+'. Edit Course M and leave the name selected while another tab adds a copy.',
      'The dialog stays open. The new copy is locked in the editor and absent from the reader until saved.');
    await card(editor,id).locator('[data-rename]').click();
    const dialog=editor.locator('dialog[open].classes-node-editor');
    const input=dialog.locator('[data-name]');
    const draft=original+' revised';
    await input.fill(draft);
    await input.evaluate(field=>field.setSelectionRange(1,5));
    const search=reader.locator('[data-search]');
    await search.focus();
    await search.evaluate(field=>field.setSelectionRange(1,4));
    for(const page of [editor,reader])await page.evaluate(()=>window.scrollTo(0,100));
    const originalCard=await card(editor,id).elementHandle();
    const originalDialog=await dialog.elementHandle();
    const originalReaderCard=await card(reader,id).elementHandle();
    const editorState=await fieldState(input),readerState=await fieldState(search);
    for(const state of [editorState,readerState]){
      assert.equal(state.focused,true);
      assert.ok(state.scroll>0);
      assert.ok(state.end>state.start);
    }
    // Hold only the source PUT. All pages still use real IndexedDB, Web Locks,
    // BroadcastChannel, compression and authenticated local Worker routes.
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const path='**/api/classes-data/teacher/library/*';
    await source.route(path,async route=>{
      started.resolve(new URL(route.request().url()).pathname.split('/').pop());
      await release.promise;
      await route.continue();
    },{times:1});
    const name='Course Z '+action;
    const operation=add(source,name);
    const copyId=await Promise.race([started.promise,operation]);
    try{
      await title(editor,copyId).waitFor();
      assert.equal(await title(editor,copyId).isDisabled(),true);
      assert.match(await card(editor,copyId).textContent(),/Sync pending/);
      assert.equal(await card(reader,copyId).count(),0);
      assert.deepEqual(await fieldState(input),editorState);
      assert.deepEqual(await fieldState(search),readerState);
    }finally{release.resolve();}
    assert.equal(await operation,copyId);
    copies.push(copyId);
    phase((step+1)+'. Let the copy finish, repeat its notification and add a second course.',
      'Both tabs show each course once. Filters, selection, scroll and the original draft stay in place.');
    await title(reader,copyId).waitFor();
    await card(editor,copyId).locator('[data-title]:enabled').waitFor();
    await resend(source,copyId);
    // Wait for a subsequent delivery in each tab so stale pre-duplicate DOM cannot pass.
    const next=await add(source,'Course ZZ '+action);
    copies.push(next);
    await title(reader,next).waitFor();
    await card(editor,next).locator('[data-title]:enabled').waitFor();
    for(const node of [originalCard,originalReaderCard,originalDialog]){
      assert.equal(await node.evaluate(element=>element.isConnected),true);
    }
    assert.deepEqual(await fieldState(input),editorState);
    assert.deepEqual(await fieldState(search),readerState);
    assert.deepEqual(await saved(source,id),{title:original,revision:1});
    assert.equal(await title(reader,id).textContent(),original);
    for(const page of [editor,reader]){
      assert.equal(await page.locator('[data-search]').inputValue(),'Course');
      assert.equal(await filter(page).getAttribute('aria-pressed'),'true');
      assert.equal(await card(page,id).locator('[data-class-focus-key="class:'+id+'"]').getAttribute('aria-expanded'),'true');
      for(const hidden of [hiddenByFavorite,hiddenBySearch])assert.equal(await card(page,hidden).count(),0);
      for(const added of copies)assert.equal(await card(page,added).count(),1);
    }
    phase((step+2)+'. '+(action==='cancel'?'Cancel the edit and confirm discarding the draft.':'Save the new course name.'),
      'The original name '+(action==='cancel'?'stays unchanged':'changes')+' and every independent copy remains.');
    if(action==='cancel')editor.once('dialog',prompt=>prompt.accept());
    await dialog.locator('[data-'+action+']').click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(await saved(source,id),action==='cancel'?{title:original,revision:1}:{title:draft,revision:2});
    for(const added of copies)assert.equal((await saved(source,added)).revision,1);
  }
  await reader.reload();
  await title(reader,id).waitFor();
  assert.equal(await title(reader,id).textContent(),original+' revised');
  for(const added of [...copies,hiddenByFavorite,hiddenBySearch])await title(reader,added).waitFor();
});
