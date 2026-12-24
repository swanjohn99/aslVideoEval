import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HtmlValidate} from 'html-validate';
import {assembleHtmlPages} from '../../scripts/html-partials.mjs';

test('Instructional workspaces ship an inert Studio Authoring shell', async () => {
  const validator = new HtmlValidate();
  for (const page of ['classes.html', 'library.html', 'index.html']) {
    const html = readFileSync(new URL('../../web/' + page, import.meta.url), 'utf8');
    const parser = await validator.getParserFor(page);
    const document = parser.parseHtml(html);
    const ids = document.querySelectorAll('[id]').map(node => node.id);
    assert.equal(new Set(ids).size, ids.length, page);
    if (page === 'index.html') {
      assert.equal(document.querySelector('[data-authoring]'), null);
      assert.ok(document.querySelector('#studio-discussion-template [data-question-box]'));
    } else {
      const shells = document.querySelectorAll('section[data-authoring][hidden][inert]');
      assert.equal(shells.length, 1, 'RED-GREEN: initial workspace HTML contains one hidden inert Authoring section');
      const root = shells[0];
      assert.equal(root.closest('template'), null);
      assert.match(root.querySelector('h1').textContent, /Studio/);
      assert.match(root.querySelector('button[data-authoring-back]').textContent, /Back/);
      for (const hook of ['status', 'editor', 'loading', 'error', 'quiz']) {
        assert.ok(root.querySelector('[data-authoring-' + hook + ']'), hook);
      }
      for (const action of ['text', 'upload', 'record']) {
        assert.ok(root.querySelector('button[data-authoring-' + action + ']').textContent.trim(), action);
      }
      assert.ok(root.querySelector('video[data-authoring-player][preload="none"]'));
      assert.equal(root.querySelector('video[src], source, script'), null);
      assert.ok(root.querySelector('[data-authoring-quiz] [data-question-toggle]'));
      assert.ok(root.querySelector('#unit-discussion'));
      assert.ok(root.querySelector('template#studio-discussion-template'));
      assert.ok(root.querySelector('template[data-quiz-panel]'));
      assert.ok(document.querySelector('link[rel="stylesheet"][href="/studio-authoring.css"]'));
      assert.ok(html.includes('<!-- html-partial: studio-authoring.html -->'));
    }
    assert.ok(html.includes('<!-- html-partial: studio-discussion.html -->'));
  }
  await assembleHtmlPages({check: true});
});
