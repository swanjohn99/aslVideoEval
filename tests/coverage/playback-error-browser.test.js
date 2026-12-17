import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('native failed media downloads preserve accepted IndexedDB bytes without caching error responses', {timeout: 30000}, async t => {
  const downloads = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/authorize') {response.setHeader('Content-Type', 'application/json'); response.end('{"allowed":true}');}
    else if (path.startsWith('/download/')) {const status = Number(path.split('/').at(-1)); downloads.push(status); response.writeHead(status); response.end('Synthetic download failure');}
    else if (path.startsWith('/web/') || path.startsWith('/shared/')) {
      try {response.setHeader('Content-Type', 'text/javascript'); response.end(readFileSync(new URL('../..' + path, import.meta.url)));}
      catch {response.writeHead(404); response.end();}
    } else {response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Native playback errors</title>');}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {try {await browser?.close();} finally {await new Promise(resolve => server.close(resolve));}});
  browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const result = await page.evaluate(async () => {
    const {createPlaybackManager} = await import('/web/playback-manager.js');
    const {createBrowserMediaStore} = await import('/web/browser-media-store.js');
    const owner = 'synthetic-media', dbName = 'coverage-native-playback-errors';
    const store = createBrowserMediaStore({accountId: owner, dbName});
    await store.saveLocal({id: 'accepted-work', owner, blob: new Blob(['accepted student clip']), kind: 'upload'});
    const manager = createPlaybackManager({getAccountId: () => owner,
      authorize: async () => (await fetch('/authorize')).json(),
      download: asset => fetch('/download/' + asset.id),
      store: {
        readBlob: ({assetId, version, accountId}) => store.readBlob(assetId + ':' + version, accountId),
        saveLocal: ({assetId, version, accountId, blob}) => store.saveLocal({id: assetId + ':' + version, owner: accountId, blob, kind: 'download'}),
      },
    });
    const errors = [];
    try {
      for (const status of [403, 404, 410, 500]) {
        try {await manager.resolveBlob({id: String(status), version: 'v1'}); errors.push('unexpected success');}
        catch (error) {errors.push(error.code);}
      }
      return {errors, accepted: await (await store.readBlob('accepted-work', owner)).text(), ids: (await store.listMedia(owner)).map(item => item.id)};
    } finally {manager.destroy(); (await store.open()).close(); await new Promise(resolve => {const request = indexedDB.deleteDatabase(dbName); request.onsuccess = resolve;});}
  });
  assert.deepEqual(result.errors, ['DOWNLOAD_FAILED', 'VIDEO_EXPIRED', 'VIDEO_EXPIRED', 'DOWNLOAD_FAILED']);
  assert.equal(result.accepted, 'accepted student clip');
  assert.deepEqual(result.ids, ['accepted-work'], 'failed responses must not overwrite accepted work or become cached media');
  assert.deepEqual(downloads, [403, 404, 410, 500]);
});
