import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {browserFixture} from '../functional-sync/browser/fixture.mjs';

test('Authoring renders only the supplied instruction rows and releases their handlers', async t => {
  const {page} = await browserFixture(t);
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  const html = await readFile('web/classes.html', 'utf8');
  await page.setContent(html.replace(/<script[^>]*><\/script>|<link[^>]*>/g, ''));
  await page.evaluate(async () => {
    const {mountAuthoring} = await import('/studio-authoring.js');
    const root = document.querySelector('[data-authoring]');
    window.selections = [];
    window.allowed = true;
    window.start = async (instructions, select = true) => {
      window.child = await mountAuthoring(root, {
        source:{accountId:'teacher',workspace:'classes',documentId:'c',nodeId:'n'},
        canEdit:()=>window.allowed, actions:select ? {select:({id,active,signal})=>{
          window.selections.push({id,active:active(),aborted:signal.aborted});
        }} : {}, backLabel:'Return', breadcrumb:'Lesson', instructions
      });
      return Boolean(window.child);
    };
  });
  const root = page.locator('[data-authoring]');
  const empty = root.locator('[data-authoring-empty]');
  const rows = root.locator('[data-authoring-list] > li');
  const buttons = root.locator('[data-authoring-list] [data-authoring-select]');
  const start = (instructions, select = true) => page.evaluate(([items,enabled])=>window.start(items,enabled),[instructions,select]);
  const dispose = () => page.evaluate(()=>window.child.dispose());
  const beforeEmpty = requests.length;
  assert.equal(await start([]),true);
  assert.equal(await empty.isVisible(),true,'RED-GREEN: an explicitly empty instruction list displays its empty state');
  assert.equal(await rows.count(),0);
  await dispose();
  assert.deepEqual(requests.slice(beforeEmpty),[]);
  const hostile = '<img src="/unexpected.jpg" onerror="window.executed=true">';
  const supplied = await page.evaluate(async hostileText => {
    const {authoringInstructionRows} = await import('/studio-authoring-instructions.js');
    return authoringInstructionRows([
      {id:'text-42',rich_text:[{type:'p',children:[{type:'text',text:hostileText}]}]},
      {id:'video-73',asset_id:'private-video'},
      {id:'text-9',body:'Next instruction'}
    ]);
  },hostile);
  const beforeContent = requests.length;
  assert.equal(await start(supplied),true);
  assert.equal(await empty.isVisible(),false);
  assert.equal(await rows.count(),3);
  assert.deepEqual(await buttons.evaluateAll(els=>els.map(el=>el.dataset.authoringId)),['text-42','video-73','text-9']);
  assert.equal(await rows.first().locator('[data-authoring-body]').textContent(),hostile);
  assert.equal(await rows.locator('img,video,script').count(),0);
  assert.equal(await page.evaluate(()=>window.executed),undefined);
  await root.getByRole('button',{name:'Text instruction 1: '+hostile,exact:true}).press('Enter');
  await root.getByRole('button',{name:'Video instruction 2',exact:true}).press('Space');
  assert.deepEqual(await page.evaluate(()=>window.selections),[
    {id:'text-42',active:true,aborted:false},{id:'video-73',active:true,aborted:false}
  ]);
  assert.equal(await root.locator('[data-authoring-player]').getAttribute('src'),null);
  await page.evaluate(()=>{window.stale=document.querySelector('[data-authoring-select]:not(template *)');});
  await dispose();
  assert.equal(await rows.count(),0);
  assert.equal(await root.evaluate(el=>el.hidden&&el.inert),true);
  await page.evaluate(()=>window.stale.click());
  assert.equal(await page.evaluate(()=>window.selections.length),2);
  assert.equal(await start([supplied[2]]),true);
  assert.equal(await rows.count(),1);
  await buttons.first().press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.selections.map(call=>call.id)),['text-42','video-73','text-9']);
  await page.evaluate(()=>{window.allowed=false;});
  await buttons.first().press('Enter');
  assert.equal(await page.evaluate(()=>window.selections.length),3);
  await dispose();
  await page.evaluate(()=>{window.allowed=true;});
  assert.equal(await start([supplied[0]],false),true);
  assert.equal(await buttons.first().isDisabled(),true);
  await dispose();
  assert.equal(await start(undefined),true);
  assert.equal(await rows.count(),0);
  await dispose();
  assert.deepEqual(requests.slice(beforeContent),[]);
});
