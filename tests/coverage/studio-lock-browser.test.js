import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('Chromium hands a launch-lock contender to the existing Studio without opening a duplicate', {timeout: 30000}, async t => {
  const source = readFileSync(new URL('../../web/studio-tab.js', import.meta.url));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/studio-tab.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/studio-tab.js' ? source : '<!doctype html><title>Synthetic Studio coordination</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {
    try {await browser?.close();}
    finally {await new Promise(resolve => server.close(resolve));}
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  const context = await browser.newContext();
  const owner = await context.newPage(), contender = await context.newPage();
  await owner.goto(origin + '/studio?view=teaching');
  await contender.goto(origin + '/classes');
  await owner.evaluate(async () => {
    const {STUDIO_LAUNCH_LOCK_PREFIX, STUDIO_TAB_CHANNEL, listenForStudioTabRequests} = await import('/studio-tab.js');
    window.events = [];
    window.observer = new BroadcastChannel(STUDIO_TAB_CHANNEL);
    window.observer.onmessage = event => window.events.push(event.data);
    window.listener = listenForStudioTabRequests({getAccountId: () => 'synthetic-457'});
    await new Promise(resolve => {
      void navigator.locks.request(STUDIO_LAUNCH_LOCK_PREFIX + 'synthetic-457', () => new Promise(release => {
        window.releaseLaunch = release;
        resolve();
      }));
    });
  });
  const locks = await contender.evaluate(async () => (await navigator.locks.query()).held.map(lock => lock.name));
  assert.ok(locks.includes('clipresponse:studio-launch:v1:synthetic-457'));
  assert.ok(!locks.includes('clipresponse:active-app:v1:synthetic-457'));
  await contender.evaluate(async () => {
    const {openStudioTab} = await import('/studio-tab.js');
    // The public zero-wait option makes this handoff deterministic: the real
    // launch lock remains held while the real BroadcastChannel resolves it.
    await openStudioTab('/studio?view=teaching', {accountId: 'synthetic-457', launchHoldMs: 0});
  });
  await owner.waitForFunction(() => window.events.some(event => event.type === 'studio-open-ack'));
  const events = await owner.evaluate(() => window.events);
  const request = events.find(event => event.type === 'studio-open-request');
  const ack = events.find(event => event.type === 'studio-open-ack');
  assert.equal(request.accountId, 'synthetic-457');
  assert.equal(ack.requestId, request.requestId);
  assert.equal(ack.status, 'focused');
  assert.equal(ack.sameTarget, true);
  assert.equal(context.pages().length, 2, 'the launch-lock contender must reuse the existing Studio');
  assert.equal(await owner.evaluate(() => window.name), 'clipresponse-studio');
  await owner.evaluate(() => {window.listener.close(); window.observer.close(); window.releaseLaunch();});
});
