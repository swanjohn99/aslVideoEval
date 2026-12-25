import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function startHelpServer(t) {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (pathname === '/opener') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Opener</title></head><body>
        <div id="account-menu-host"></div>
        <textarea id="unsaved-draft"></textarea>
        <a data-testid="contextual-help-link" href="/help?role=student#working-offline--pending-uploads" target="_blank" rel="noopener">Offline &amp; sync help</a>
        <script type="module">
          import {mountAccountMenu} from '/account-menu.js';
          const menu = mountAccountMenu(document.getElementById('account-menu-host'));
          menu.setUser({display_name: 'Pat Teacher', email: 'pat@example.com', role: 'teacher'}, {teacher: true});
        </script>
      </body></html>`);
    }
    const mapped = pathname === '/help' ? '/help.html' : pathname;
    const base = resolve(root, mapped.startsWith('/shared/') ? 'shared' : 'web');
    const file = resolve(base, mapped.startsWith('/shared/') ? mapped.slice(8) : mapped.slice(1));
    if (relative(base, file).startsWith('..')) {
      res.writeHead(404);
      return res.end();
    }
    try {
      const body = await readFile(file);
      res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise(resolveListen => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise(done => {server.close(done); server.closeAllConnections();}));
      resolveListen('http://127.0.0.1:' + server.address().port);
    });
  });
}

test('Account menu opens offline-capable Help Center in a new tab without losing unsaved work', {timeout: 120000}, async t => {
  const origin = await startHelpServer(t);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(origin + '/opener');
  await page.locator('#unsaved-draft').fill('Unsaved ASL feedback draft');
  await page.locator('#account-menu-host summary').click();

  const helpButton = page.getByTestId('account-help');
  assert.equal(
    await helpButton.count(),
    1,
    'RED-GREEN: Account menu exposes Help & Documentation and opens offline-capable Help Center in a new tab'
  );

  const [helpTab] = await Promise.all([
    context.waitForEvent('page'),
    helpButton.click()
  ]);
  await helpTab.waitForLoadState('domcontentloaded');
  assert.equal(new URL(helpTab.url()).pathname, '/help');
  assert.equal(new URL(helpTab.url()).searchParams.get('role'), 'teacher');
  await helpTab.getByTestId('help-article-title').waitFor();
  assert.equal(await page.locator('#unsaved-draft').inputValue(), 'Unsaved ASL feedback draft');

  // Wait for /help-scoped service worker registration to activate and cache help assets.
  await helpTab.evaluate(async () => {
    if (!navigator.serviceWorker) return;
    const reg = await navigator.serviceWorker.getRegistration('/help');
    if (reg?.installing) {
      await new Promise(done => reg.installing.addEventListener('statechange', () => {
        if (reg.installing?.state === 'activated' || reg.active) done();
      }));
    }
    await navigator.serviceWorker.ready;
  });

  // Close the online tab, go completely offline, and open a contextual deep-link in a new tab.
  await helpTab.close();
  await context.setOffline(true);

  const [offlineTab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByTestId('contextual-help-link').click()
  ]);
  await offlineTab.waitForLoadState('domcontentloaded');
  await offlineTab.getByTestId('help-article-title').waitFor();
  assert.match(await offlineTab.getByTestId('help-article-title').textContent(), /Working offline/i);
  assert.equal(await offlineTab.locator('#pending-uploads').count(), 1);

  // Student role filter excludes teacher-only articles such as Workspace save and discard.
  const navText = await offlineTab.getByTestId('help-nav').textContent();
  assert.doesNotMatch(navText || '', /Workspace save and discard/i);

  // Search filters articles and Close button exists.
  await offlineTab.getByTestId('help-search').fill('pending uploads');
  assert.match(await offlineTab.getByTestId('help-nav').textContent() || '', /Working offline/i);
  assert.equal(await offlineTab.getByTestId('help-close').isVisible(), true);
  assert.equal(await page.locator('#unsaved-draft').inputValue(), 'Unsaved ASL feedback draft');
});
