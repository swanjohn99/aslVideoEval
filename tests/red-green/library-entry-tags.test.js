import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('Instructional library entries can add, search and remove their first tag', async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const html=await readFile('web/library.html','utf8');
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:html.replace(/<script[^>]*><\/script>/g,'')});
    if(/^\/(web|shared)\/[\w./-]+\.js$/.test(path))return route.fulfill({path:path.slice(1)});
    if(/^\/[\w-]+\.css$/.test(path))return route.fulfill({path:'web'+path});
    return route.abort();
  });
  for(const type of ['class','unit','lesson','assignment']){
    t.diagnostic('Step — Open the '+type+' library and add a tag to an untagged entry.');
    t.diagnostic('Expected — Edit tags is visible and the saved tag finds the entry.');
    await page.goto('http://library.test/');
    await page.evaluate(async type=>{
      const {mountLibraryClassesView}=await import('/web/classes-data/library-classes-controller.js');
      const content=type==='class'?{units:[]}:type==='unit'?{items:[]}:{comments:[]};
      let entry={id:'sample',title:'Sample',library_type:type,tags:[],revision:1,favorite:false,...content};
      const catalog=async()=>({entries:[entry],pending:[]});
      let failOnce=type==='class';
      const workspace={catalog,refreshCatalog:catalog,save:async next=>{
        if(failOnce){failOnce=false;throw Error('Temporary failure');}
        entry=next;
      }};
      mountLibraryClassesView({main:document.querySelector('main'),accountId:'teacher',workspace,type,routeType:type});
    },type);
    const row=page.locator('[data-library-entry-id="sample"]');
    await row.waitFor();
    const edit=row.locator('.library-edit-tags');
    assert.ok(await edit.isVisible(),'RED-GREEN: untagged instructional library entries need a visible tag editor');
    await edit.click();
    await page.locator('#class-tag-new-tag-input').fill('Greetings');
    await page.locator('#class-tag-add-tag').click();
    await page.locator('#class-tag-save-tags').click();
    if(type==='class'){
      await page.locator('#error').waitFor();
      assert.equal(await page.locator('[data-tag-value="Greetings"]').getAttribute('aria-pressed'),'true');
      await page.locator('#class-tag-save-tags').click();
    }
    await row.locator('.library-tag-chip').waitFor();
    await page.locator('#class-search').fill('GREET');
    await row.locator('.library-tag-chip').waitFor();
    t.diagnostic('Step — Deselect the saved tag and save again.');
    t.diagnostic('Expected — The entry disappears from the active search and returns when search is cleared.');
    await edit.click();
    await page.locator('[data-tag-value="Greetings"]').click();
    await page.locator('#class-tag-save-tags').click();
    await row.waitFor({state:'detached'});
    await page.locator('#class-search').clear();
    await edit.waitFor();
    assert.equal(await row.locator('.library-tag-chip').count(),0);
  }
});
