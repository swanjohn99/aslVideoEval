import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {browserFixture} from '../functional-sync/browser/fixture.mjs';

test('Authoring adapts owned items and drops old rows and selection when switching source items', async t => {
  const {page} = await browserFixture(t);
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  const html = await readFile('web/classes.html', 'utf8');
  await page.setContent(html.replace(/<script[^>]*><\/script>|<link[^>]*>/g, ''));
  await page.evaluate(async () => {
    const {mountAuthoring} = await import('/studio-authoring.js');
    const root = document.querySelector('[data-authoring]');
    const fakeMedia = {
      user: {id: 'teacher'},
      records: new Map(),
      setUser() {},
      bindPlayer: async () => {},
      ensureThumbnail: async () => null,
      saveVideo: async () => ({id: 'local:1', job_id: null}),
      mediaSession: null
    };
    window.openItem = async (nodeId, initialItem) => {
      window.child?.dispose();
      let current = initialItem;
      window.child = await mountAuthoring(root, {
        source: {accountId: 'teacher', workspace: 'classes', documentId: 'class-1', nodeId},
        canEdit: () => true,
        actions: {back: () => window.child.dispose()},
        backLabel: 'Back to Classes',
        item: current,
        editor: {
          media: fakeMedia,
          getItem: () => current,
          savePatch: async patch => { current = {...current, ...patch}; return current; },
          canDelete: () => true
        }
      });
      return Boolean(window.child);
    };
  });

  const root = page.locator('[data-authoring]');
  const cards = root.locator('[data-comments] .unit-comment');

  const firstItem = {
    id: 'lesson-1',
    type: 'lesson',
    title: 'Lesson 1',
    publication_state: 'draft',
    description: [{type: 'p', children: [{type: 'text', text: 'First lesson prompt'}]}],
    comments: [
      {id: 'draft-1', status: 'draft', body: 'Teacher draft note'},
      {id: 'vid-1', asset_id: 'asset-lesson', body: 'Model clip'}
    ],
    student_threads: [{student_id: 'stu-1', comments: [{id: 'sub-1', body: 'Student submission'}]}]
  };

  assert.equal(await page.evaluate(item => window.openItem('lesson-1', item), firstItem), true);
  await cards.first().waitFor();
  assert.equal(await cards.count(), 3, 'RED-GREEN: mounting with an owned item populates its prompt and study-comment rows');
  await root.locator('[data-comments]').getByText('Teacher draft note').waitFor();
  assert.equal(await root.locator('[data-comments]').getByText('Student submission').count(), 0);

  const secondItem = {
    id: 'assign-2',
    type: 'assignment',
    title: 'Copied Assignment',
    reuse_mode: 'copy',
    source: {mode: 'copy', library_id: 'lib-1'},
    asset_id: 'asset-assign',
    comments: [{id: 'copy-note', body: 'Copied study note'}],
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q1', timestamp_ms: 1000, type: 'multiple_choice', question: 'Q', choices: ['A', 'B'], correct_choice: 0}]
    }
  };

  assert.equal(await page.evaluate(item => window.openItem('assign-2', item), secondItem), true);
  await root.locator('[data-comments]').getByText('Copied study note').waitFor({state: 'attached'});
  if (await root.locator('[data-instructions-toggle]').getAttribute('aria-expanded') === 'false') {
    await root.locator('[data-instructions-toggle]').click();
  }
  await root.locator('[data-comments]').getByText('Copied study note').waitFor({state: 'visible'});
  assert.equal(await root.locator('[data-comments]').getByText('Teacher draft note').count(), 0);

  const blankItem = {id: 'lesson-3', type: 'lesson', title: 'Blank Lesson', comments: []};
  assert.equal(await page.evaluate(item => window.openItem('lesson-3', item), blankItem), true);
  assert.equal(await cards.count(), 0);
  assert.equal(await root.locator('[data-authoring-player]').getAttribute('src'), null);

  await page.evaluate(() => window.child.dispose());
  assert.deepEqual(requests.filter(u => u.includes('/api/')), []);
});
