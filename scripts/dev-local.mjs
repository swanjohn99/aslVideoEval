// Dev-only local Cloudflare Worker server with persistent D1/R2 and OAuth login bypass.
// Runs cloudflare/personal-worker.js unmodified inside Miniflare and serves web/ + shared/ live from disk.
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile, readdir, rm, stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, join, resolve, sep} from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'esbuild';
import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {normalizeDeadlineTime, normalizeScheduleTimezone} from '../shared/classes-data/schedule-dates.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = resolve(REPO_ROOT, 'web');
const SHARED_ROOT = resolve(REPO_ROOT, 'shared');
const SLIDE_RECORDER_DIST = resolve(REPO_ROOT, 'slide-recorder', 'dist');
const MIGRATIONS_DIR = resolve(REPO_ROOT, 'migrations-personal');
const WORKER_ENTRY = resolve(REPO_ROOT, 'cloudflare', 'personal-worker.js');
const INTERNAL_ORIGIN = 'https://local.test';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const HOP_BY_HOP_HEADERS = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade']);

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const PRESET_ACCOUNTS = {
  teacher: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'teacher@local.test',
    display_name: 'Local Teacher',
    studio_view: 'teaching',
    onboarding_pending: 0,
  },
  student: {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'student@local.test',
    display_name: 'Local Student',
    studio_view: 'participating',
    onboarding_pending: 0,
  },
  new: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'newuser@local.test',
    display_name: 'Local New User',
    studio_view: 'participating',
    onboarding_pending: 1,
  },
};

function printHelp() {
  console.log(`Usage: npm run dev -- [options]

Local full-stack Cloudflare Worker server (D1 + R2 + live web/ + login bypass).

Options:
  --port <n>          Port to listen on (default: 8787)
  --host <addr>       Loopback host to bind: 127.0.0.1, localhost, or ::1 (default: 127.0.0.1)
  --state-dir <path>  Directory for persistent local D1 and R2 state (default: .local-dev)
  --demo              Seed a separate .local-demo classroom (--fresh rebuilds only it)
  --fresh             Wipe local D1/R2 state and re-run migrations cleanly
  --as <slug>         Default account preset/slug for auto-login (default: teacher)
  --no-auto-login     Do not auto-sign in on GET / (show landing page instead)
  --tz <IANA>         Default IANA timezone for newly seeded accounts (e.g. America/New_York)
  --deadline <HH:MM>  Default deadline time when --tz is set (default: 17:00)
  -h, --help          Show this help
`);
}

function normalizeSlug(raw) {
  const slug = String(raw || '').trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    throw new RangeError(`Invalid account slug "${raw}". Use 1-32 letters, digits, hyphens, or underscores.`);
  }
  return slug;
}

function normalizeHost(raw) {
  const value = String(raw ?? '127.0.0.1').trim();
  const unwrapped = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  if (!LOOPBACK_HOSTS.has(unwrapped)) {
    throw new RangeError(`Refusing non-loopback --host "${raw}". Only 127.0.0.1, localhost, or ::1 is allowed.`);
  }
  return unwrapped;
}

