import test from 'node:test';
import assert from 'node:assert/strict';
import {ESLint} from 'eslint';
import {readFileSync} from 'node:fs';

const eslint = new ESLint();
async function rules(filePath, text) {
  const [result] = await eslint.lintText(text, {filePath});
  return result.messages.map(m => m.ruleId);
}

test('domain and view code receive I/O through parameters', async () => {
  for (const file of ['shared/domain.js', 'web/classes-data/views/example.js']) {
    assert.deepEqual(await rules(file, 'export const load = read => read();'), []);
    for (const call of ['fetch("/")', 'globalThis.indexedDB.open("db")']) {
      assert.ok((await rules(file, call)).includes('no-restricted-globals'));
    }
  }
  assert.deepEqual(await rules('web/api.js', 'fetch("/");'), []);
});

test('lint catches JS and TS defects', async () => {
  assert.ok((await rules('web/example.js', 'missing();')).includes('no-undef'));
  assert.ok((await rules('slide-recorder/src/example.ts', 'export type T = any;')).includes('@typescript-eslint/no-explicit-any'));
});

test('boundary patterns protect views and runtime separation', () => {
  const {forbidden} = JSON.parse(readFileSync('.dependency-cruiser.json'));
  const matches = (pattern, file) => new RegExp(pattern.path || '').test(file) &&
    (!pattern.pathNot || !new RegExp(pattern.pathNot).test(file));
  const blocked = (from, to) => forbidden.some(rule => !rule.to.circular &&
    matches(rule.from, from) && matches(rule.to, to));
  assert.ok(blocked('web/classes-data/views/item.js', 'web/classes-data/workspace-store.js'));
  assert.ok(blocked('web/app.js', 'web/classes-data/views/item.js'));
  assert.ok(blocked('shared/model.js', 'cloudflare/api.js'));
  assert.ok(!blocked('web/app.js', 'web/classes-data/views/controls.js'));
});

test('shared logic stays independent of the DOM and Node built-ins', async () => {
  for (const usage of ['window.location.reload();', 'globalThis.document.title;', 'navigator.onLine;']) {
    assert.ok((await rules('shared/domain.js', usage)).includes('no-restricted-globals'));
  }
  assert.ok((await rules('shared/domain.js', "import 'node:fs';")).includes('no-restricted-imports'));
  assert.deepEqual(await rules('shared/domain.js', 'export const title = document => document.title;'), []);
});
