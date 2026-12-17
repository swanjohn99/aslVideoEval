import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

test('coverage navigation checkpoint lets pending startup install its actual departure handler', {timeout: 30000}, async () => {
  const output = mkdtempSync(join(tmpdir(), 'navigation-coverage-'));
  const previous = process.env.CHROMIUM_COVERAGE_DIR;
  process.env.CHROMIUM_COVERAGE_DIR = output;
  await import('../../scripts/coverage-preload.mjs');
  const server = createServer((request, response) => {
    if (request.url === '/ready') {setTimeout(() => response.end('ready'), 200);}
    else if (request.url === '/startup.js') {
      response.setHeader('Content-Type', 'text/javascript');
      response.end("fetch('/ready').then(() => addEventListener('beforeunload', function departed() {localStorage.setItem('departed','yes');}));");
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><title>Navigation checkpoint</title>' + (request.url === '/' ? '<script type="module" src="/startup.js"></script>' : ''));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  try {
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin);
    await page.goto(origin + '/next');
    assert.equal(await page.evaluate(() => localStorage.getItem('departed')), 'yes', 'navigation must not cancel pending startup before the checkpoint captures its departure handler');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (previous === undefined) delete process.env.CHROMIUM_COVERAGE_DIR;
    else process.env.CHROMIUM_COVERAGE_DIR = previous;
    rmSync(output, {recursive: true, force: true});
  }
});