function normalizePort(raw) {
  if (raw === undefined) return 8787;
  const num = typeof raw === 'number' ? raw : (/^\d+$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN);
  if (!Number.isInteger(num) || num < 0 || num > 65535) {
    throw new RangeError(`Invalid --port "${raw}". Expected an integer between 0 and 65535.`);
  }
  return num;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const {values} = parseArgs({
    args: argv,
    options: {
      port: {type: 'string'},
      host: {type: 'string'},
      'state-dir': {type: 'string'},
      demo: {type: 'boolean'},
      fresh: {type: 'boolean', default: false},
      as: {type: 'string'},
      'no-auto-login': {type: 'boolean', default: false},
      tz: {type: 'string'},
      deadline: {type: 'string'},
      help: {type: 'boolean', short: 'h', default: false},
    },
    strict: true,
  });

  if (values.help) return {help: true};
  if (values.demo && values['state-dir'] !== undefined) {
    throw new RangeError('--demo has dedicated storage and cannot use --state-dir.');
  }

  const timezone = values.tz !== undefined ? normalizeScheduleTimezone(values.tz.trim()) : undefined;
  if (values.deadline !== undefined && !timezone) {
    throw new RangeError('--deadline requires --tz <IANA> (for example: --tz America/New_York --deadline 17:00).');
  }
  const deadline = timezone
    ? normalizeDeadlineTime(values.deadline !== undefined ? values.deadline.trim() : '17:00')
    : undefined;

  return {
    help: false,
    port: normalizePort(values.port),
    host: normalizeHost(values.host),
    ...(values.demo ? {demo: true} : {stateDir: resolve(values['state-dir'] || join(REPO_ROOT, '.local-dev'))}),
    fresh: Boolean(values.fresh),
    defaultAccount: values.as !== undefined ? normalizeSlug(values.as) : 'teacher',
    autoLogin: !values['no-auto-login'],
    timezone,
    deadline,
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function safeDevNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f]/.test(value)) {
    return null;
  }
  if (value === '/__dev' || value.startsWith('/__dev/')) return null;
  try {
    const url = new URL(value, 'https://internal.invalid');
    if (url.origin !== 'https://internal.invalid') return null;
    if (url.pathname === '/__dev' || url.pathname.startsWith('/__dev/')) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

function parseSessionToken(cookieHeader) {
  return cookieHeader?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1] || null;
}

function localSessionCookie(token, maxAge = SESSION_MAX_AGE_SECONDS) {
  return `still_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function stripSecureAttribute(cookie) {
  return cookie.replace(/;\s*Secure\b/gi, '');
}

function safeResolve(baseDir, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  const resolvedBase = resolve(baseDir);
  const candidate = resolve(resolvedBase, clean);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + sep)) return null;
  return candidate;
}

async function serveFile(filePath, method) {
  if (!filePath) return new Response('Not found', {status: 404, headers: {'Cache-Control': 'no-store'}});
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return new Response('Not found', {status: 404, headers: {'Cache-Control': 'no-store'}});
    const contentType = MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream';
    const headers = {'Content-Type': contentType, 'Cache-Control': 'no-store'};
    if (method === 'HEAD') return new Response(null, {status: 200, headers});
    return new Response(await readFile(filePath), {status: 200, headers});
  } catch {
    return new Response('Not found', {status: 404, headers: {'Cache-Control': 'no-store'}});
  }
}

function createAssetsBinding(offlineWorkerRoot) {
  return async function assetsFetch(request) {
    const method = (request.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) {
      return new Response('Method not allowed', {status: 405, headers: {'Cache-Control': 'no-store', Allow: 'GET, HEAD'}});
    }
    const reqUrl = new URL(request.url);
    let pathname;
    try {
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      return new Response('Bad request', {status: 400, headers: {'Cache-Control': 'no-store'}});
    }

    if (offlineWorkerRoot && ['/classes-offline-sw.js', '/library-offline-sw.js'].includes(pathname)) {
      return serveFile(safeResolve(offlineWorkerRoot, pathname), method);
    }

    if (pathname === '/runtime-config.js') {
      const body = "export const mode = 'cloudflare';\nexport const mediaModulesReady = true;\n";
      const headers = {'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store'};
      return new Response(method === 'HEAD' ? null : body, {status: 200, headers});
    }

    if (pathname === '/index.html') {
      const htmlPath = safeResolve(WEB_ROOT, 'index.html');
      const studioHtml = (await readFile(htmlPath, 'utf8'))
        .replace('<html lang="en">', '<html lang="en" data-studio-startup>')
        .replace('<main class="workspace">', '<main class="workspace teacher-right-navigation teacher-content-compact" data-studio-panel-side="right">')
        .replace('id="studio-startup" aria-label="Opening Studio" hidden', 'id="studio-startup" aria-label="Opening Studio"');
      const headers = {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'};
      return new Response(method === 'HEAD' ? null : studioHtml, {status: 200, headers});
    }

    if (pathname === '/shared' || pathname.startsWith('/shared/')) {
      const rel = pathname.slice('/shared'.length);
      return serveFile(safeResolve(SHARED_ROOT, rel), method);
    }

    if (pathname === '/slide-recorder' || pathname.startsWith('/slide-recorder/')) {
      if (!existsSync(join(SLIDE_RECORDER_DIST, 'index.html'))) {
        const message = 'Slide Recorder is not built yet. Run: npm run build:slide-recorder';
        const headers = {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'};
        return new Response(method === 'HEAD' ? null : message, {status: 503, headers});
      }
      const rel = pathname === '/slide-recorder' || pathname === '/slide-recorder/'
        ? 'index.html'
        : pathname.slice('/slide-recorder/'.length);
      return serveFile(safeResolve(SLIDE_RECORDER_DIST, rel), method);
    }

    return serveFile(safeResolve(WEB_ROOT, pathname), method);
  };
}

async function applyLocalMigrations(db) {
  await db.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at INTEGER NOT NULL)');
  const {results} = await db.prepare('SELECT name FROM d1_migrations').all();
  const applied = new Set((results || []).map(row => row.name));
  const files = (await readdir(MIGRATIONS_DIR)).filter(name => name.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    try {
      await db.exec(sql.replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
      await db.prepare('INSERT INTO d1_migrations(name, applied_at) VALUES(?, ?)').bind(file, Date.now()).run();
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error.message}. If you switched branches with an existing .local-dev database, run: npm run dev -- --fresh`, {cause: error});
    }
  }
  await db.exec('PRAGMA foreign_keys=ON');
  await db.prepare('UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1').run();
}

