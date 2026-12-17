import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('a native lock acquisition after the launch query hands off without a duplicate Studio', {timeout: 30000}, async t => {
  const source = readFileSync(new URL('../../web/studio-tab.js', import.meta.url));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/studio-tab.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/studio-tab.js' ? source : '<!doctype html><title>Native launch race</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {try {await browser?.close();} finally {await new Promise(resolve => server.close(resolve));}});
  browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  const context = await browser.newContext(), owner = await context.newPage(), contender = await context.newPage();
  const origin = `http://127.0.0.1:${server.address().port}`;
  await owner.goto(origin + '/studio?view=teaching');
  await contender.goto(origin + '/classes');
  await owner.evaluate(async () => {
    const {STUDIO_LOCK_PREFIX, STUDIO_TAB_CHANNEL, listenForStudioTabRequests} = await import('/studio-tab.js');
    window.events = [];
    window.observer = new BroadcastChannel(STUDIO_TAB_CHANNEL);
    window.observer.onmessage = event => window.events.push(event.data);
    window.control = new BroadcastChannel('coverage-native-launch-race');
    window.control.onmessage = () => {
      void navigator.locks.request(STUDIO_LOCK_PREFIX + 'synthetic-race', () => new Promise(release => {
        window.releaseOwner = release;
        window.listener = listenForStudioTabRequests({getAccountId: () => 'synthetic-race'});
      }));
    };
  });
  const held = await contender.evaluate(async () => {
    const {openStudioTab, STUDIO_LAUNCH_LOCK_PREFIX} = await import('/studio-tab.js');
    const control = new BroadcastChannel('coverage-native-launch-race');
    const launch = openStudioTab('/studio?view=teaching', {accountId: 'synthetic-race'});
    // Let openStudioTab dispatch its real native query, then enqueue a native
    // acquisition on the same LockManager pipe before its continuation runs.
    // No query, lock result, DOM object or browser implementation is replaced.
    await Promise.resolve();
    let release;
    const acquired = Promise.withResolvers();
    const holding = navigator.locks.request(STUDIO_LAUNCH_LOCK_PREFIX + 'synthetic-race', () => new Promise(done => {
      release = done; acquired.resolve(); control.postMessage('activate');
    }));
    await acquired.promise;
    await launch;
    release(); await holding; control.close();
    return (await navigator.locks.query()).held.map(lock => lock.name);
  });
  await owner.waitForFunction(() => window.events.some(event => event.type === 'studio-open-ack'));
  const events = await owner.evaluate(() => window.events);
  const request = events.find(event => event.type === 'studio-open-request');
  const ack = events.find(event => event.type === 'studio-open-ack');
  assert.equal(ack.requestId, request.requestId);
  assert.equal(ack.status, 'focused');
  assert.equal(ack.sameTarget, true);
  assert.equal(context.pages().length, 2, 'the native query/acquisition race must not create another Studio');
  assert.deepEqual(held, ['clipresponse:active-app:v1:synthetic-race']);
  await owner.evaluate(() => {window.listener.close(); window.observer.close(); window.control.close(); window.releaseOwner();});
});
