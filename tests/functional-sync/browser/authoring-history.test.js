import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {browserFixture} from './fixture.mjs';

test('Native Back guards a draft and returns to the original history state', async t => {
  const {page} = await browserFixture(t);
  const shell = await readFile('web/templates/studio-authoring.html','utf8');
  await page.setContent('<button id="start">Edit</button><section hidden inert>'+shell+'</section>');
  await page.evaluate(async () => {
    const {mountAuthoring} = await import('/studio-authoring.js');
    history.replaceState({selection:'l'},'');
    window.dirty = true;
    document.querySelector('#start').onclick = async () => {
      const child = await mountAuthoring(document.querySelector('section'),{
        historyWindow:window,canEdit:()=>true,actions:{back:()=>child.dispose()},
        pendingWork:()=>({dirty:window.dirty}),backLabel:'Return',breadcrumb:'Lesson',
        source:{workspace:'lesson',accountId:'teacher',documentId:'l',nodeId:'l'}
      });
    };
  });
  await page.click('#start');
  const back = page.getByRole('button',{name:'Return'});
  await back.waitFor();
  await page.goBack();
  await page.getByRole('status').filter({hasText:'draft'}).waitFor();
  await page.evaluate(()=>{window.dirty=false;});
  await page.goBack();
  await back.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>history.state),{selection:'l'});
});
