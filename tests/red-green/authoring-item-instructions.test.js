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
    const [{mountAuthoring}] = await Promise.all([
      import('/studio-authoring.js'),
      import('/studio-authoring-instructions.js')
    ]);
    const root = document.querySelector('[data-authoring]');
    window.selections = [];
    window.signals = [];
    window.openItem = async (nodeId, item) => {
      window.child?.dispose();
      window.child = await mountAuthoring(root, {
        source: {accountId: 'teacher', workspace: 'classes', documentId: 'class-1', nodeId},
        canEdit: () => true,
        actions: {
          select: ({id, active, signal}) => {
            window.signals.push(signal);
            window.selections.push({nodeId, id, active: active(), aborted: signal.aborted});
          }
        },
        backLabel: 'Back to Classes',
        breadcrumb: item.title || 'Item',
        item
      });
      return Boolean(window.child);
    };
  });

  const root = page.locator('[data-authoring]');
  const empty = root.locator('[data-authoring-empty]');
  const rows = root.locator('[data-authoring-list] > li');
  const buttons = root.locator('[data-authoring-list] [data-authoring-select]');
  const beforeMounts = requests.length;

  const firstItem = {
    id: 'lesson-1',
    type: 'lesson',
    title: 'Lesson 1',
    publication_state: 'draft',
    description: [{type: 'p', children: [{type: 'text', text: 'First lesson prompt'}]}],
    comments: [
      {id: '__prompt__', body: 'Duplicate prompt id'},
      {id: 'draft-1', status: 'draft', body: 'Teacher draft note'},
      {id: 'vid-1', asset_id: 'asset-lesson', body: 'Model clip'},
      {id: 'reply-1', target_comment_id: 'sub-1', body: 'Unrelated reply'}
    ],
    student_threads: [{student_id: 'stu-1', comments: [{id: 'sub-1', body: 'Student submission'}]}]
  };

  assert.equal(await page.evaluate(item => window.openItem('lesson-1', item), firstItem), true);
  assert.equal(await rows.count(), 3, 'RED-GREEN: mounting with an owned item populates its prompt and study-comment rows');
  assert.equal(await empty.isVisible(), false);
  assert.deepEqual(await buttons.evaluateAll(els => els.map(el => el.dataset.authoringId)), ['__prompt__', 'draft-1', 'vid-1']);
  await root.getByRole('button', {name: 'Text instruction 2: Teacher draft note', exact: true}).press('Enter');
  assert.deepEqual(await page.evaluate(() => window.selections), [
    {nodeId: 'lesson-1', id: 'draft-1', active: true, aborted: false}
  ]);

  await page.evaluate(() => {
    window.staleButton = document.querySelector('[data-authoring-list] [data-authoring-select]');
  });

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
  assert.equal(await page.evaluate(() => window.signals[0].aborted), true);
  assert.equal(await rows.count(), 2);
  assert.deepEqual(await buttons.evaluateAll(els => els.map(el => el.dataset.authoringId)), ['__prompt__', 'copy-note']);
  assert.equal(await rows.first().locator('[data-authoring-body]').textContent(), 'Assignment video prompt');

  await page.evaluate(() => window.staleButton.click());
  assert.equal(await page.evaluate(() => window.selections.length), 1);

  await root.getByRole('button', {name: 'Text instruction 2: Copied study note', exact: true}).press('Space');
  assert.deepEqual(await page.evaluate(() => window.selections), [
    {nodeId: 'lesson-1', id: 'draft-1', active: true, aborted: false},
    {nodeId: 'assign-2', id: 'copy-note', active: true, aborted: false}
  ]);

  const blankItem = {id: 'lesson-3', type: 'lesson', title: 'Blank Lesson', comments: []};
  assert.equal(await page.evaluate(item => window.openItem('lesson-3', item), blankItem), true);
  assert.equal(await page.evaluate(() => window.signals[1].aborted), true);
  assert.equal(await rows.count(), 0);
  assert.equal(await empty.isVisible(), true);
  assert.equal(await root.locator('[data-authoring-player]').getAttribute('src'), null);

  await page.evaluate(() => window.child.dispose());
  assert.deepEqual(requests.slice(beforeMounts), []);
});
