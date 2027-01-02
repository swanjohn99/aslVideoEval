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

  const makeComment = (itemId, id, content, createdAt, status = 'published') => ({
    id, owner: {scope: 'class', classId: 'class-1', itemId},
    authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status,
    content, parentId: null, videoInstanceId: null, timestampMs: null, createdAt, updatedAt: createdAt
  });
  const firstItem = {
    id: 'lesson-1',
    type: 'lesson',
    title: 'Lesson 1',
    publication_state: 'draft',
    comments: [
      makeComment('lesson-1', 'prompt-1', {richText: [{type: 'p', children: [{type: 'text', text: 'First lesson prompt'}]}], videos: []}, 1000),
      makeComment('lesson-1', 'draft-1', {richText: [{type: 'p', children: [{type: 'text', text: 'Teacher draft note'}]}], videos: []}, 1001, 'draft'),
      makeComment('lesson-1', 'vid-1', {richText: [], videos: [{instanceId: 'vi-lesson', assetId: 'asset-lesson'}]}, 1002)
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
    quiz_mode: true,
    comments: [
      makeComment('assign-2', 'copy-note', {richText: [{type: 'p', children: [{type: 'text', text: 'Copied study note'}]}], videos: []}, 2000),
      makeComment('assign-2', 'copy-vid', {richText: [], videos: [{instanceId: 'vi-assign', assetId: 'asset-assign'}]}, 2001)
    ],
    annotations: [{
      id: 'q1', owner: {scope: 'class', classId: 'class-1', itemId: 'assign-2'},
      authorId: 'teacher', authorRole: 'teacher', purpose: 'quizQuestion', status: 'published',
      videoInstanceId: 'vi-assign', timestampMs: 1000,
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Q'}]}], videos: []},
      question: {format: 'multiple_choice', options: [{id: 'opt-a', text: 'A'}, {id: 'opt-b', text: 'B'}], correctOptionId: 'opt-a'},
      createdAt: 2002, updatedAt: 2002
    }]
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
