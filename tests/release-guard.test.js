import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, cp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import worker from '../cloudflare/personal-worker.js';
import {installReleaseGuard, refreshWithReleaseCheck, RELEASE_HEADER} from '../web/release-guard.js';
import {buildClassesOffline} from '../scripts/classes-offline-build.mjs';
import {createClassStore, createMemoryClassStorage} from '../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../web/classes-data/classes-adapter.js';

function makeEnv(overrides = {}) {
  return {
    LIFECYCLE_RELEASE_ID: 'release-v2',
    ASSETS: {
      async fetch(req) {
        const path = new URL(req.url).pathname;
        return new Response(`<html><body>${path}</body></html>`, {
          status: 200,
          headers: {'Content-Type': 'text/html; charset=utf-8'},
        });
      },
    },
    ...overrides,
  };
}

function makeFakeBrowser({releaseId = 'release-v1', onLine = true, visibilityState = 'visible', swRegistrations = []} = {}) {
  const listeners = new Map();
  const docListeners = new Map();
  const storageMap = new Map();
  const broadcasts = [];
  let reloadCount = 0;
  let bannerAppended = false;
  const fetchCalls = [];
  let fetchResponder = async () => new Response(JSON.stringify({release_id: releaseId}), {
    status: 200,
    headers: {'Content-Type': 'application/json', [RELEASE_HEADER]: releaseId},
  });

  const win = {
    location: {
      origin: 'https://app.clipresponse.test',
      reload() { reloadCount++; },
    },
    sessionStorage: {
      getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
    },
    async fetch(input, init) {
      fetchCalls.push({input, init});
      return fetchResponder(input, init);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    setInterval() { throw new Error('Release guard must not register a background polling timer.'); },
    clearInterval() {},
  };

  const elements = new Map();
  const doc = {
    visibilityState,
    body: {
      append(el) {
        if (el.id) elements.set(el.id, el);
        bannerAppended = true;
      },
    },
    getElementById: id => elements.get(id) || null,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        style: {},
        children: [],
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = v; },
        append(...kids) { this.children.push(...kids); },
        focus() {},
      };
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const swListeners = new Map();
  const nav = {
    onLine,
    serviceWorker: {
      controller: swRegistrations.length ? {} : null,
      async getRegistrations() { return swRegistrations; },
      addEventListener(type, fn) {
        if (!swListeners.has(type)) swListeners.set(type, new Set());
        swListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        swListeners.get(type)?.delete(fn);
      },
      emit(type) {
        for (const fn of [...(swListeners.get(type) || [])]) fn();
      },
    },
  };

  let activeChannel = null;
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      activeChannel = this;
    }
    postMessage(msg) { broadcasts.push(msg); }
    close() {}
  }

  return {
    win,
    doc,
    nav,
    storageMap,
    broadcasts,
    fetchCalls,
    FakeBroadcastChannel,
    setResponder(fn) { fetchResponder = fn; },
    getReloadCount: () => reloadCount,
    hasBanner: () => bannerAppended,
    getChannel: () => activeChannel,
    emitWindow(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    emitDoc(type, event = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) fn(event);
    },
  };
}

test('Worker /api/release returns release_id and X-ClipResponse-Release without D1 or auth', async () => {
  const env = makeEnv();
  const getRes = await worker.fetch(new Request('https://app.clipresponse.test/api/release'), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get(RELEASE_HEADER), 'release-v2');
  assert.equal(getRes.headers.get('Cache-Control'), 'no-store, max-age=0');
  const release=await getRes.json();
  assert.equal(release.release_id,'release-v2');
  assert.ok(Number.isSafeInteger(release.server_now)&&Math.abs(Date.now()-release.server_now)<10000);

  const headRes = await worker.fetch(new Request('https://app.clipresponse.test/api/release', {method: 'HEAD'}), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get(RELEASE_HEADER), 'release-v2');
  assert.equal(await headRes.text(), '');

  const postRes = await worker.fetch(new Request('https://app.clipresponse.test/api/release', {method: 'POST'}), env);
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get(RELEASE_HEADER), 'release-v2');
});

