import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

async function localhostPage(t, getResource) {
  const errors = [];
  const server = createServer(async (request, response) => {
    try {
      const {pathname} = new URL(request.url, 'http://127.0.0.1');
      const resource = request.method === 'GET' && await getResource(pathname);
      if (!resource) {
        errors.push('Unexpected request: ' + request.method + ' ' + pathname);
        response.writeHead(404).end();
        return;
      }
      const {body, type, headers} = resource;
      response.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store', ...headers}).end(body);
    } catch (error) {
      errors.push(request.url + ': ' + error.message);
      response.writeHead(500).end();
    }
  });

  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (server.listening) {
        await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
      }
    }
    assert.deepEqual(errors, [], 'Unexpected fixture requests or browser errors');
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await launchBrowser(chromium);
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:' + server.address().port,
    viewport: {width: 1440, height: 1000},
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(request.url() + ': ' + request.failure()?.errorText));
  return page;
}

const javascript = 'text/javascript; charset=utf-8';
const webRoot = fileURLToPath(new URL('../../web', import.meta.url));
const sharedRoot = fileURLToPath(new URL('../../shared', import.meta.url));
const assetTypes = new Map([
  ['.js', javascript], ['.mjs', javascript], ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.woff2', 'font/woff2'],
]);
const bootScripts = ['/release-guard.js', '/classes-data/preview.js'];
const dialogTemplates = [
  'classes-node-editor-template', 'student-access-dialog-template',
  'collection-tag-picker-template', 'class-library-browser-template',
];

export async function classesDialogPage(t) {
  const html = await readFile(resolve(webRoot, 'classes.html'), 'utf8');
  // The tests mount the production controllers directly with controlled writes.
  const scripts = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)];
  assert.deepEqual(scripts.map(match => match[1]), bootScripts, 'Review changes to Classes boot scripts');
  const document = html.replace(/<script type="module" src="[^"]+"><\/script>/g, '');
  assert.doesNotMatch(document, /<script\b/i);

  const page = await localhostPage(t, async pathname => {
    if (pathname === '/classes') {
      return {
        body: document, type: 'text/html; charset=utf-8',
        headers: {'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:"},
      };
    }
    const shared = pathname.startsWith('/shared/');
    const root = shared ? sharedRoot : webRoot;
    const file = resolve(root, decodeURIComponent(pathname.slice(shared ? '/shared/'.length : 1)));
    const type = assetTypes.get(extname(file));
    if (type && file.startsWith(root + sep)) return {body: await readFile(file), type};
  });

  const response = await page.goto('/classes');
  assert.equal(response?.status(), 200);
  const readiness = await page.evaluate(ids => ({
    missingTemplates: ids.filter(id => !(document.getElementById(id) instanceof HTMLTemplateElement)),
    missingStyles: [...document.querySelectorAll('link[rel=stylesheet]')]
      .filter(link => !link.sheet).map(link => link.getAttribute('href')),
  }), dialogTemplates);
  assert.deepEqual(readiness, {missingTemplates: [], missingStyles: []}, 'Classes dialog fixture assets');
  return page;
}

const mediaModules = new Map([
  ['/browser-media-store.js', new URL('../../web/browser-media-store.js', import.meta.url)],
  ['/shared/media-fingerprint.js', new URL('../../shared/media-fingerprint.js', import.meta.url)],
]);

export function storagePage(t, {mediaStore = false} = {}) {
  return localhostPage(t, async pathname => {
    if (pathname === '/runtime-config.js') return {body: '// Local storage test origin.\n', type: javascript};
    const module = mediaStore && mediaModules.get(pathname);
    if (module) return {body: await readFile(module), type: javascript};
  });
}
