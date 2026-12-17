import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChromiumCoverage} from '../../scripts/coverage/chromium.mjs';

test('a retired script ID can reuse only identical native URL and content-hash source evidence', async () => {
  const output = mkdtempSync(join(tmpdir(), 'native-source-cache-'));
  try {
    const collector = new ChromiumCoverage(output);
    const url = 'http://127.0.0.1/module.js', source = 'export const value = 1;';
    const target = {scripts: new Map([['old', {scriptId: '1', url, hash: 'native-a', source}]]), network: new Map()};
    collector.targets.set('page', target);
    let calls = 0;
    collector.send = async () => {calls++; throw Error('Debugger.getScriptSource: No script for id: retired');};
    const parsed = async (scriptId, scriptUrl, hash) => {
      collector.receive({method: 'Debugger.scriptParsed', sessionId: 'page', params: {scriptId, url: scriptUrl, hash}});
      while (collector.tasks.size) await Promise.allSettled([...collector.tasks]);
    };
    await parsed('2', url, 'native-a');
    assert.deepEqual(collector.errors, [], 'retired inspector IDs must not discard already captured identical native source');
    assert.equal(target.scripts.get(JSON.stringify(['2', url])).source, source);
    assert.equal(calls, 0);
    await parsed('3', url, 'native-b');
    await parsed('4', 'http://127.0.0.1/other.js', 'native-a');
    await parsed('5', url, '');
    assert.equal(calls, 3, 'changed, unrelated and missing native hashes must retrieve their own source');
    assert.equal(collector.errors.length, 3, 'missing required source must remain fatal for every unmatched identity');
  } finally {rmSync(output, {recursive: true, force: true});}
});
