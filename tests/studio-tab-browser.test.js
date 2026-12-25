import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {extname, resolve, sep} from 'node:path';
import {chromium} from 'playwright';

const ROOT = resolve(import.meta.dirname, '..');
const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function resolveExecutablePath() {
  const defaultExec = chromium.executablePath();
  if (defaultExec && existsSync(defaultExec)) return defaultExec;
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
}

function studioHtml() {
  return `<!doctype html><meta charset="utf-8"><title>Studio Fixture</title><body>
<h1 id="studio-state">booting</h1>
<script type="module">
import {runGuardedLifecycleApp} from '/lifecycle-app-gate.js';
import {claimStudioWindowName, listenForStudioTabRequests} from '/studio-tab.js';

window.__bootId = crypto.randomUUID();
window.__studioBusy = false;
window.__studioStarted = false;
window.__accountId = null;
window.__setBusy = value => { window.__studioBusy = Boolean(value); };

let currentSession = null;
let listener = null;
let currentRelease = null;
window.__releaseStudio = () => {
  listener?.close();
  currentRelease?.();
};

const result = await runGuardedLifecycleApp({
  pathname: location.pathname,
  initialize: async ({accountId, session, release}) => {
    currentSession = session;
    currentRelease = release;
    window.__accountId = accountId;
    claimStudioWindowName(window);
    listener = listenForStudioTabRequests({
      win: window,
      getAccountId: () => accountId,
      isActiveOwner: () => currentSession?.snapshot?.().active,
      canNavigate: () => !window.__studioBusy
    });
    window.__studioStarted = true;
    document.querySelector('#studio-state').textContent = 'started:' + accountId;
  }
});
window.__gateResult = result;
</script>
</body>`;
}

