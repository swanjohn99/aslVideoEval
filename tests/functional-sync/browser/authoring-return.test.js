import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {browserFixture} from './fixture.mjs';

test('Keyboard Back restores the same workspace input and scroll position', async t => {
  const {page} = await browserFixture(t);
  for (const workspace of ['classes','library']) {
    const html = await readFile('web/'+workspace+'.html','utf8');
    await page.setContent(html.replace(/<script[^>]*>[\s\S]*?<\/script>|<link[^>]*>/g,''));
    await page.evaluate(async workspace => {
      const {mountAuthoring} = await import('/studio-authoring.js');
      const parent = document.querySelector('main');
      const input = document.createElement('input');
      input.value = 'unsaved search';
      parent.prepend(input);
      parent.style.minHeight = '300vh';
      input.focus();
      window.scrollTo(0,230);
      const session = await mountAuthoring(document.querySelector('[data-authoring]'), {
        source:{workspace,documentId:'c',nodeId:'l',accountId:'teacher'},
        parentRegions:[parent],returnFocus:input,canEdit:()=>true,
        backLabel:'Return',breadcrumb:'Lesson',actions:{back:()=>session.dispose()}
      });
    },workspace);
    assert.ok(await page.locator('main').evaluate(el=>el.hidden && el.inert));
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(()=>[document.activeElement.value,window.scrollY]),['unsaved search',230]);
  }
});
