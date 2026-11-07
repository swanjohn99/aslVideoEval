import {handleLms, HttpError, scheduledCleanup, serveMedia} from './lms.js';

const routes = {
  '/': '/cloud-portal.html', '/login': '/cloud-portal.html', '/signup': '/cloud-portal.html',
  '/verify': '/cloud-portal.html', '/forgot-password': '/cloud-portal.html', '/reset-password': '/cloud-portal.html',
  '/classes': '/cloud-portal.html', '/studio': '/index.html', '/student': '/index.html',
};
const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100000;
const GENERIC_EMAIL_RESPONSE = {ok: true, message: 'If that address can receive this email, a link is on its way.'};
const hex = bytes => [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
const random = () => crypto.randomUUID();
const json = (body, status = 200, headers = {}) => Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});
const cookie = (token, maxAge) => `still_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

class PasswordHashError extends Error {}
async function digest(value) { return hex(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
async function passwordHash(password, salt) {
  try {
    const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({name: 'PBKDF2', salt: encoder.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256'}, key, 256));
  } catch (cause) { throw new PasswordHashError('Password hashing failed.', {cause}); }
}
function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError('Enter a valid email address.');
  return email;
}
function publicUser(user) { return user && {id: user.id, email: user.email, display_name: user.display_name}; }
async function actorFor(req, db) {
  const token = req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
  if (!token) return null;
  return db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?').bind(token, Date.now()).first();
}
async function session(db, user) {
  const token = random();
  await db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(token, user.id, Date.now() + 7 * 86400000).run();
  return token;
}
async function verifyTurnstile(req, env, token, action) {
  if (env.TURNSTILE_TEST_BYPASS && token === env.TURNSTILE_TEST_BYPASS) return;
  if (!env.TURNSTILE_SECRET_KEY) throw new HttpError('Public account requests are not configured yet.', 503);
  const payload = new FormData();
  payload.set('secret', env.TURNSTILE_SECRET_KEY); payload.set('response', String(token || ''));
  const ip = req.headers.get('CF-Connecting-IP'); if (ip) payload.set('remoteip', ip);
  payload.set('idempotency_key', random());
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {method: 'POST', body: payload});
  const result = response.ok ? await response.json() : null;
  if (!result?.success || result.action !== action) throw new HttpError('Complete the security check and try again.', 400);
}
async function incrementLimit(db, scope, subject, windowMs, maximum) {
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const result = await db.prepare(`INSERT INTO rate_limits(scope,subject,window_start,count) VALUES(?,?,?,1)
    ON CONFLICT(scope,subject,window_start) DO UPDATE SET count=count+1 RETURNING count`)
    .bind(scope, await digest(subject), windowStart).first();
  return Number(result?.count) <= maximum;
}
async function withinEmailLimits(req, db, email) {
  const ip = req.headers.get('CF-Connecting-IP') || req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
  const checks = await Promise.all([
    incrementLimit(db, 'email-minute', email, 60000, 1), incrementLimit(db, 'email-day', email, 86400000, 5),
    incrementLimit(db, 'ip-hour', ip, 3600000, 20),
  ]);
  return checks.every(Boolean);
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char])); }
async function sendEmail(env, message, idempotencyKey) {
  if (!env.EMAIL_FROM) throw new Error('Transactional email is not configured.');
  if (!env.EMAIL_SENDER && !env.RESEND_API_KEY) throw new Error('Resend is not configured.');
  const sender = env.EMAIL_SENDER ? request => env.EMAIL_SENDER.fetch(request) : request => fetch(request);
  const response = await sender(new Request('https://api.resend.com/emails', {
    method: 'POST', headers: {...(env.RESEND_API_KEY ? {'Authorization': `Bearer ${env.RESEND_API_KEY}`} : {}), 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey},
    body: JSON.stringify({from: env.EMAIL_FROM, ...message}),
  }));
  if (!response.ok) throw new Error(`Resend rejected email (${response.status}).`);
}
async function issueEmailToken(req, env, {email, purpose, displayName}) {
  if (!await withinEmailLimits(req, env.DB, email)) return;
  const user = await env.DB.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(email).first();
  if ((purpose === 'verify' && user) || (purpose === 'reset' && !user)) return;
  const token = `${random()}${random().replaceAll('-', '')}`, tokenHash = await digest(token);
  const expiresAt = Date.now() + (purpose === 'verify' ? 24 * 3600000 : 30 * 60000);
  await env.DB.prepare('INSERT INTO email_tokens(token_hash,email,purpose,display_name,expires_at,created_at) VALUES(?,?,?,?,?,?)')
    .bind(tokenHash, email, purpose, displayName || null, expiresAt, Date.now()).run();
  const origin = String(env.APP_ORIGIN || new URL(req.url).origin).replace(/\/$/, '');
  const url = `${origin}${purpose === 'verify' ? '/verify' : '/reset-password'}?token=${encodeURIComponent(token)}`;
  const subject = purpose === 'verify' ? 'Verify your ClipResponse email' : 'Reset your ClipResponse password';
  const instruction = purpose === 'verify' ? 'Verify your email and finish creating your account' : 'Choose a new password';
  try {
    await sendEmail(env, {to: [email], subject,
      text: `${instruction}: ${url}\n\nThis link expires ${purpose === 'verify' ? 'in 24 hours' : 'in 30 minutes'}.`,
      html: `<p>${escapeHtml(instruction)}:</p><p><a href="${escapeHtml(url)}">Continue to ClipResponse</a></p><p>This link expires ${purpose === 'verify' ? 'in 24 hours' : 'in 30 minutes'}.</p>`,
    }, `${purpose}/${tokenHash}`);
  } catch (error) {
    await env.DB.prepare('DELETE FROM email_tokens WHERE token_hash=?').bind(tokenHash).run();
    console.error('Transactional email failed', error);
    throw new HttpError('Email delivery is temporarily unavailable. Try again later.', 503);
  }
}
async function handleAuth(req, env, path, user) {
  const db = env.DB;
  if (path === '/api/auth/status' && req.method === 'GET') return json({user: publicUser(user), turnstile_site_key: env.TURNSTILE_SITE_KEY || null,
    ...(env.TURNSTILE_TEST_BYPASS ? {turnstile_test_token: env.TURNSTILE_TEST_BYPASS} : {})});
  if (path === '/api/auth/signup' && req.method === 'POST') {
    const body = await req.json(), email = normalizeEmail(body.email), displayName = String(body.display_name || '').trim();
    if (!displayName || displayName.length > 200) throw new HttpError('Enter your name.');
    await verifyTurnstile(req, env, body.turnstile_token, 'signup');
    await issueEmailToken(req, env, {email, purpose: 'verify', displayName});
    return json(GENERIC_EMAIL_RESPONSE, 202);
  }
  if (path === '/api/auth/verify' && req.method === 'POST') {
    const body = await req.json(), password = String(body.password || '');
    if (password.length < 10) throw new HttpError('Password must be at least 10 characters.');
    const tokenHash = await digest(String(body.token || ''));
    const pending = await db.prepare("SELECT * FROM email_tokens WHERE token_hash=? AND purpose='verify' AND expires_at>?").bind(tokenHash, Date.now()).first();
    if (!pending) throw new HttpError('This verification link is invalid or expired.', 400);
    const id = random(), salt = random(), hash = await passwordHash(password, salt), now = Date.now();
    const activated = await db.batch([
      db.prepare("DELETE FROM email_tokens WHERE token_hash=? AND purpose='verify' AND expires_at>?").bind(tokenHash, now),
      db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()=1').bind(id, pending.email, pending.display_name, salt, hash, now, now),
      db.prepare('UPDATE class_memberships SET user_id=? WHERE email=? COLLATE NOCASE AND user_id IS NULL AND EXISTS(SELECT 1 FROM users WHERE id=?)').bind(id, pending.email, id),
      db.prepare('DELETE FROM email_tokens WHERE email=? COLLATE NOCASE AND EXISTS(SELECT 1 FROM users WHERE id=?)').bind(pending.email, id),
    ]);
    if (!activated[1].meta.changes) throw new HttpError('This verification link is invalid or expired.', 400);
    const created = {id, email: pending.email, display_name: pending.display_name};
    return json({user: publicUser(created)}, 201, {'Set-Cookie': cookie(await session(db, created), 604800)});
  }
  if (path === '/api/auth/login' && req.method === 'POST') {
    const body = await req.json(), email = normalizeEmail(body.email);
    const found = await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(email).first();
    const hash = await passwordHash(String(body.password || ''), found?.salt || 'missing-user');
    if (!found || hash !== found.password_hash) throw new HttpError('Invalid email or password.', 401);
    return json({user: publicUser(found)}, 200, {'Set-Cookie': cookie(await session(db, found), 604800)});
  }
  if (path === '/api/auth/forgot-password' && req.method === 'POST') {
    const body = await req.json(), email = normalizeEmail(body.email);
    await verifyTurnstile(req, env, body.turnstile_token, 'forgot_password');
    await issueEmailToken(req, env, {email, purpose: 'reset'});
    return json(GENERIC_EMAIL_RESPONSE, 202);
  }
  if (path === '/api/auth/reset-password' && req.method === 'POST') {
    const body = await req.json(), password = String(body.password || '');
    if (password.length < 10) throw new HttpError('Password must be at least 10 characters.');
    const tokenHash = await digest(String(body.token || ''));
    const pending = await db.prepare("SELECT * FROM email_tokens WHERE token_hash=? AND purpose='reset' AND expires_at>?").bind(tokenHash, Date.now()).first();
    if (!pending) throw new HttpError('This reset link is invalid or expired.', 400);
    const found = await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(pending.email).first();
    if (!found) throw new HttpError('This reset link is invalid or expired.', 400);
    const salt = random(), hash = await passwordHash(password, salt);
    const reset = await db.batch([
      db.prepare("DELETE FROM email_tokens WHERE token_hash=? AND purpose='reset' AND expires_at>?").bind(tokenHash, Date.now()),
      db.prepare('UPDATE users SET salt=?,password_hash=? WHERE id=? AND changes()=1').bind(salt, hash, found.id),
      db.prepare('DELETE FROM sessions WHERE user_id=? AND changes()=1').bind(found.id),
      db.prepare('DELETE FROM email_tokens WHERE email=? COLLATE NOCASE').bind(found.email),
    ]);
    if (!reset[1].meta.changes) throw new HttpError('This reset link is invalid or expired.', 400);
    return json({ok: true});
  }
  if (path === '/api/auth/logout' && req.method === 'POST') {
    const token = req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
    if (token) await db.prepare('DELETE FROM sessions WHERE id=?').bind(token).run();
    return new Response(null, {status: 204, headers: {'Set-Cookie': cookie('', 0), 'Cache-Control': 'no-store'}});
  }
  if (path === '/api/auth/change-password' && req.method === 'POST') {
    if (!user) throw new HttpError('Sign in is required.', 401);
    const body = await req.json(), password = String(body.password || '');
    if (password.length < 10) throw new HttpError('Password must be at least 10 characters.');
    if (await passwordHash(String(body.current_password || ''), user.salt) !== user.password_hash) throw new HttpError('Current password is incorrect.', 403);
    const salt = random(), hash = await passwordHash(password, salt);
    await db.prepare('UPDATE users SET salt=?,password_hash=? WHERE id=?').bind(salt, hash, user.id).run();
    return json({ok: true});
  }
  return null;
}
async function handleApi(req, env, path) {
  if (!env.DB) return json({error: 'D1 binding DB is not configured. Apply the personal-account migration and bind a new D1 database.'}, 503);
  try {
    const origin = req.headers.get('Origin');
    if (!['GET', 'HEAD'].includes(req.method) && origin && origin !== new URL(req.url).origin) throw new HttpError('Requests must come from this website.', 403);
    const user = await actorFor(req, env.DB), auth = await handleAuth(req, env, path, user);
    if (auth) return auth;
    if (!user) throw new HttpError('Sign in is required.', 401);
    if (path.startsWith('/media/')) return await serveMedia(req, env, user);
    return await handleLms(req, env, user, path);
  } catch (error) {
    if (error instanceof HttpError) return json({error: error.message}, error.status);
    if (error instanceof SyntaxError) return json({error: 'The request contains invalid JSON.'}, 400);
    if (String(error).includes('UNIQUE constraint')) return json({error: 'This email already has an account or this request was already completed.'}, 409);
    if (error instanceof PasswordHashError) { console.error('Password hashing failure', error); return json({error: 'Password processing failed. Please try again.'}, 500); }
    if (/no such table|D1_ERROR.*table/i.test(String(error))) { console.error('D1 schema failure', error); return json({error: 'Database setup is incomplete. Apply the personal-account migration and try again.'}, 503); }
    console.error('API failure', error); return json({error: 'Database request failed.'}, 500);
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) return handleApi(request, env, url.pathname);
    if (['/', '/login'].includes(url.pathname.replace(/\/$/, '') || '/')) {
      const user = env.DB ? await actorFor(request, env.DB) : null;
      if (user) return Response.redirect(new URL('/studio', request.url), 302);
    }
    const path = routes[url.pathname.replace(/\/$/, '') || '/'] || url.pathname;
    const assetUrl = new URL(request.url); assetUrl.pathname = path;
    return env.ASSETS.fetch(new Request(assetUrl, request));
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(scheduledCleanup(env)); },
};
