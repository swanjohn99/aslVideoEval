// Isolated browser API experiment: no application, auth, storage or remote services.
import {createServer} from 'node:http';
import {writeFile} from 'node:fs/promises';
import {chromium, firefox, webkit} from 'playwright';

const worker = `
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  event.waitUntil((async () => {
    const report = {method: 'service-worker'};
    try {
      const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
      report.clients = clients.map(c => ({url: c.url, focused: c.focused, visibility: c.visibilityState}));
      const studio = clients.find(c => new URL(c.url).pathname === '/studio');
      if (!studio) throw new Error('Studio not discovered');
      studio.postMessage({request: event.data.request});
      const focused = await studio.focus();
      report.focusResult = {focused: focused.focused, visibility: focused.visibilityState};
    } catch (error) {
      report.error = {name: error.name, message: error.message};
    }
    event.source.postMessage({report});
  })());
});
`;
const shared = `
window.trace = [];
window.received = null;
window.report = null;
window.snapshot = () => ({visible: document.visibilityState, focused: document.hasFocus(), activation: navigator.userActivation?.isActive ?? null});
for (const name of ['focus', 'blur', 'visibilitychange']) {
  const target = name === 'visibilitychange' ? document : window;
  target.addEventListener(name, () => trace.push({event: name, time: Date.now(), ...snapshot()}));
}
const channel = new BroadcastChannel('focus-probe');
navigator.serviceWorker?.addEventListener('message', event => {
  if (event.data.request) window.received = event.data.request;
  if (event.data.report) window.report = event.data.report;
});
if (location.pathname === '/studio') {
  window.name = 'independent-studio';
  channel.onmessage = event => {
    window.received = event.data.request;
    window.focus();
  };
  window.ready = true;
} else {
  const mode = new URL(location.href).searchParams.get('mode');
  (async () => {
    try {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise(resolve =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, {once: true}));
      window.workerReady = true;
    } catch (error) { window.workerError = String(error); }
  })();
  function askWorker() {
    window.activationAtRequest = snapshot().activation;
    try {
      navigator.serviceWorker.controller.postMessage({request: 'assignment-123'});
    } catch (error) { window.report = {error: {name: error.name, message: error.message}}; }
  }
  document.querySelector('button').onclick = () => {
    window.activationAtClick = snapshot().activation;
    if (mode === 'worker-immediate') askWorker();
    if (mode === 'worker-expired') setTimeout(askWorker, 6500);
    if (mode === 'broadcast') {
      channel.postMessage({request: 'assignment-123'});
      window.report = {sent: true};
    }
    if (mode === 'named') {
      const tab = window.open('', 'independent-studio');
      try { tab?.focus(); } catch (error) { window.report = {error: String(error)}; return; }
      window.report = {handle: Boolean(tab)};
    }
    if (mode === 'noop') window.report = {noop: true};
  };
  window.ready = true;
}
`;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/sw.js') {
    res.setHeader('Content-Type', 'application/javascript');
    res.end(worker);
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><meta charset="utf-8"><title>Focus experiment</title><button>Open Studio</button><script>' + shared + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const engine = process.env.BROWSER_ENGINE || 'chromium';
const headed = process.env.HEADED === '1';
const browsers = {chromium, firefox, webkit};
const results = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = page => page.evaluate(() => ({...window.snapshot(), received: window.received, trace: [...window.trace]}));
const options = {headless: !headed, ...(engine === 'chromium' ? {channel: 'chromium'} : {})};
let browser;
try {
  browser = await browsers[engine].launch(options);
  for (const mode of ['noop', 'worker-immediate', 'worker-expired', 'broadcast', 'named']) {
    for (let trial = 1; trial <= 3; trial++) {
      const context = await browser.newContext();
      const result = {mode, trial, browser: engine, version: browser.version(), headed};
      try {
        const studio = await context.newPage();
        await studio.goto(origin + '/studio');
        await studio.waitForFunction(() => window.ready);
        const launcher = await context.newPage();
        await launcher.goto(origin + '/launcher?mode=' + mode);
        await launcher.waitForFunction(() => window.ready);
        result.independent = await studio.evaluate(() => window.opener === null);
        // Positive calibration: automation may focus tabs ONLY before the experiment.
        await studio.bringToFront();
        await delay(250);
        result.calibrationStudio = await read(studio);
        await launcher.bringToFront();
        if (mode.startsWith('worker')) {
          await launcher.waitForFunction(() => window.workerReady || window.workerError, null, {timeout: 10000});
        }
        await delay(250);
        result.before = {studio: await read(studio), launcher: await read(launcher)};
        result.calibrated = result.calibrationStudio.focused && result.calibrationStudio.visible === 'visible'
          && !result.before.studio.focused && result.before.studio.visible === 'hidden'
          && result.before.launcher.focused && result.before.launcher.visible === 'visible';
        // Real browser input, not evaluate(), synthetic DOM events or bringToFront().
        await launcher.mouse.click(50, 18);
        await delay(mode === 'worker-expired' ? 8000 : 1200);
        result.after = {studio: await read(studio), launcher: await read(launcher)};
        result.request = await launcher.evaluate(() => ({
          report: window.report, activationAtClick: window.activationAtClick,
          activationAtRequest: window.activationAtRequest, workerError: window.workerError
        }));
        result.pageCount = context.pages().length;
        result.messageDelivered = result.after.studio.received === 'assignment-123';
        result.foregroundObserved = Boolean(result.after.studio.focused && result.after.studio.visible === 'visible'
          && !result.after.launcher.focused && result.after.launcher.visible === 'hidden');
        result.valid = Boolean(result.independent && result.calibrated
          && result.request.activationAtClick === true
          && (mode !== 'worker-expired' || result.request.activationAtRequest === false));
        result.outcome = !result.valid ? 'inconclusive' :
          result.foregroundObserved && result.pageCount === 2 ? 'foreground-reused' :
          result.pageCount > 2 ? 'duplicate-created' : 'not-foregrounded';
      } catch (error) {
        result.outcome = 'harness-error';
        result.error = String(error.stack || error);
      } finally {
        await context.close();
      }
      results.push(result);
      console.log(JSON.stringify(result));
    }
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await writeFile('focus-results.json', JSON.stringify(results, null, 2));
}
const summary = ['| Method | Trial | Valid | Message delivered | Foreground observed | Tabs | Outcome |',
  '|---|---:|---|---|---|---:|---|',
  ...results.map(r => [r.mode, r.trial, r.valid ?? false, r.messageDelivered ?? false, r.foregroundObserved ?? false, r.pageCount ?? '-', r.outcome].join(' | ')).map(s => '| ' + s + ' |')].join('\n');
await writeFile('focus-summary.md', '# ' + engine + ' / ' + (headed ? 'headed Xvfb' : 'headless') + '\n\n' + summary + '\n');
if (results.some(r => r.outcome === 'harness-error')) process.exitCode = 1;
