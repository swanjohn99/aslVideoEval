import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChromiumCoverage} from '../../scripts/coverage/chromium.mjs';

test('retired first-read source requires checkout bytes to match native SHA-256 exactly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-checkout-source-'));
  try {
    mkdirSync(join(root, 'web'));
    const source = 'export const value = 1;\n', hash = createHash('sha256').update(source).digest('hex');
    writeFileSync(join(root, 'web/module.js'), source);
    writeFileSync(join(root, 'web/changed.js'), 'export const value = 2;\n');
    const collector = new ChromiumCoverage(join(root, 'raw'), root);
    const target = {scripts: new Map(), network: new Map()};
    collector.targets.set('page', target);
    collector.send = async () => {throw Error('Debugger.getScriptSource: No script for id: retired');};
    const parsed = async (id, path) => {
      collector.receive({method: 'Debugger.scriptParsed', sessionId: 'page', params: {scriptId: id, url: 'http://127.0.0.1/' + path, hash}});
      while (collector.tasks.size) await Promise.allSettled([...collector.tasks]);
    };
    await parsed('1', 'module.js');
    assert.deepEqual(collector.errors, [], 'matching native SHA-256 must establish exact first-read bytes despite a retired ID');
    assert.equal(target.scripts.get(JSON.stringify(['1', 'http://127.0.0.1/module.js'])).source, source);
    await parsed('2', 'changed.js');
    await parsed('3', 'missing.js');
    assert.equal(collector.errors.length, 2, 'different and missing checkout bytes must remain fatal');
  } finally {rmSync(root, {recursive: true, force: true});}
});
