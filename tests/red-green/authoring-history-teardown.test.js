import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {browserFixture} from '../functional-sync/browser/fixture.mjs';

test('Forced Authoring teardown restores the parent history entry', async t => {
  const {page} = await browserFixture(t);
  const shell = await readFile('web/templates/studio-authoring.html','utf8');
  await page.setContent('<button id="start">Edit</button><section hidden inert>'+shell+'</section>');
  await page.evaluate(async () => {
    const {mountAuthoring} = await import('/studio-authoring.js');
    history.replaceState({selection:'earlier'},'');
    history.pushState({selection:'parent'},'');
    window.parentOwner = new AbortController();
    document.querySelector('#start').onclick = async () => {
      window.child = await mountAuthoring(document.querySelector('section'),{
        historyWindow:window,parentSignal:window.parentOwner.signal,
        canEdit:()=>true,actions:{back:()=>window.child.dispose()},
        backLabel:'Return',breadcrumb:'Lesson',
        source:{workspace:'lesson',accountId:'teacher',documentId:'l',nodeId:'l'}
      });
    };
  });
  await page.click('#start');
  await page.getByRole('button',{name:'Return'}).waitFor();
  assert.equal(await page.evaluate(()=>history.state?.authoring),true,
    'RED-GREEN: Authoring owns a distinct history entry');
  const restored = await page.evaluate(() => {
    window.teardownTraversals = 0;
    window.addEventListener('popstate',()=>window.teardownTraversals++,{once:true});
    window.parentOwner.abort();
    return history.state;
  });
  assert.deepEqual(restored,{selection:'parent'},
    'Forced teardown must neutralize the abandoned child history state');
  await page.waitForFunction(()=>window.teardownTraversals===1);
  assert.equal(await page.evaluate(()=>window.child.active()),false);
  assert.deepEqual(await page.evaluate(()=>history.state),{selection:'parent'});
  await page.goBack();
  assert.deepEqual(await page.evaluate(()=>history.state),{selection:'earlier'});
});
