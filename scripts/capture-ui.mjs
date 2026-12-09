// Non-destructive staging UI screenshot helper for visual inspection and brainstorming.
// Authenticates via the staging-only POST /api/auth/test-session endpoint, captures
// a screenshot of the requested route, and signs out cleanly.
import {existsSync} from 'node:fs';
import {mkdir, readFile, stat} from 'node:fs/promises';
import {dirname, extname, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright';

const DEFAULT_ORIGIN = 'https://clipresponse-staging.michelle-boruah.workers.dev';
const WEB_ROOT = resolve(import.meta.dirname, '../web');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const ROUTE_HTML_MAP = {
  '/classes2': '/classes2.html',
  '/classes2/': '/classes2.html',
  '/studio': '/index.html',
};

function printHelp() {
  console.log(`Usage: node scripts/capture-ui.mjs [options]

Options:
  --path <path|url>       Staging path or full URL (default: /studio?view=teaching)
  --out <file.png>        Output PNG path (default: test-results/ui-capture.png)
  --viewport <WxH>        Viewport size (default: 1440x900)
  --mobile                Shorthand for --viewport 390x844
  --no-full-page          Capture viewport only instead of full page
  --wait-for <selector>   Wait for CSS selector to be visible before capture
  --wait-ms <ms>          Extra settle wait in ms after load (default: 1000)
  --click <selector>      Click CSS selector before capture (repeatable)
  --local-web             Serve matching local web/ files over staging APIs
  --help                  Show this help

Environment:
  STAGING_TEST_AUTH_SECRET  Required Bearer secret for /api/auth/test-session
`);
}

function parseViewport(raw) {
  const match = /^(\d+)x(\d+)$/i.exec(String(raw || '').trim());
  if (!match) throw new Error(`Invalid --viewport value "${raw}". Expected WxH (e.g. 1440x900).`);
  return {width: Number(match[1]), height: Number(match[2])};
}

function resolveTarget(rawPath) {
  const input = String(rawPath || '/studio?view=teaching').trim();
  const url = /^https?:\/\//i.test(input) ? new URL(input) : new URL(input.startsWith('/') ? input : '/' + input, DEFAULT_ORIGIN);
  if (url.origin !== DEFAULT_ORIGIN) {
    throw new Error(`Refusing to authenticate against unexpected origin: ${url.origin} (expected ${DEFAULT_ORIGIN})`);
  }
  if (url.pathname === '/classes' || url.pathname === '/classes/') url.pathname = '/classes2';
  return url;
}

function resolveExecutablePath() {
  const candidates = process.platform === 'win32'
    ? ['C:/Program Files/Google/Chrome/Application/chrome.exe']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(candidate => existsSync(candidate));
}

async function resolveLocalWebFile(pathname) {
  const mapped = ROUTE_HTML_MAP[pathname] || pathname;
  if (!mapped || mapped.startsWith('/api/')) return null;
  const candidate = resolve(WEB_ROOT, '.' + mapped);
  if (!candidate.startsWith(WEB_ROOT + '/') && !candidate.startsWith(WEB_ROOT + '\\')) return null;
  try {
    const info = await stat(candidate);
    if (!info.isFile()) return null;
    return candidate;
  } catch {
    return null;
  }
}

const {values} = parseArgs({
  options: {
    path: {type: 'string', default: '/studio?view=teaching'},
    out: {type: 'string', default: 'test-results/ui-capture.png'},
    viewport: {type: 'string'},
    mobile: {type: 'boolean', default: false},
    'no-full-page': {type: 'boolean', default: false},
    'wait-for': {type: 'string'},
    'wait-ms': {type: 'string', default: '1000'},
    click: {type: 'string', multiple: true, default: []},
    'local-web': {type: 'boolean', default: false},
    help: {type: 'boolean', default: false},
  },
  strict: true,
});

if (values.help) {
  printHelp();
  process.exit(0);
}

const secret = String(process.env.STAGING_TEST_AUTH_SECRET || '').trim();
if (!secret) {
  throw new Error('Missing STAGING_TEST_AUTH_SECRET environment variable.');
}

const targetUrl = resolveTarget(values.path);
const outPath = resolve(values.out);
const viewport = values.viewport
  ? parseViewport(values.viewport)
  : (values.mobile ? {width: 390, height: 844} : {width: 1440, height: 900});
const waitMs = Number(values['wait-ms']);
if (!Number.isFinite(waitMs) || waitMs < 0) {
  throw new Error(`Invalid --wait-ms value "${values['wait-ms']}".`);
}

await mkdir(dirname(outPath), {recursive: true});

const executablePath = resolveExecutablePath();
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? {executablePath} : {}),
});
const context = await browser.newContext({
  viewport,
  acceptDownloads: false,
});
const page = await context.newPage();
const pageErrors = [];
const localWebOverrides = [];
page.on('pageerror', error => pageErrors.push(error.message));

try {
  const auth = await context.request.post(DEFAULT_ORIGIN + '/api/auth/test-session', {
    headers: {Authorization: 'Bearer ' + secret},
    data: {user: 'teacher'},
  });
  if (auth.status() !== 200) {
    throw new Error(`Staging test sign-in failed (${auth.status()}): ${await auth.text()}`);
  }
  const authBody = await auth.json();

  if (values['local-web']) {
    await page.route(DEFAULT_ORIGIN + '/**', async route => {
      const reqUrl = new URL(route.request().url());
      const localFile = await resolveLocalWebFile(reqUrl.pathname);
      if (!localFile) return route.continue();
      localWebOverrides.push(reqUrl.pathname);
      const body = await readFile(localFile);
      const contentType = MIME_TYPES[extname(localFile).toLowerCase()] || 'application/octet-stream';
      return route.fulfill({status: 200, contentType, body});
    });
  }

  await page.goto(targetUrl.href, {waitUntil: 'networkidle', timeout: 30000});

  for (const selector of values.click) {
    await page.locator(selector).first().click({timeout: 15000});
  }
  if (values['wait-for']) {
    await page.locator(values['wait-for']).first().waitFor({state: 'visible', timeout: 15000});
  }
  if (waitMs > 0) {
    await page.waitForTimeout(waitMs);
  }

  await page.screenshot({path: outPath, fullPage: !values['no-full-page']});

  console.log(JSON.stringify({
    user: authBody?.user?.display_name || authBody?.user?.email || 'teacher',
    finalUrl: page.url(),
    title: await page.title(),
    viewport,
    outPath,
    localWebOverrides: [...new Set(localWebOverrides)],
    pageErrors,
  }));
} finally {
  await context.request.post(DEFAULT_ORIGIN + '/api/auth/logout').catch(() => {});
  await browser.close();
}
