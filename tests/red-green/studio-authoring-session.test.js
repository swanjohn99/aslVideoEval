import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

test('Authoring scopes controls and releases its resource on disposal', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const requests = [];
  await context.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path === '/') {
      const html = await readFile('web/classes.html', 'utf8');
      return route.fulfill({contentType:'text/html', body:html.replace(/<script[^>]*><\/script>|<link[^>]*>/g, '')});
    }
    if (!/^\/[a-z-]+\.js$/.test(path)) return route.abort();
    return route.fulfill({path:'web'+path});
  });
  async function setup() {
    const page = await context.newPage();
    await page.goto('https://workspace.test/');
    assert.equal(await page.locator('[data-authoring]').count(), 1,
      'RED-GREEN: the workspace can mount a scoped Authoring session');
    await page.evaluate(async () => {
      const {mountAuthoring} = await import('/studio-authoring.js');
      const root = document.querySelector('[data-authoring]');
      window.calls = 0;
      window.start = async nodeId => {
        const session = await mountAuthoring(root, {
          source:{accountId:'teacher',workspace:'classes',documentId:'c',nodeId},
          canEdit:()=>true, breadcrumb:'Lesson', backLabel:'Back to Classes',
          actions:{text:()=>window.calls++,back:()=>window.session.dispose()}
        });
        if (session) window.session = session;
        return Boolean(session);
      };
    });
    return page;
  }
  const owner = await setup(), duplicate = await setup();
  const start = (page,id) => page.evaluate(value => window.start(value),id);
  const before = requests.length;
  assert.equal(await start(owner,'one'),true);
  assert.equal(await start(duplicate,'one'),false);
  assert.equal(await start(duplicate,'two'),true);
  const back = owner.getByRole('button',{name:'Back to Classes'});
  for (let i=0;i<2;i++) {
    if (i) assert.equal(await start(owner,'one'),true);
    assert.equal(await back.evaluate(el=>el===document.activeElement),true);
    await owner.locator('[data-authoring-text]').press('Enter');
    assert.equal(await owner.evaluate(()=>window.calls),i+1);
    assert.equal(await owner.locator('[data-authoring-record]').isDisabled(),true);
    await back.press('Enter');
    assert.equal(await owner.locator('[data-authoring]').evaluate(el=>el.hidden && el.inert),true);
  }
  await duplicate.evaluate(()=>window.session.dispose());
  assert.equal(await start(duplicate,'one'),true);
  assert.deepEqual(requests.slice(before),[]);
});
