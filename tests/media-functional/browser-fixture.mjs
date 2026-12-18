import {launchBrowser} from '../../scripts/browser-launch.cjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, extname, sep} from 'node:path';
import {chromium} from 'playwright';

export async function mediaBrowser(t, options = {}) {
  const root = resolve(import.meta.dirname, '../../web');
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path === '/fixture') {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><html lang="en"><head><title>Media lifecycle</title></head><body><h1>Media lifecycle</h1></body></html>');
        return;
      }
      const filename = resolve(root, '.' + path);
      if (!filename.startsWith(root + sep)) {response.writeHead(404).end(); return;}
      response.setHeader('content-type', ['.js', '.mjs'].includes(extname(filename)) ? 'text/javascript' : 'application/octet-stream');
      response.end(await readFile(filename));
    } catch {response.writeHead(404).end();}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // Register a single cleanup in dependency order. Closing the HTTP server
  // before Chromium can deadlock while a page has active connections.
  let browser, context;
  t.after(async () => {
    try {await context?.close();}
    finally {
      try {await browser?.close();}
      finally {await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});}
    }
  });
  const systemChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = !existsSync(chromium.executablePath()) && process.platform === 'win32' && existsSync(systemChrome) ? systemChrome : undefined;
  browser = await launchBrowser(chromium, {args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], ...(executablePath ? {executablePath} : {})});
  context = await browser.newContext({permissions: ['camera', 'microphone'], viewport: {width: 1200, height: 900}});
  await context.addInitScript(({failFirstCamera, holdCamera}) => {
    const probe = window.mediaProbe = {streams: [], recorders: [], requests: [], urls: new Set(), created: [], revoked: [], intervals: new Set(), unload: new Set(), errors: [], closed: 0, submitted: [], failFirstCamera, holdCamera};
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.requests.push(constraints);
      if (probe.holdCamera) await new Promise(resolve => {probe.releaseCamera = resolve;});
      if (probe.failFirstCamera && probe.requests.length === 1) throw new DOMException('Simulated permission denial', 'NotAllowedError');
      const stream = await getUserMedia(constraints);
      probe.streams.push(stream);
      return stream;
    };
    const NativeRecorder = window.MediaRecorder;
    window.MediaRecorder = class extends NativeRecorder {
      constructor(...args) {
        super(...args); probe.recorders.push(this); this.fixtureChunks = 0;
        this.addEventListener('dataavailable', event => {if (event.data.size) this.fixtureChunks++;});
      }
    };
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {const url = create(blob); probe.urls.add(url); probe.created.push(url); return url;};
    URL.revokeObjectURL = url => {probe.urls.delete(url); probe.revoked.push(url); return revoke(url);};
    const interval = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
    window.setInterval = (...args) => {const id = interval(...args); probe.intervals.add(id); return id;};
    window.clearInterval = id => {probe.intervals.delete(id); return clear(id);};
    const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, callback, ...args) => {if (type === 'beforeunload') probe.unload.add(callback); return add(type, callback, ...args);};
    window.removeEventListener = (type, callback, ...args) => {if (type === 'beforeunload') probe.unload.delete(callback); return remove(type, callback, ...args);};
  }, options);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('dialog', dialog => dialog.accept());
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/fixture');
  return {page, context, pageErrors};
}

// Generated at test time; no camera, fixture video download or stored binary.
export async function syntheticClip() {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
  const context = canvas.getContext('2d'), stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
  const chunks = [];
  let frame = 0, animation;
  const paint = () => {context.fillStyle = frame++ % 2 ? '#0055aa' : '#ffcc00'; context.fillRect(0, 0, 320, 240); animation = requestAnimationFrame(paint);};
  const complete = new Promise((resolve, reject) => {
    recorder.onerror = event => reject(event.error);
    recorder.ondataavailable = event => {if (event.data.size) chunks.push(event.data); if (chunks.length === 5 && recorder.state === 'recording') recorder.stop();};
    recorder.onstop = () => resolve(new Blob(chunks, {type: recorder.mimeType}));
  });
  try {paint(); recorder.start(100); window.mediaProbe.clip = await complete;}
  finally {if (recorder.state !== 'inactive') recorder.stop(); cancelAnimationFrame(animation); stream.getTracks().forEach(track => track.stop());}
  return {bytes: window.mediaProbe.clip.size, fixtureTracks: stream.getTracks().map(track => track.readyState)};
}
