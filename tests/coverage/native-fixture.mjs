import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';

const root = process.env.NATIVE_FIXTURE_ROOT;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/fixture') {res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Coverage</title><body>Native coverage</body>'); return;}
  try {res.setHeader('content-type', 'text/javascript'); res.end(await readFile(resolve(root, '.' + path)));}
  catch {res.writeHead(404).end();}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({headless: true});
  const context = await browser.newContext();
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await context.newPage();
  await page.goto(origin + '/fixture');
  assert.equal(await page.evaluate(async () => (await import('/web/only-browser.js?revision=1')).value()), 42);
  const popupPromise = context.waitForEvent('page');
  await page.evaluate(url => window.open(url), origin + '/fixture');
  const popup = await popupPromise;
  await popup.waitForLoadState();
  assert.equal(await popup.evaluate(async () => (await import('/shared/overlap.js')).value()), 7);
  await page.evaluate(url => new Promise(resolve => {const frame = document.createElement('iframe'); frame.src = url; frame.onload = resolve; document.body.append(frame);}), origin + '/fixture');
  assert.equal(await page.frames()[1].evaluate(async () => (await import('/web/frame.js')).value()), 9);
  assert.equal(await page.evaluate(() => new Promise((resolve, reject) => {
    const worker = new Worker('/web/worker.js', {type: 'module'});
    window.coverageWorker = worker;
    worker.onmessage = event => {worker.terminate(); resolve(event.data);};
    worker.onerror = reject;
    worker.postMessage(6);
  })), 12);
  assert.equal(await page.evaluate(() => new Promise((resolve, reject) => {
    const worker = new SharedWorker('/web/shared-worker.js');
    worker.port.onmessage = event => resolve(event.data);
    worker.onerror = reject;
    worker.port.start();
    window.sharedCoverageWorker = worker;
  })), 21);
  assert.equal(await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/web/service-worker.js');
    const worker = registration.installing || registration.waiting || registration.active;
    if (worker.state !== 'activated') await new Promise(resolve => worker.addEventListener('statechange', () => {if (worker.state === 'activated') resolve();}));
    const result = await new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = event => resolve(event.data);
      registration.active.postMessage('probe', [channel.port2]);
    });
    await registration.unregister();
    return result;
  }), 11);
  assert.equal(await page.evaluate(async () => (await import('/dist/compiled.js')).mangled()), 17);
  await page.evaluate(async () => {
    const {tick} = await import('/web/only-browser.js?revision=1');
    window.nativeTicks = 0;
    window.nativeTicker = setInterval(() => {window.nativeTicks += tick();}, 0);
  });
  await page.waitForFunction(() => window.nativeTicks >= 10);
  const extra = [];
  for (let index = 0; index < 3; index++) {
    const opened = context.waitForEvent('page');
    await page.evaluate(url => window.open(url), origin + '/fixture');
    const tab = await opened; await tab.waitForLoadState(); extra.push(tab);
  }
  const ticks = await page.evaluate(() => {clearInterval(window.nativeTicker); return window.nativeTicks;});
  console.log('NATIVE_TICKS=' + ticks);
  for (const tab of extra) await tab.close();
  await page.reload();
  await popup.close();
  const direct = await browser.newPage();
  await direct.goto(origin + '/fixture');
  assert.equal(await direct.evaluate(async () => (await import('/web/direct-close.js')).value()), 5);
  await context.close();
} finally {
  try {await browser?.close();} finally {await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});}
}