test('Worker attaches X-ClipResponse-Release to HTML and API responses and rejects stale mutating API requests with 426', async () => {
  const env = makeEnv();
  const htmlRes = await worker.fetch(new Request('https://app.clipresponse.test/studio'), env);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get(RELEASE_HEADER), 'release-v2');

  // Stale POST to /api/* is rejected with 426 CLIENT_UPDATE_REQUIRED.
  const stalePost = await worker.fetch(new Request('https://app.clipresponse.test/api/classes', {
    method: 'POST',
    headers: {[RELEASE_HEADER]: 'release-v1', 'Content-Type': 'application/json'},
    body: '{}',
  }), env);
  assert.equal(stalePost.status, 426);
  assert.equal(stalePost.headers.get(RELEASE_HEADER), 'release-v2');
  const staleBody = await stalePost.json();
  assert.equal(staleBody.error.code, 'CLIENT_UPDATE_REQUIRED');
  assert.equal(staleBody.release_id, 'release-v2');

  // Stale POST to /api/classes-data/* is also rejected with 426.
  const staleClasses = await worker.fetch(new Request('https://app.clipresponse.test/api/classes-data/teacher/classes/c1', {
    method: 'POST',
    headers: {[RELEASE_HEADER]: 'release-v1'},
  }), env);
  assert.equal(staleClasses.status, 426);
  assert.equal(staleClasses.headers.get(RELEASE_HEADER), 'release-v2');

  // Stale GET is NOT rejected with 426 (returns normal 503 due to missing DB, with the new release header).
  const staleGet = await worker.fetch(new Request('https://app.clipresponse.test/api/auth/status', {
    method: 'GET',
    headers: {[RELEASE_HEADER]: 'release-v1'},
  }), env);
  assert.notEqual(staleGet.status, 426);
  assert.equal(staleGet.headers.get(RELEASE_HEADER), 'release-v2');

  // Matching release header is not rejected with 426.
  const freshPost = await worker.fetch(new Request('https://app.clipresponse.test/api/classes', {
    method: 'POST',
    headers: {[RELEASE_HEADER]: 'release-v2'},
  }), env);
  assert.notEqual(freshPost.status, 426);

  // Logout is allowed even from a stale tab.
  const staleLogout = await worker.fetch(new Request('https://app.clipresponse.test/api/auth/logout', {
    method: 'POST',
    headers: {[RELEASE_HEADER]: 'release-v1'},
  }), env);
  assert.notEqual(staleLogout.status, 426);
});

test('Client release guard attaches release header on same-origin /api/* and reloads on mismatch or 426', async () => {
  const browser = makeFakeBrowser({releaseId: 'release-v1'});
  const guard = installReleaseGuard({
    window: browser.win,
    document: browser.doc,
    navigator: browser.nav,
    releaseId: 'release-v1',
    BroadcastChannelImpl: browser.FakeBroadcastChannel,
    retryDelayMs: 0,
  });

  // Initial startup check hit /api/release and matched release-v1.
  await new Promise(r => setTimeout(r, 10));
  assert.equal(browser.fetchCalls[0].input, '/api/release');
  assert.equal(browser.fetchCalls[0].init.cache, 'no-store');
  assert.equal(browser.getReloadCount(), 0);

  // Cross-origin fetch does not receive X-ClipResponse-Release.
  browser.fetchCalls.length = 0;
  await browser.win.fetch('https://other.example/api/data');
  assert.equal(new Headers(browser.fetchCalls[0].init?.headers).get(RELEASE_HEADER), null);

  // Same-origin /api/* fetch receives X-ClipResponse-Release; newer response header triggers reload + broadcast.
  browser.fetchCalls.length = 0;
  browser.setResponder(async () => new Response('{}', {
    status: 200,
    headers: {[RELEASE_HEADER]: 'release-v2'},
  }));
  await browser.win.fetch('/api/classes', {method: 'POST', body: '{}'});
  assert.equal(new Headers(browser.fetchCalls[0].init?.headers).get(RELEASE_HEADER), 'release-v1');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(browser.getReloadCount(), 1);
  assert.deepEqual(browser.broadcasts, [{type: 'release-changed', releaseId: 'release-v2'}]);
  guard.dispose();
});