function launcherHtml(title = 'Launcher Fixture') {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><body>
<div id="account-menu-host" hidden></div>
<div id="status" data-error="0"></div>
<a id="open-lesson-1" href="/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1&edit=1&from=classes">Lesson 1</a>
<a id="open-lesson-1-variant" href="/studio?view=teaching&class=c1&unit=u1&unit_lesson=l1">Lesson 1 Variant</a>
<a id="open-lesson-2" href="/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l2&edit=1&from=classes">Lesson 2</a>
<a id="open-student-a1" href="/studio?view=participating&class=c1&unit=u1&assignment=a1&from=classes">Student Assignment 1</a>
<a id="back-to-studio" href="/studio">Back to Studio</a>
<a id="brand-link" href="/">VisiblyEd</a>
<script type="module">
import {getAccountStatus} from '/submission-settings.js';
import {mountAccountMenu} from '/account-menu.js';
import {bindStudioLink, openStudioTab} from '/studio-tab.js';

const {user} = await getAccountStatus();
const accountId = user?.id || null;
window.__accountId = accountId;
window.__statusEvents = [];

const statusEl = document.querySelector('#status');
const onStatus = (message, info = {}) => {
  statusEl.textContent = message || '';
  statusEl.dataset.error = info?.isError ? '1' : '0';
  window.__statusEvents.push({message, ...info});
};

const menu = mountAccountMenu(document.querySelector('#account-menu-host'), {
  onStatus,
  getAccountId: () => accountId
});
menu.setUser(user, {teacher: user.studio_view === 'teaching'});

bindStudioLink(document.querySelector('#open-lesson-1'), {preserveTarget: false, allowSameTabFallback: false, accountId, onStatus});
bindStudioLink(document.querySelector('#open-lesson-1-variant'), {preserveTarget: false, allowSameTabFallback: false, accountId, onStatus});
bindStudioLink(document.querySelector('#open-lesson-2'), {preserveTarget: false, allowSameTabFallback: false, accountId, onStatus});
bindStudioLink(document.querySelector('#open-student-a1'), {preserveTarget: false, allowSameTabFallback: false, accountId, onStatus});
bindStudioLink(document.querySelector('#back-to-studio'), {preserveTarget: true, allowSameTabFallback: false, accountId, onStatus});
bindStudioLink(document.querySelector('#brand-link'), {url: '/studio', preserveTarget: true, allowSameTabFallback: false, accountId, onStatus});

window.__openUrl = (url, opts = {}) => openStudioTab(url, {accountId, onStatus, ...opts});
window.__launcherReady = true;
</script>
</body>`;
}

async function startFixtureServer(t) {
  const modeUpdates = [];
  const state = {
    studioView: 'teaching',
    modeUpdates
  };

  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      const path = reqUrl.pathname;
      res.setHeader('Cache-Control', 'no-store');

      if (path === '/api/auth/status') {
        const cookieMatch = /(?:^|;\s*)test_account=([^;]+)/.exec(req.headers.cookie || '');
        let accountId = cookieMatch ? decodeURIComponent(cookieMatch[1]) : (reqUrl.searchParams.get('as') || '');
        if (!accountId && req.headers.referer) {
          try {
            accountId = new URL(req.headers.referer).searchParams.get('as') || '';
          } catch { /* Ignore malformed referrers in the synthetic auth server. */ }
        }
        accountId = accountId || 'account-1';
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({
          user: {
            id: accountId,
            display_name: 'Teacher ' + accountId,
            email: `${accountId}@example.test`,
            studio_view: state.studioView,
            role: 'teacher'
          }
        }));
      }

      if (path === '/api/lifecycle/capabilities') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({
          protocol_version: 2,
          writes_available: true,
          required_capabilities: {
            manifest_sha256: true,
            persistent_uploads: true,
            single_active_tab: true
          },
          lifecycle_mode: 'preview'
        }));
      }

      if (path === '/api/lms/studio-view' && req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        state.studioView = body.view || state.studioView;
        state.modeUpdates.push(body);
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ok: true, view: state.studioView}));
      }

      if (path === '/studio' || path === '/student' || path === '/index.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(studioHtml());
      }

      if (path === '/classes' || path === '/library' || path === '/invite' || path === '/grant') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(launcherHtml(path.slice(1)));
      }

      const target = resolve(ROOT, path.startsWith('/shared/') ? '.' + path : 'web' + path);
      if (!target.startsWith(ROOT + sep)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const ext = extname(target).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      return res.end(await readFile(target));
    } catch {
      res.writeHead(404).end('Not found');
    }
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => {
    server.close(resolveClose);
    server.closeAllConnections();
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {origin, state};
}

async function launchChromium(t) {
  const executablePath = resolveExecutablePath();
  const browser = await launchBrowser(chromium, executablePath ? {executablePath} : {});
  t.after(() => browser.close());
  return browser;
}

test('Chromium single-tab coordination handles cold launch, reuse, refresh handoff, busy guard, mode preflight, duplicate block/recovery, and account isolation', {timeout: 90000}, async t => {
  const {origin, state} = await startFixtureServer(t);
  const browser = await launchChromium(t);
  const context = await browser.newContext();
  t.after(() => context.close());

  const pageErrors = [];
  const attachErrorCheck = page => {
    page.on('pageerror', err => pageErrors.push(err.message));
  };

  // 1. Cold launch from /classes opens ONE named Studio tab holding Web Lock and claiming window.name.
  const classesPage = await context.newPage();
  attachErrorCheck(classesPage);
  await classesPage.goto(`${origin}/classes`);
  await classesPage.waitForFunction(() => window.__launcherReady === true);

  const [studioPage] = await Promise.all([
    context.waitForEvent('page'),
    classesPage.click('#open-lesson-1')
  ]);
  attachErrorCheck(studioPage);
  await studioPage.waitForFunction(() => window.__studioStarted === true);
  assert.equal(context.pages().length, 2);
  assert.equal(await studioPage.evaluate(() => window.name), 'clipresponse-studio');
  assert.equal(
    await studioPage.evaluate(() => new URL(location.href).searchParams.get('unit_lesson')),
    'l1'
  );
  const initialBootId = await studioPage.evaluate(() => window.__bootId);

  // 2. Same-target launch (with transient params / variant omission of tab) does NOT reload Studio.
  await classesPage.bringToFront();
  await classesPage.click('#open-lesson-1-variant');
  await classesPage.waitForTimeout(150);
  assert.equal(context.pages().length, 2);
  assert.equal(await studioPage.evaluate(() => window.__bootId), initialBootId);

  // 3. Different-target launch navigates the existing single Studio tab without spawning a second Studio.
  await classesPage.click('#open-lesson-2');
  await studioPage.waitForFunction(
    prev => new URL(location.href).searchParams.get('unit_lesson') === 'l2' && window.__studioStarted === true && window.__bootId !== prev,
    initialBootId
  );
  assert.equal(context.pages().length, 2);
  const lesson2BootId = await studioPage.evaluate(() => window.__bootId);

  // 4. Generic Return to Studio (back-to-studio / brand link with preserveTarget: true) preserves current target without reload.
  await classesPage.bringToFront();
  await classesPage.click('#back-to-studio');
  await classesPage.waitForTimeout(150);
  assert.equal(await studioPage.evaluate(() => window.__bootId), lesson2BootId);
  assert.equal(
    await studioPage.evaluate(() => new URL(location.href).searchParams.get('unit_lesson')),
    'l2'
  );

  // 5. Refreshed /classes and separate /library tab hand off over real BroadcastChannel (cached window reference cleared).
  await classesPage.reload();
  await classesPage.waitForFunction(() => window.__launcherReady === true);
  const libraryPage = await context.newPage();
  attachErrorCheck(libraryPage);
  await libraryPage.goto(`${origin}/library`);
  await libraryPage.waitForFunction(() => window.__launcherReady === true);

  await libraryPage.click('#open-student-a1');
  await studioPage.waitForFunction(
    prev => new URL(location.href).searchParams.get('assignment') === 'a1' && window.__studioStarted === true && window.__bootId !== prev,
    lesson2BootId
  );
  assert.equal(context.pages().length, 3);
  const studentBootId = await studioPage.evaluate(() => window.__bootId);

  // Also test classesPage after reload triggering brand link (preserves student assignment without reload).
  await classesPage.bringToFront();
  await classesPage.click('#brand-link');
  await classesPage.waitForTimeout(150);
  assert.equal(await studioPage.evaluate(() => window.__bootId), studentBootId);

  // 6. Busy Studio blocks navigation AND blocks persistAccountMode BEFORE PUT /api/lms/studio-view.
  await studioPage.evaluate(() => window.__setBusy(true));
  await classesPage.bringToFront();
  const modeUpdatesBeforeBusy = state.modeUpdates.length;
  await classesPage.click('#open-lesson-1');
  await classesPage.waitForFunction(() => document.querySelector('#status').textContent.includes('unsaved work'));
  assert.equal(
    await studioPage.evaluate(() => new URL(location.href).searchParams.get('assignment')),
    'a1'
  );
  assert.equal(await studioPage.evaluate(() => window.__bootId), studentBootId);

  // Attempt account-menu mode switch while Studio is busy -> no PUT request sent.
  const eventsBeforeModeBlock = await classesPage.evaluate(() => window.__statusEvents.length);
  await classesPage.click('.account-menu summary');
  await classesPage.locator('.account-menu-panel').getByTestId('switch-account-role').click();
  await classesPage.waitForFunction(count => window.__statusEvents.length > count, eventsBeforeModeBlock);
  assert.equal(await classesPage.evaluate(() => window.__statusEvents.at(-1)?.isError), true);
  assert.equal(state.modeUpdates.length, modeUpdatesBeforeBusy, 'busy Studio must prevent PUT /api/lms/studio-view');

  // 7. Clear busy flag -> account-menu mode switch succeeds, mutates preference, and navigates existing Studio tab.
  await studioPage.evaluate(() => window.__setBusy(false));
  await classesPage.click('.account-menu summary');
  await classesPage.locator('.account-menu-panel').getByTestId('switch-account-role').click();
  await studioPage.waitForFunction(
    prev => new URL(location.href).searchParams.get('view') === 'participating' && window.__studioStarted === true && window.__bootId !== prev,
    studentBootId
  );
  assert.equal(state.modeUpdates.length, modeUpdatesBeforeBusy + 1);
  assert.equal(state.modeUpdates.at(-1).view, 'participating');
  assert.equal(context.pages().length, 3);
  const participatingBootId = await studioPage.evaluate(() => window.__bootId);

  // 8. Cross-account isolation: account-1 lock/channel does not answer account-2, and a separate account-2 session is isolated.
  const crossAccountProbe = await classesPage.evaluate(async () => {
    const {hasActiveStudioLock} = await import('/studio-tab.js');
    const lock1 = await hasActiveStudioLock({accountId: 'account-1'});
    const lock2 = await hasActiveStudioLock({accountId: 'account-2'});
    const ack = await new Promise(resolve => {
      const ch = new BroadcastChannel('clipresponse:studio-tab:v1');
      const reqId = 'cross-account-probe';
      ch.onmessage = event => {
        if (event.data?.type === 'studio-open-ack' && event.data?.requestId === reqId) {
          ch.close();
          resolve(event.data);
        }
      };
      ch.postMessage({
        type: 'studio-open-request',
        requestId: reqId,
        url: '/studio?view=teaching',
        accountId: 'account-2',
        preserveTarget: false
      });
      setTimeout(() => {
        ch.close();
        resolve(null);
      }, 150);
    });
    return {lock1, lock2, ack};
  });
  assert.deepEqual(crossAccountProbe, {lock1: true, lock2: false, ack: null});
  assert.equal(await studioPage.evaluate(() => window.__bootId), participatingBootId);

  const otherContext = await browser.newContext();
  try {
    await otherContext.addCookies([{name: 'test_account', value: 'account-2', url: origin}]);
    const otherAccountPage = await otherContext.newPage();
    attachErrorCheck(otherAccountPage);
    await otherAccountPage.goto(`${origin}/classes`);
    await otherAccountPage.waitForFunction(() => window.__launcherReady === true);
    const [otherStudio] = await Promise.all([
      otherContext.waitForEvent('page'),
      otherAccountPage.click('#open-lesson-1')
    ]);
    attachErrorCheck(otherStudio);
    await otherStudio.waitForFunction(() => window.__studioStarted === true);
    assert.equal(await otherStudio.evaluate(() => window.__accountId), 'account-2');
    assert.equal(await studioPage.evaluate(() => window.__accountId), 'account-1');
    assert.equal(await studioPage.evaluate(() => window.__bootId), participatingBootId);
  } finally {
    await otherContext.close();
  }

  // 9. Duplicate direct-open /studio tab is blocked, never initializes or claims STUDIO_TAB_NAME, and recovers via Retry once owner closes.
  const duplicateStudio = await context.newPage();
  attachErrorCheck(duplicateStudio);
  await duplicateStudio.goto(`${origin}/studio?view=teaching`);
  await duplicateStudio.waitForFunction(() => window.__gateResult === 'blocked');
  assert.equal(await duplicateStudio.evaluate(() => window.__studioStarted), false);
  assert.notEqual(await duplicateStudio.evaluate(() => window.name), 'clipresponse-studio');
  const blockedText = await duplicateStudio.locator('.clipresponse-single-tab-notice').textContent();
  assert.match(blockedText, /already open in another tab/i);

  // Close the active owner -> click Retry on blocked duplicate -> duplicate takes ownership cleanly.
  await studioPage.close();
  // Closing the page and releasing its browser-managed lock are separate events.
  // Retry is intentionally one-shot, so wait for the old owner to relinquish it.
  await duplicateStudio.waitForFunction(async () => {
    const {held} = await navigator.locks.query();
    return !held.some(lock => lock.name === 'clipresponse:active-app:v1:account-1');
  });
  await duplicateStudio.locator('.clipresponse-single-tab-notice').getByTestId('retry-session-lock').click();
  await duplicateStudio.waitForFunction(() => window.__studioStarted === true);
  assert.equal(await duplicateStudio.evaluate(() => window.name), 'clipresponse-studio');

  await duplicateStudio.close();
  await libraryPage.close();
  await classesPage.close();
  assert.deepEqual(pageErrors, []);
});

test('Chromium simultaneous cold launches from two independent tabs open only one active Studio tab', {timeout: 60000}, async t => {
  const {origin} = await startFixtureServer(t);
  const browser = await launchChromium(t);
  const context = await browser.newContext();
  t.after(() => context.close());

  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto(`${origin}/classes`);
  await tabB.goto(`${origin}/library`);
  await tabA.waitForFunction(() => window.__launcherReady === true);
  await tabB.waitForFunction(() => window.__launcherReady === true);

  // Race two independent cold launches from separate tabs.
  const [studioPage] = await Promise.all([
    context.waitForEvent('page'),
    tabA.click('#open-lesson-1'),
    tabB.click('#open-lesson-2')
  ]);

  await studioPage.waitForFunction(() => window.__studioStarted === true);
  await tabA.waitForTimeout(400);
  const studioPages = context.pages().filter(page => page !== tabA && page !== tabB);
  assert.equal(studioPages.length, 1, 'simultaneous cold launches must create only one Studio tab');
  assert.equal(context.pages().length, 3);
  assert.equal(await studioPage.evaluate(() => window.name), 'clipresponse-studio');

  await studioPage.close();
  await tabA.close();
  await tabB.close();
});
