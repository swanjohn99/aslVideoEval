import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {classRow,contentRow,createClassContent} from '../../classroom-functional/support.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}

async function workspace(t){
  const {session}=await classroomBrowser(t);
  const {page,context}=await session('teacher');
  const ids=await createClassContent(page,{className:'Signing',unitName:'Practice',kind:'assignment',itemName:'Greeting'});
  const row=contentRow(page,ids.itemId);
  async function reader(){
    const tab=await context.newPage();
    tab.setDefaultTimeout(30000);
    await tab.goto('/classes');
    await tab.locator('#class-search').fill('Greeting');
    await tab.locator('.portal-topbar[data-read-only]').waitFor();
    return tab;
  }
  async function publish(files){
    await row.locator('.classes-edit-in-studio').click();
    await page.locator('[data-add-instruction]:visible').click();
    const editor=page.locator('[data-authoring-editor]');
    await editor.locator('[contenteditable=true]').fill('Original classroom text');
    if(files){
      await page.keyboard.press('End');
      const chooser=page.waitForEvent('filechooser');
      const uploaded=[];
      const onUpload=r=>{if(r.request().method()==='POST'&&r.url().includes('/api/uploads/')&&r.url().endsWith('/complete')&&r.ok())uploaded.push(r);};
      page.on('response',onUpload);
      await editor.getByTestId('attach-comment-file').click();
      await (await chooser).setFiles(files);
      await editor.locator('[data-comment-attachment]').filter({hasText:'hand.pdf'}).waitFor();
      await page.waitForFunction(()=>true);
      for(let i=0;i<120&&uploaded.length<files.length;i++)await page.waitForTimeout(250);
      page.off('response',onUpload);
    }
    await editor.locator('[data-submit]:enabled').click();
    await page.locator('[data-comments] .unit-comment').waitFor();
    await page.locator('[data-authoring-back]').click();
    await page.getByText('All changes saved',{exact:true}).waitFor({state:'attached'});
  }
  return {page,context,ids,row,reader,publish};
}

test('Classes viewer returns to the same scroll offset with either Back action (#547)',async t=>{
  phase('1. Open a scrolled Classes result in a second tab.','After Back the same assignment is visible and focused.');
  const {reader,ids}=await workspace(t);
  const tab=await reader();
  await tab.setViewportSize({width:1080,height:390});
  const launch=contentRow(tab,ids.itemId).locator('.classes-edit-in-studio');
  for(const browser of [false,true]){
    await launch.scrollIntoViewIfNeeded();
    const y=await tab.evaluate(()=>scrollY);
    assert.ok(y>0);
    await launch.click();
    const back=tab.locator('[data-authoring-back]');
    await back.waitFor();
    if(browser)await tab.goBack();
    else await back.click();
    await launch.and(tab.locator(':focus')).waitFor();
    await tab.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await tab.evaluate(()=>scrollY),y);
    assert.equal(await tab.locator('#class-search').inputValue(),'Greeting');
  }
});

test('Linked assignment opens its saved class instructions only in the viewer (#547)',async t=>{
  phase('1. Link a saved assignment back into its unit.','The editable row still directs edits to the Library.');
  const {page,row,ids,reader,publish}=await workspace(t);
  await publish();
  const copy=row.getByTestId('add-to-library');
  if(!await copy.isVisible())await row.locator('.browser-actions > summary').click();
  const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/teacher/library/'));
  await copy.click();
  assert.ok((await saved).ok());
  const menu=classRow(page,ids.unitId).getByTestId('add-assignment-menu');
  await menu.locator('summary').click();
  await menu.getByTestId('reuse-assignment').click();
  await page.locator('dialog[open] [data-link]').click();
  const linked=page.locator('[data-content-id]').filter({has:page.locator('a[href*="entry="]')});
  await linked.waitFor();
  await page.getByText('All changes saved',{exact:true}).waitFor({state:'attached'});
  assert.equal(await linked.locator('.classes-edit-in-studio').getAttribute('aria-label'), 'View in Studio: Greeting');
  phase('2. Open the linked row in a reader.','Original classroom text appears without leaving Classes.');
  const tab=await reader();
  const url=tab.url();
  await contentRow(tab,await linked.getAttribute('data-content-id')).locator('.classes-edit-in-studio').click();
  await tab.locator('.authoring-header[data-read-only]').waitFor();
  await tab.locator('[data-comments] .unit-comment').filter({hasText:'Original classroom text'}).waitFor();
  assert.equal(tab.url(),url);
  assert.equal(await tab.locator('[data-add-instruction]:visible').count(),0);
});

test('Read-only instructions display the saved image and download the original PDF (#547)',async t=>{
  phase('1. Publish a synthetic image and PDF.','Both file names appear in the saved instruction.');
  const {context,reader,ids,publish}=await workspace(t);
  const asset=await context.newPage();
  await asset.setContent('<body style="background:teal;color:white">OPEN PALM</body>');
  const png=await asset.screenshot({clip:{x:0,y:0,width:230,height:75}});
  const pdf=await asset.pdf();
  await asset.close();
  await publish([{name:'palm.png',mimeType:'image/png',buffer:png},{name:'hand.pdf',mimeType:'application/pdf',buffer:pdf}]);
  phase('2. View the instruction and download its PDF.','A rendered picture and a successful download without a sign-in error.');
  const tab=await reader();
  await contentRow(tab,ids.itemId).locator('.classes-edit-in-studio').click();
  await tab.locator('[data-comments] .unit-comment').click();
  const body=tab.locator('[data-focused-text-body]');
  const image=body.locator('img[src]');
  await image.waitFor();
  await image.evaluate(img=>img.decode());
  assert.ok(await image.evaluate(img=>img.naturalWidth>0));
  const download=tab.waitForEvent('download');
  await body.locator('[data-comment-attachment]').filter({hasText:'hand.pdf'}).locator('button').click();
  assert.ok((await readFile(await (await download).path())).equals(pdf));
});