async function ensureAccount(db, slugInput, overrides = {}, defaults = {}, {resetNewPreset = false} = {}) {
  const slug = normalizeSlug(slugInput);
  const preset = PRESET_ACCOUNTS[slug] || null;
  const email = preset ? preset.email : `${slug}@local.test`;
  const existing = await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(email).first();

  if (!existing) {
    const id = preset ? preset.id : randomUUID();
    const displayName = preset ? preset.display_name : `Local ${slug}`;
    const studioView = overrides.view ?? (preset ? preset.studio_view : 'participating');
    const onboardingPending = overrides.onboarding !== undefined
      ? overrides.onboarding
      : (overrides.view !== undefined ? 0 : (preset ? preset.onboarding_pending : 0));

    let tz = null;
    let deadline = null;
    let defaultsPending = 1;
    if (overrides.timezone !== undefined) {
      tz = overrides.timezone;
      deadline = overrides.deadline ?? defaults.deadline ?? '17:00';
      defaultsPending = 0;
    } else if (overrides.deadline !== undefined) {
      if (!defaults.timezone) {
        throw new RangeError('deadline requires tz when no default timezone is configured.');
      }
      tz = defaults.timezone;
      deadline = overrides.deadline;
      defaultsPending = 0;
    } else if (defaults.timezone && slug !== 'new') {
      tz = defaults.timezone;
      deadline = defaults.deadline ?? '17:00';
      defaultsPending = 0;
    }

    const now = Date.now();
    await db.prepare(
      `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,studio_view,default_schedule_timezone,default_submission_deadline_time,submission_defaults_pending,onboarding_pending)
       VALUES(?,?,?,'','',?,?,?,?,?,?,?)`
    ).bind(id, email, displayName, now, now, studioView, tz, deadline, defaultsPending, onboardingPending).run();
    return await db.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
  }

  const sets = [];
  const params = [];

  if (slug === 'new' && resetNewPreset && overrides.onboarding === undefined && overrides.view === undefined) {
    sets.push('onboarding_pending=1');
    if (overrides.timezone === undefined && overrides.deadline === undefined) {
      sets.push('default_schedule_timezone=NULL', 'default_submission_deadline_time=NULL', 'submission_defaults_pending=1');
    }
  }

  if (overrides.view !== undefined) {
    sets.push('studio_view=?');
    params.push(overrides.view);
    if (overrides.onboarding === undefined) {
      sets.push('onboarding_pending=0');
    }
  }

  if (overrides.onboarding !== undefined) {
    sets.push('onboarding_pending=?');
    params.push(overrides.onboarding);
  }

  if (overrides.timezone !== undefined || overrides.deadline !== undefined) {
    const tz = overrides.timezone ?? existing.default_schedule_timezone ?? defaults.timezone;
    if (!tz) {
      throw new RangeError('deadline requires tz when no timezone is already set on this account.');
    }
    const deadline = overrides.deadline ?? existing.default_submission_deadline_time ?? defaults.deadline ?? '17:00';
    sets.push('default_schedule_timezone=?', 'default_submission_deadline_time=?', 'submission_defaults_pending=0');
    params.push(tz, deadline);
  }

  if (sets.length) {
    params.push(existing.id);
    await db.prepare(`UPDATE users SET ${sets.join(',')} WHERE id=?`).bind(...params).run();
  }

  return await db.prepare('SELECT * FROM users WHERE id=?').bind(existing.id).first();
}

