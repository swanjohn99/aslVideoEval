import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {browserFixture} from '../functional-sync/browser/fixture.mjs';

test('Studio evaluations report idle recording state to live sync in both roles', async t => {
  const {page} = await browserFixture(t);
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const states = await page.evaluate(async html => {
    const {mountTeacherEvaluation} = await import('/teacher-studio-evaluation.js');
    const source = new DOMParser().parseFromString(html, 'text/html');
    document.body.append(source.getElementById('feedback-panel'));
    return [true, false].map(allowAuthoring => {
      const root = document.createElement('div');
      root.innerHTML = '<div class="unit-comments"></div><div data-evaluation-markers></div>';
      document.body.append(root);
      const evaluation = mountTeacherEvaluation(root, {player: document.createElement('video'), allowAuthoring});
      try { return evaluation.isRecording(); }
      catch (error) { return error.message; }
      finally { evaluation.destroy(); }
    });
  }, html);
  assert.deepEqual(states, [false, false], 'RED-GREEN: Studio evaluation recording state is readable and idle');
});