test('Client release guard reloads on BroadcastChannel notification without re-broadcasting and activates waiting SW', async () => {
  const messages = [];
  let updated = false;
  const reg = {
    installing: null,
    waiting: {
      postMessage(msg) {
        messages.push(msg);
        browser.nav.serviceWorker.emit('controllerchange');
      },
    },
    async update() { updated = true; },
  };
  const browser = makeFakeBrowser({releaseId: 'release-v1', swRegistrations: [reg]});
  const guard = installReleaseGuard({
    window: browser.win,
    document: browser.doc,
    navigator: browser.nav,
    releaseId: 'release-v1',
    BroadcastChannelImpl: browser.FakeBroadcastChannel,
    retryDelayMs: 0,
  });
  await new Promise(r => setTimeout(r, 10));

  browser.getChannel().onmessage({data: {type: 'release-changed', releaseId: 'release-v2'}});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(updated, true);
  assert.deepEqual(messages, ['SKIP_WAITING']);
  assert.equal(browser.getReloadCount(), 1);
  assert.equal(browser.broadcasts.length, 0);
  guard.dispose();
});

test('Client release guard skips polling while offline, checks on reconnect, and stops reload loops with a banner', async () => {
  const browser = makeFakeBrowser({releaseId: 'release-v1', onLine: false});
  const guard = installReleaseGuard({
    window: browser.win,
    document: browser.doc,
    navigator: browser.nav,
    releaseId: 'release-v1',
    BroadcastChannelImpl: browser.FakeBroadcastChannel,
    retryDelayMs: 0,
  });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(browser.fetchCalls.length, 0);

  // Pre-seed loop guard at max attempts to verify fallback banner prevents infinite reload.
  browser.storageMap.set('clipresponse:release-reload', JSON.stringify({
    target: 'release-v2',
    count: 2,
    at: Date.now(),
  }));
  browser.nav.onLine = true;
  browser.setResponder(async () => new Response(JSON.stringify({release_id: 'release-v2'}), {
    status: 200,
    headers: {'Content-Type': 'application/json', [RELEASE_HEADER]: 'release-v2'},
  }));
  browser.emitWindow('online');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(browser.fetchCalls.length, 1);
  assert.equal(browser.getReloadCount(), 0);
  assert.equal(browser.hasBanner(), true);
  guard.dispose();
});