async function createSessionForUser(db, userId) {
  const sessionId = randomUUID();
  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  await db.prepare('DELETE FROM sessions WHERE user_id=? AND expires_at<=?').bind(userId, Date.now()).run();
  await db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(sessionId, userId, expiresAt).run();
  return {sessionId, cookie: localSessionCookie(sessionId)};
}

async function hasValidSession(db, req) {
  const token = parseSessionToken(req.headers.cookie);
  if (!token) return false;
  const row = await db.prepare('SELECT s.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?')
    .bind(token, Date.now()).first();
  return Boolean(row);
}

function readRequestBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

function buildAllowedLoopbackOrigins(port) {
  const origins = new Set([
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    `http://[::1]:${port}`,
  ]);
  if (port === 80) {
    origins.add('http://localhost');
    origins.add('http://127.0.0.1');
    origins.add('http://[::1]');
  }
  return origins;
}

function requestPublicOrigin(req, fallbackOrigin) {
  const hostHeader = req.headers.host;
  if (typeof hostHeader === 'string' && /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(hostHeader)) {
    return 'http://' + hostHeader;
  }
  return fallbackOrigin;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.byteLength),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, {
    location,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

function injectLoginPanel(html, nextPath) {
  const nextQuery = nextPath ? '&next=' + encodeURIComponent(nextPath) : '';
  const hiddenNext = nextPath ? `<input type="hidden" name="next" value="${escapeHtml(nextPath)}">` : '';
  const panel = `
<aside id="local-dev-auth" aria-label="Local development sign-in" style="position:fixed;right:16px;bottom:16px;z-index:9999;max-width:340px;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:12px;padding:14px 16px;box-shadow:0 16px 40px rgba(15,23,42,0.35);font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.4">
  <div style="font-weight:700;margin-bottom:6px">Local Dev Sign-In (OAuth bypassed)</div>
  <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
    <a href="/__dev/login?as=teacher${escapeHtml(nextQuery)}" style="background:#38bdf8;color:#0f172a;padding:5px 10px;border-radius:6px;text-decoration:none;font-weight:600">Local Teacher</a>
    <a href="/__dev/login?as=student${escapeHtml(nextQuery)}" style="background:#a7f3d0;color:#064e3b;padding:5px 10px;border-radius:6px;text-decoration:none;font-weight:600">Local Student</a>
    <a href="/__dev/login?as=new${escapeHtml(nextQuery)}" style="background:#e2e8f0;color:#0f172a;padding:5px 10px;border-radius:6px;text-decoration:none;font-weight:600">New User</a>
  </div>
  <form action="/__dev/login" method="get" style="display:grid;gap:6px">
    ${hiddenNext}
    <div style="display:flex;gap:6px">
      <input name="as" value="teacher" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,31}" aria-label="Account slug" placeholder="Account slug" style="flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc">
      <select name="view" aria-label="Mode" style="padding:5px 6px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc">
        <option value="">Keep mode</option>
        <option value="teaching">Teacher</option>
        <option value="participating">Student</option>
      </select>
    </div>
    <div style="display:flex;gap:6px">
      <input name="tz" aria-label="Timezone override" placeholder="Timezone (e.g. America/New_York)" style="flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc">
      <button type="submit" style="background:#f8fafc;color:#0f172a;border:0;border-radius:6px;padding:5px 10px;font-weight:600;cursor:pointer">Go</button>
    </div>
  </form>
</aside>`;
  if (html.includes('</body>')) return html.replace('</body>', panel + '\n</body>');
  return html + panel;
}

export async function startLocalDevServer(userOptions = {}) {
  const host = normalizeHost(userOptions.host ?? '127.0.0.1');
  const port = normalizePort(userOptions.port);
  const demo = userOptions.demo === true;
  const stateDir = demo ? resolve(userOptions.stateDir ?? REPO_ROOT, '.local-demo')
    : resolve(userOptions.stateDir ?? join(REPO_ROOT, '.local-dev'));
  const fresh = Boolean(userOptions.fresh);
  const defaultAccount = normalizeSlug(userOptions.defaultAccount ?? 'teacher');
  const autoLogin = userOptions.autoLogin ?? true;
  const timezone = userOptions.timezone !== undefined ? normalizeScheduleTimezone(userOptions.timezone) : undefined;
  if (userOptions.deadline !== undefined && !timezone) {
    throw new RangeError('deadline requires timezone to be set.');
  }
  const deadline = timezone
    ? normalizeDeadlineTime(userOptions.deadline !== undefined ? userOptions.deadline : '17:00')
    : undefined;

  if (fresh) {
    await rm(stateDir, {recursive: true, force: true});
  }
  await mkdir(stateDir, {recursive: true});

  const bundle = await build({
    entryPoints: [WORKER_ENTRY],
    bundle: true,
    format: 'esm',
    write: false,
  });

  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-11-05',
    cf: false,
    host: '127.0.0.1',
    d1Databases: ['DB'],
    r2Buckets: ['VIDEOS'],
    resourcePersistencePath: stateDir,
    bindings: {
      APP_ORIGIN: INTERNAL_ORIGIN,
      CLASSES_DATA_ENABLED: '1',
    },
    serviceBindings: {
      ASSETS: createAssetsBinding(userOptions.offlineWorkerRoot),
    },
  }));

  let db;
  try {
    db = await mf.getD1Database('DB');
    await applyLocalMigrations(db);

    const defaults = {timezone, deadline};
    if (demo) {
      const {seedClassroom} = await import('./demo/classroom.mjs');
      await seedClassroom(db, await mf.getR2Bucket('VIDEOS'), defaults);
    } else {
      await ensureAccount(db, 'teacher', {}, defaults);
      await ensureAccount(db, 'student', {}, defaults);
    }
    if (!['teacher', 'student', 'new'].includes(defaultAccount)) {
      await ensureAccount(db, defaultAccount, {}, defaults);
    } else if (defaultAccount === 'new') {
      await ensureAccount(db, 'new', {}, defaults);
    }
  } catch (error) {
    await mf.dispose().catch(() => {});
    throw error;
  }

  let server;
  let boundPort = port;
  let fallbackOrigin = `http://${host.includes(':') ? `[${host}]` : host}:${boundPort}`;
  let allowedLoopbackOrigins = buildAllowedLoopbackOrigins(boundPort);

  const handler = async (req, res) => {
    const publicOrigin = requestPublicOrigin(req, demo ? null : fallbackOrigin);
    if (!publicOrigin) return sendJson(res, 403, {error: 'Demo requires a loopback host.'});
    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', publicOrigin);
    } catch {
      sendJson(res, 400, {error: 'Invalid request URL.'});
      return;
    }

    if (reqUrl.pathname === '/__dev/login') {
      if (req.method !== 'GET') {
        sendJson(res, 405, {error: 'Method not allowed.'}, {allow: 'GET'});
        return;
      }
      try {
        const rawAs = reqUrl.searchParams.get('as');
        const slug = rawAs && rawAs.trim() ? normalizeSlug(rawAs) : defaultAccount;
        const rawView = reqUrl.searchParams.get('view')?.trim();
        const rawTz = reqUrl.searchParams.get('tz')?.trim();
        const rawDeadline = reqUrl.searchParams.get('deadline')?.trim();
        const rawOnboarding = reqUrl.searchParams.get('onboarding')?.trim();
        const nextDest = safeDevNext(reqUrl.searchParams.get('next')?.trim() || '');

        const overrides = {};
        if (rawView) {
          if (!['teaching', 'participating'].includes(rawView)) {
            throw new RangeError(`Invalid view "${rawView}". Expected teaching or participating.`);
          }
          overrides.view = rawView;
        }
        if (rawTz) {
          overrides.timezone = normalizeScheduleTimezone(rawTz);
        }
        if (rawDeadline) {
          overrides.deadline = normalizeDeadlineTime(rawDeadline);
        }
        if (rawOnboarding) {
          if (!['0', '1'].includes(rawOnboarding)) {
            throw new RangeError(`Invalid onboarding "${rawOnboarding}". Expected 0 or 1.`);
          }
          overrides.onboarding = Number(rawOnboarding);
        }

        const user = await ensureAccount(db, slug, overrides, {timezone, deadline}, {resetNewPreset: true});
        const {cookie} = await createSessionForUser(db, user.id);
        const dest = nextDest || (user.onboarding_pending ? '/welcome' : '/studio');
        sendRedirect(res, publicOrigin + dest, {'set-cookie': [cookie]});
      } catch (error) {
        if (error instanceof RangeError) {
          sendJson(res, 400, {error: error.message});
          return;
        }
        throw error;
      }
      return;
    }

    if (reqUrl.pathname === '/__dev/logout') {
      if (!['GET', 'POST'].includes(req.method || '')) {
        sendJson(res, 405, {error: 'Method not allowed.'}, {allow: 'GET, POST'});
        return;
      }
      const token = parseSessionToken(req.headers.cookie);
      if (token) {
        await db.prepare('DELETE FROM sessions WHERE id=?').bind(token).run();
      }
      sendRedirect(res, publicOrigin + '/login', {'set-cookie': [localSessionCookie('', 0)]});
      return;
    }

    if (autoLogin && req.method === 'GET' && reqUrl.pathname === '/') {
      if (!(await hasValidSession(db, req))) {
        const user = await ensureAccount(db, defaultAccount, {}, {timezone, deadline});
        const {cookie} = await createSessionForUser(db, user.id);
        const nextDest = safeDevNext(reqUrl.searchParams.get('next')?.trim() || '');
        const dest = nextDest || (user.onboarding_pending ? '/welcome' : '/studio');
        sendRedirect(res, publicOrigin + dest, {'set-cookie': [cookie]});
        return;
      }
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = name.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower)) continue;
      if (Array.isArray(value)) {
        for (const item of value) headers.append(name, item);
      } else {
        headers.set(name, value);
      }
    }

    const incomingOrigin = req.headers.origin;
    if (typeof incomingOrigin === 'string' && allowedLoopbackOrigins.has(incomingOrigin)) {
      headers.set('origin', INTERNAL_ORIGIN);
    }

    const incomingReferer = req.headers.referer;
    if (typeof incomingReferer === 'string') {
      for (const loopbackOrigin of allowedLoopbackOrigins) {
        if (incomingReferer === loopbackOrigin || incomingReferer.startsWith(loopbackOrigin + '/')) {
          headers.set('referer', INTERNAL_ORIGIN + incomingReferer.slice(loopbackOrigin.length));
          break;
        }
      }
    }

    const method = (req.method || 'GET').toUpperCase();
    let body;
    if (!['GET', 'HEAD'].includes(method)) {
      const buf = await readRequestBody(req);
      if (buf.byteLength > 0) body = buf;
    }

    const targetUrl = new URL(reqUrl.pathname + reqUrl.search, INTERNAL_ORIGIN).href;
    const response = await mf.dispatchFetch(targetUrl, {
      method,
      headers,
      body,
      redirect: 'manual',
    });

    const outHeaders = {};
    for (const [name, value] of response.headers.entries()) {
      const lower = name.toLowerCase();
      if (lower === 'set-cookie' || lower === 'transfer-encoding' || lower === 'connection' || lower === 'keep-alive') continue;
      outHeaders[lower] = value;
    }

    if (typeof outHeaders.location === 'string' && (outHeaders.location === INTERNAL_ORIGIN || outHeaders.location.startsWith(INTERNAL_ORIGIN + '/'))) {
      outHeaders.location = publicOrigin + outHeaders.location.slice(INTERNAL_ORIGIN.length);
    }

    const rawCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
    const cookies = rawCookies.map(stripSecureAttribute);
    if (cookies.length) {
      outHeaders['set-cookie'] = cookies;
    }

    const contentType = String(outHeaders['content-type'] || '').toLowerCase();
    if (method === 'GET' && response.status === 200 && contentType.includes('application/json') &&
        /^\/api\/classes-data\/teacher\/classes\/[^/]+\/invitation$/.test(reqUrl.pathname)) {
      const data = JSON.parse(await response.text());
      if (typeof data?.url === 'string' && (data.url === INTERNAL_ORIGIN || data.url.startsWith(INTERNAL_ORIGIN + '/'))) {
        data.url = publicOrigin + data.url.slice(INTERNAL_ORIGIN.length);
      }
      const payload = Buffer.from(JSON.stringify(data), 'utf8');
      delete outHeaders['content-encoding'];
      outHeaders['content-length'] = String(payload.byteLength);
      res.writeHead(response.status, outHeaders);
      res.end(payload);
      return;
    }

    if (method === 'GET' && response.status === 200 && contentType.includes('text/html') &&
        ['/', '/login', '/signup'].includes(reqUrl.pathname)) {
      const nextPath = safeDevNext(reqUrl.searchParams.get('next')?.trim() || '');
      const html = injectLoginPanel(await response.text(), nextPath);
      const payload = Buffer.from(html, 'utf8');
      delete outHeaders['content-encoding'];
      outHeaders['content-length'] = String(payload.byteLength);
      res.writeHead(response.status, outHeaders);
      res.end(payload);
      return;
    }

    if (method === 'HEAD' || response.status === 204 || response.status === 304 || !response.body) {
      res.writeHead(response.status, outHeaders);
      res.end();
      return;
    }

    res.writeHead(response.status, outHeaders);
    const stream = Readable.fromWeb(response.body);
    stream.on('error', () => { if (!res.destroyed) res.destroy(); });
    res.on('close', () => { stream.destroy(); });
    stream.pipe(res);
  };

  server = createServer((req, res) => {
    void handler(req, res).catch(error => {
      console.error('Local dev proxy error:', error);
      if (!res.headersSent) {
        sendJson(res, 500, {error: error.message || 'Local dev proxy error.'});
      } else if (!res.destroyed) {
        res.destroy(error);
      }
    });
  });

  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, host, () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });
  } catch (error) {
    await mf.dispose().catch(() => {});
    throw error;
  }

  const address = server.address();
  boundPort = typeof address === 'object' && address ? address.port : port;
  const hostDisplay = host.includes(':') ? `[${host}]` : host;
  fallbackOrigin = `http://${hostDisplay}:${boundPort}`;
  allowedLoopbackOrigins = buildAllowedLoopbackOrigins(boundPort);

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise(resolveClose => server.close(() => resolveClose()));
    await mf.dispose();
  }

  return {
    server,
    mf,
    db,
    port: boundPort,
    host,
    url: fallbackOrigin,
    stateDir,
    close,
  };
}

