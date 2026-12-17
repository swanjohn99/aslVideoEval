import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('native teacher transport rejects denied downloads and preserves server error details', {timeout: 30000}, async t => {
  const requests = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path.startsWith('/api/classes-data/teacher/classes/')) {
      requests.push(path);
      if (path.endsWith('/missing')) {response.writeHead(404); response.end();}
      else if (path.endsWith('/denied')) {response.writeHead(403, {'Content-Type': 'application/json'}); response.end(JSON.stringify({error: {message: 'Synthetic permission denied', code: 'FORBIDDEN'}}));}
      else {response.writeHead(503); response.end('not JSON');}
    } else if (path.startsWith('/web/') || path.startsWith('/shared/')) {
      try {response.setHeader('Content-Type', 'text/javascript'); response.end(readFileSync(new URL('../..' + path, import.meta.url)));}
      catch {response.writeHead(404); response.end();}
    } else {response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Synthetic transport</title>');}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const result = await page.evaluate(async () => {
    const {createTeacherBlobTransport} = await import('/web/classes-data/teacher-studio-store.js');
    const transport = createTeacherBlobTransport();
    const outcome = async id => {
      try {return {value: await transport.readClass(id)};}
      catch (error) {return {message: error.message, status: error.status, code: error.code};}
    };
    return {missing: await outcome('missing'), denied: await outcome('denied'), unavailable: await outcome('unavailable')};
  });
  assert.deepEqual(result.missing, {value: null});
  assert.deepEqual(result.denied, {message: 'Synthetic permission denied', status: 403, code: 'FORBIDDEN'});
  assert.deepEqual(result.unavailable, {message: 'Teacher class download failed', status: 503, code: undefined});
  assert.deepEqual(requests, ['missing', 'denied', 'unavailable'].map(id => '/api/classes-data/teacher/classes/' + id));
});
