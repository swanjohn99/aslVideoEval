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
    window.allowed = true;
    const fakeMedia = {
      user: {id: 'teacher'},
      setUser() {},
      bindPlayer: async () => {},
      saveVideo: async () => ({id: 'local:1', job_id: null}),
      mediaSession: null
    };
    window.start = async comments => {
      let item = {id: 'n', type: 'lesson', title: 'Lesson', comments: comments || []};
      window.child = await mountAuthoring(root, {
        source: {accountId: 'teacher', workspace: 'classes', documentId: 'c', nodeId: 'n'},
        canEdit: () => window.allowed,
        actions: {back: () => window.child.dispose()},
        backLabel: 'Return',
        item,
        editor: {
          media: fakeMedia,
          getItem: () => item,
          savePatch: async patch => { item = {...item, ...patch}; return item; },
          canDelete: () => true
        }
      });
      return Boolean(window.child);
    };
  });
  const root = page.locator('[data-authoring]');
  const cards = root.locator('[data-comments] .unit-comment');
  const start = comments => page.evaluate(items => window.start(items), comments);
  const dispose = () => page.evaluate(() => window.child.dispose());

  assert.equal(await start([]), true);
  await root.locator('[data-comments]').waitFor();
  assert.equal(await cards.count(), 0);
  await dispose();

  const hostile = '<img src="/unexpected.jpg" onerror="window.executed=true">';
  const beforeContent = requests.length;
  assert.equal(await start([
    {id: 'text-42', body: hostile, rich_text: [{type: 'p', children: [{type: 'text', text: hostile}]}]},
    {id: 'video-73', asset_id: 'private-video', body: 'Video clip'},
    {id: 'text-9', body: 'Next instruction'}
  ]), true);
  await cards.first().waitFor();
  assert.equal(await cards.count(), 3);
  assert.equal(await cards.first().locator('p').textContent(), hostile);
  assert.equal(await cards.locator('script').count(), 0);
  assert.equal(await page.evaluate(() => window.executed), undefined);
  assert.equal(await root.locator('[data-authoring-player]').getAttribute('src'), null);
  await dispose();
  assert.equal(await root.evaluate(el => el.hidden && el.inert), true);
  assert.deepEqual(requests.slice(beforeContent).filter(u => u.includes('/unexpected.jpg') || u.includes('/api/')), []);
});