async function main() {
  let parsed;
  try {
    parsed = parseCliArgs();
  } catch (error) {
    console.error('Error:', error.message);
    process.exitCode = 1;
    return;
  }
  if (parsed.help) {
    printHelp();
    return;
  }

  const instance = await startLocalDevServer(parsed);
  const {url, stateDir} = instance;
  const localhostUrl = parsed.demo ? url : `http://localhost:${instance.port}`;
  console.log(`
ClipResponse local dev server running
  URL:         ${url}${parsed.demo ? '' : ' (or ' + localhostUrl + ')'}
  Auto-login:  ${parsed.autoLogin ? `enabled (default account: ${parsed.defaultAccount})` : 'disabled (--no-auto-login)'}
  State dir:   ${stateDir}

Quick links:
  Studio:      ${parsed.demo && parsed.autoLogin ? url + '/__dev/login?as=' + parsed.defaultAccount : localhostUrl + '/studio'}
  Classes:     ${localhostUrl}/classes
  Sign-in box: ${localhostUrl}/login
  Teacher:     ${localhostUrl}/__dev/login?as=teacher
  Student:     ${localhostUrl}/__dev/login?as=student
  New user:    ${localhostUrl}/__dev/login?as=new${parsed.demo ? '\n  Teacher 2:   ' + url + '/__dev/login?as=teacher2' : ''}

Notes:
  - Edits in web/ and shared/ reload immediately on browser refresh.
  - Restart this command after editing cloudflare/ or migrations-personal/.
  - ${parsed.demo ? 'Use --demo --fresh to rebuild only the demo classroom.' : 'Pass --fresh to wipe local D1/R2 state and re-run all migrations cleanly.'}
`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await instance.close().catch(error => {
      console.error('Shutdown error:', error);
      process.exitCode = 1;
    });
    process.exit();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
