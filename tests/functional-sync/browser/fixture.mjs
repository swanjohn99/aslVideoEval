import {acquire, bounded, cleanup} from '../../../scripts/offline-lifecycle.mjs';
import {launchBrowser} from '../../../scripts/browser-launch.cjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export async function browserFixture(t, engine = chromium) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (path === '/fixture') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!doctype html><html lang="en"><title>Synchronization fixture</title><body><main>Isolated synchronization fixture</main></body></html>');
    }
    const base = resolve(root, path.startsWith('/shared/') ? 'shared' : 'web');
    const file = resolve(base, path.startsWith('/shared/') ? path.slice(8) : path.slice(1));
    if (relative(base, file).startsWith('..') || !/\.js$/.test(file)) {res.writeHead(404); return res.end();}
    try {res.setHeader('Content-Type', 'application/javascript'); res.end(await readFile(file));}
    catch {res.writeHead(404); res.end();}
  });
  let browser, context;
  t.after(() => cleanup([
    ['close context', () => context?.close()],
    ['close browser', () => browser?.close(), 30000],
    ['close HTTP server', () => new Promise((done, reject) => {
      if (!server.listening) return done();
      server.close(error => error ? reject(error) : done());
      server.closeAllConnections();
    })]
  ]));
  await bounded('listen on loopback', () => new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  }));
  const installed = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = engine === chromium && !existsSync(chromium.executablePath()) && process.platform === 'win32' && existsSync(installed) ? installed : undefined;
  browser = await acquire('launch browser', () => launchBrowser(engine, executablePath ? {executablePath} : {}), 45000);
  context = await acquire('create context', () => browser.newContext());
  const page = await acquire('open page', () => context.newPage());
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/fixture');
  return {page, context, origin};
}

export async function installClassStore(page, accountId, fault = null) {
  await page.evaluate(async ({accountId, fault}) => {
    const {createIndexedClassStorage, createClassStore} = await import('/classes-data/workspace-store.js');
    const {createClassBlobController} = await import('/classes-data/class-blob-controller.js');
    const {encodeClass} = await import('/classes-data/workspace-compression-worker.js');
    const namespace = {environment: 'functional-sync-browser', origin: location.origin, accountId, fixture: 'durable-recovery', schema: 3};
    const backing = createIndexedClassStorage(namespace);
    let fail = fault;
    const storage = {...backing, updateClass(id, change) {
      return backing.updateClass(id, current => {
        const before = structuredClone(current), next = change(current);
        if (fail === 'freeze' && !before?.outbox && next?.outbox) {
          fail = null;
          throw new DOMException('Injected IndexedDB transaction abort', 'AbortError');
        }
        return next;
      });
    }};
    const store = createClassStore(namespace, {storage});
    const pack = request => ({...request, teacher_bytes: Array.from(request.teacher_bytes), student_bytes: request.student_bytes === null ? null : Array.from(request.student_bytes)});
    const controller = createClassBlobController({namespace, classStore: store, online: () => true,
      prepareSave: async record => ({class_id: record.class_id, base_revision: record.revision, save_id: crypto.randomUUID(), action: 'save', ...await encodeClass(record.working)}),
      transport: {commitClass: async request => {
        const result = await globalThis.remoteCommit(pack(request));
        if (result.lost) throw Error('Accepted response was lost');
        return result;
      }}
    });
    globalThis.syncFixture = {store, controller, pack};
  }, {accountId, fault});
}

export async function seedDraft(page, title = 'Private draft A') {
  await page.evaluate(async title => {
    const course = {id: 'c', title: 'Accepted original', publication_state: 'draft', starts_at: null,
      ends_at: null, revision: 1, timezone: 'UTC', deadline_time: '23:59', tags: [], favorite: false, units: []};
    await globalThis.syncFixture.store.installCleanClass('c', course, {revision: 1});
    await globalThis.syncFixture.store.editClass('c', {...course, title});
  }, title);
}
export async function record(page) {
  return page.evaluate(async () => (await globalThis.syncFixture.store.hydrate()).classes.c || null);
}
