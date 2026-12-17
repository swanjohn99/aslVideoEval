import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocketServer, WebSocket} from 'ws';
import {ChromiumCoverage} from './chromium.mjs';

async function proxy(endpoint, collector) {
  const server = new WebSocketServer({port: 0, host: '127.0.0.1'});
  await once(server, 'listening');
  server.on('connection', async client => {
    const remote = new WebSocket(endpoint);
    const sessions = new Map();
    const opened = once(remote, 'open');
    remote.on('message', bytes => {
      const message = JSON.parse(bytes.toString());
      // The collector owns its debugger checkpoints. Playwright otherwise
      // auto-resumes these pauses before their coverage snapshot completes.
      if (['Debugger.paused', 'Debugger.resumed'].includes(message.method)) return;
      if (message.method === 'Target.attachedToTarget') sessions.set(message.params.sessionId, message.params.targetInfo);
      if (client.readyState === WebSocket.OPEN) client.send(bytes.toString());
    });
    client.on('message', async bytes => {
      try {
        await opened;
        const message = JSON.parse(bytes.toString());
        if (message.method === 'Runtime.runIfWaitingForDebugger') {
          const target = sessions.get(message.sessionId);
          if (target && ['page', 'iframe', 'worker', 'shared_worker', 'service_worker'].includes(target.type)) await collector.whenReady(target.targetId);
        }
        if (remote.readyState === WebSocket.OPEN) remote.send(bytes.toString());
      } catch (error) {
        collector.errors.push('CDP startup proxy: ' + error.message);
        client.close();
      }
    });
    remote.on('error', error => {collector.errors.push('CDP proxy transport: ' + error.message); client.close();});
    client.on('close', () => remote.close());
    remote.on('close', () => client.close());
  });
  return {url: 'ws://127.0.0.1:' + server.address().port, close: async () => {
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
  }};
}
export async function launchCovered(chromium, options, directory) {
  const profile = mkdtempSync(join(tmpdir(), 'coverage-chromium-'));
  const collector = new ChromiumCoverage(directory);
  const args = ['--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-back-forward-cache', '--disable-popup-blocking', '--disable-component-extensions-with-background-pages', '--disable-component-update', '--disable-default-apps', '--enable-unsafe-swiftshader', '--disable-extensions', '--disable-sync', '--disable-dev-shm-usage', '--no-sandbox', '--enable-automation', '--use-mock-keychain', '--password-store=basic', ...(process.env.COVERAGE_HEADED === '1' ? [] : ['--headless']), ...(options.args || []), 'about:blank'];
  const child = spawn(chromium.executablePath(), args, {stdio: ['ignore', 'ignore', 'pipe']});
  let stderr = '', bridge, browser;
  const endpoint = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Chromium debugging endpoint unavailable: ' + stderr)), 20000);
    child.stderr.on('data', bytes => {
      stderr += bytes.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {clearTimeout(timer); resolve(match[1]);}
    });
    child.once('error', error => {clearTimeout(timer); reject(error);});
    child.once('exit', code => {clearTimeout(timer); reject(Error('Chromium exited before connection: ' + code + ' ' + stderr));});
  });
  const onExit = () => child.kill('SIGKILL');
  process.once('exit', onExit);
  const dispose = async () => {
    let graceful = false;
    if (browser?.isConnected()) {
      try {
        const session = await browser.newBrowserCDPSession();
        await session.send('Browser.close');
        graceful = true;
      } catch (error) {
        if (browser.isConnected()) throw error;
        graceful = true;
      }
    }
    await bridge?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      if (!graceful) child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
    process.removeListener('exit', onExit);
    rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  };
  try {
    const url = await endpoint;
    await collector.connect(url);
    bridge = await proxy(url, collector);
    browser = await chromium.connectOverCDP(bridge.url);
    return {browser, collector, dispose};
  } catch (error) {
    collector.socket?.close();
    await dispose();
    throw error;
  }
}