test('Classes offline SW handles SKIP_WAITING and caches release-guard.js + release-id.js', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'release-guard-sw-'));
  try {
    await cp('web', dir, {recursive: true});
    await mkdir(join(dir, 'shared'), {recursive: true});
    await cp('shared/classes-data', join(dir, 'shared/classes-data'), {recursive: true});
    const assets = await buildClassesOffline(dir);
    assert.ok(assets.includes('/release-guard.js'), 'Expected /release-guard.js in Classes offline assets');
    assert.ok(assets.includes('/release-id.js'), 'Expected /release-id.js in Classes offline assets');

    const source = await readFile(join(dir, 'classes-offline-sw.js'), 'utf8');
    const callbacks = new Map();
    let skipped = false;
    const self = {
      location: {origin: 'https://clipresponse-staging.michelle-boruah.workers.dev'},
      addEventListener: (name, fn) => callbacks.set(name, fn),
      async skipWaiting() { skipped = true; },
      clients: {async claim() {}, async get() { return null; }},
    };
    vm.runInNewContext(source, {self, caches: {}, Request: class {}, URL, fetch: async () => ({ok: true})});
    let pending;
    callbacks.get('message')({data: 'SKIP_WAITING', ports: [], waitUntil(p) { pending = p; }});
    await pending;
    assert.equal(skipped, true);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('All hosted web HTML pages include /release-guard.js', async () => {
  const pages = [
    'web/index.html',
    'web/cloud-portal.html',
    'web/classes.html',
    'web/library.html',
    'web/grant.html',
    'web/welcome.html',
    'web/class-invitation.html',
  ];
  for (const page of pages) {
    const html = await readFile(page, 'utf8');
    assert.ok(html.includes('<script type="module" src="/release-guard.js"></script>'), `${page} should load /release-guard.js`);
  }
});

test('Hosted Slide Recorder receives the shared startup guard and manual refresh controls use the shared preflight', async () => {
  const build = await readFile('scripts/build-cloudflare.mjs', 'utf8');
  assert.ok(build.includes("recorderHtml.replace('</head>',"));
  assert.ok(build.includes('src="/release-guard.js"'));
  const [teacher, student, studio, discussion] = await Promise.all([
    'web/classes-data/preview.js',
    'web/classes-data/student-classes-view.js',
    'web/app.js',
    'web/unit-discussion.js',
  ].map(path => readFile(path, 'utf8')));
  assert.ok(teacher.includes("refreshWithReleaseCheck(()=>adapter.refresh())"));
  assert.ok(student.includes("refreshWithReleaseCheck(()=>refreshAll())"));
  assert.match(studio, /bindClick\('studio-panel-refresh',[\s\S]*?await refreshWithReleaseCheck\(async\(\)=>\{\s*await refreshCloudWorkspace\(\)/);
  assert.ok(studio.includes("button('Refresh written responses',()=>void refreshWithReleaseCheck("));
  assert.ok(discussion.includes("onclick = () => void refreshWithReleaseCheck(refreshDiscussion)"));
  // The main panel calls this internal method after its own preflight; no duplicate check.
  assert.ok(discussion.includes("refresh:refreshDiscussion"));
});

test('Release guard sweeps stale pending localStorage payloads when browser release changes while keeping other keys', async () => {
  const localMap = new Map([
    ['clipresponse:active-release-id', 'release-v1'],
    ['clipresponse:pending-comment:u1:v1', JSON.stringify({commentId: 'c1', body: 'hi', release_id: 'release-v1'})],
    [JSON.stringify(['quiz-answer', 'u1', 'a1', 'r1', 'q1']), JSON.stringify({client_request_id: 'req1', answer: 'A', release_id: 'release-v1'})],
    ['still-browser-session', JSON.stringify({theme: 'dark'})],
  ]);
  const browser = makeFakeBrowser({releaseId: 'release-v2'});
  browser.win.localStorage = {
    get length() { return localMap.size; },
    key: i => [...localMap.keys()][i] ?? null,
    getItem: k => localMap.has(k) ? localMap.get(k) : null,
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: k => localMap.delete(k),
  };

  const guard = installReleaseGuard({
    window: browser.win,
    document: browser.doc,
    navigator: browser.nav,
    releaseId: 'release-v2',
    BroadcastChannelImpl: browser.FakeBroadcastChannel,
    retryDelayMs: 0,
  });
  await new Promise(r => setTimeout(r, 10));

  assert.equal(guard.didReleaseChange(), true);
  assert.equal(localMap.get('clipresponse:active-release-id'), 'release-v2');
  assert.equal(localMap.has('clipresponse:pending-comment:u1:v1'), false);
  assert.equal(localMap.has(JSON.stringify(['quiz-answer', 'u1', 'a1', 'r1', 'q1'])), false);
  assert.equal(localMap.get('still-browser-session'), JSON.stringify({theme: 'dark'}));
  guard.dispose();
});

test('Classes discards pending outbox from an older release and reprocesses local edits with the new code before sending', async () => {
  const namespace = {environment: 'test', origin: 'https://app.clipresponse.test', accountId: 't1', fixture: 'f1', schema: 's1'};
  const storage = createMemoryClassStorage();
  const store = createClassStore(namespace, {storage});
  const course = {id: 'class-1', title: 'ASL 101 (unsaved edit)', timezone: 'America/New_York', units: []};

  // Simulate release-v1 editing a class and freezing a pending outbox that never reached the server.
  await store.editClass('class-1', course);
  await store.freezeClassSave('class-1', async rec => ({
    class_id: rec.class_id,
    base_revision: rec.revision,
    save_id: 'old-save-v1',
    action: 'save',
    active: 1,
    teacher_bytes: new Uint8Array([1, 2, 3]),
    student_bytes: null,
  }), {releaseId: 'release-v1'});

  // Now reload into release-v2.
  const preparedCalls = [];
  const committedRequests = [];
  const gate = {
    active: false,
    async acquire() { this.active = true; return true; },
    release() { this.active = false; },
    snapshot() { return {active: this.active}; },
  };
  const adapter = createClassesAdapter({
    namespace,
    store,
    releaseId: 'release-v2',
    autosave: true,
    gate,
    online: () => true,
    prepareSave: async rec => {
      preparedCalls.push(rec.working.title);
      return {
        class_id: rec.class_id,
        base_revision: rec.revision,
        save_id: 'new-save-v2',
        action: 'save',
        active: 1,
        teacher_bytes: new Uint8Array([9, 8, 7]),
        student_bytes: null,
      };
    },
    transport: {
      async readRevisions() { return []; },
      async readClass() { return null; },
      async commitClass(req) {
        committedRequests.push(req);
        return {class_id: req.class_id, save_id: req.save_id, revision: req.base_revision + 1, active: 1, student_revision: 0};
      },
    },
  });

  await adapter.load();

  // Verify the stale v1 outbox was discarded, working edits were reprocessed by v2 prepareSave, and v2 bytes were sent.
  assert.deepEqual(preparedCalls, ['ASL 101 (unsaved edit)']);
  assert.equal(committedRequests.length, 1);
  assert.equal(committedRequests[0].save_id, 'new-save-v2');
  assert.deepEqual([...committedRequests[0].teacher_bytes], [9, 8, 7]);
  assert.equal(committedRequests[0].student_bytes, null);
  assert.equal(adapter.snapshot().dirty, false);
  assert.equal(adapter.snapshot().classStates['class-1'].revision, 1);
  adapter.close();
});



test('Explicit application refresh forces a release check and skips sync on a newer release', async () => {
  const browser = makeFakeBrowser();
  const guard = installReleaseGuard({
    window: browser.win, document: browser.doc, navigator: browser.nav,
    releaseId: 'release-v1', BroadcastChannelImpl: browser.FakeBroadcastChannel,
    retryDelayMs: 0, now: () => 100000,
  });
  await new Promise(r => setTimeout(r, 10));
  let syncs = 0;
  const refresh = () => { syncs++; };
  browser.fetchCalls.length = 0;
  await refreshWithReleaseCheck(refresh, guard);
  assert.equal(syncs, 1);
  assert.equal(browser.fetchCalls.length, 1);
  assert.equal(browser.fetchCalls[0].input, '/api/release');
  assert.equal(browser.fetchCalls[0].init.cache, 'no-store');
  browser.setResponder(async () => new Response('{}', {headers: {[RELEASE_HEADER]: 'release-v2'}}));
  await refreshWithReleaseCheck(refresh, guard);
  assert.equal(syncs, 1);
  assert.equal(guard.isReloading(), true);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(browser.getReloadCount(), 1);
  guard.dispose();
});

test('Explicit refresh preserves normal behavior offline and after a transient release check failure', async () => {
  const browser = makeFakeBrowser({onLine: false});
  const guard = installReleaseGuard({
    window: browser.win, document: browser.doc, navigator: browser.nav,
    releaseId: 'release-v1', BroadcastChannelImpl: browser.FakeBroadcastChannel,
  });
  let syncs = 0;
  await refreshWithReleaseCheck(() => { syncs++; }, guard);
  assert.equal(browser.fetchCalls.length, 0);
  browser.nav.onLine = true;
  browser.setResponder(async () => { throw Error('network unavailable'); });
  await refreshWithReleaseCheck(() => { syncs++; }, guard);
  assert.equal(syncs, 2);
  assert.equal(browser.getReloadCount(), 0);
  guard.dispose();
});
