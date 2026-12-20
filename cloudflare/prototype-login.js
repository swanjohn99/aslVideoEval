import {sessionCookie} from './session.js';

export const PROTOTYPE_LOGIN_ORIGIN = 'https://clipresponse-prototype.michelle-boruah.workers.dev';
export const PROTOTYPE_SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const json = (body, status = 200, headers = {}) =>
  Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});

function isPrototypeLoginLinksConfigured(env) {
  return env?.APP_ORIGIN === PROTOTYPE_LOGIN_ORIGIN && env?.PROTOTYPE_LOGIN_LINKS_ENABLED === '1';
}

export function isPrototypeLoginEnabled(req, env) {
  return new URL(req.url).origin === PROTOTYPE_LOGIN_ORIGIN && isPrototypeLoginLinksConfigured(env);
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function handlePrototypeLoginPage(req, env) {
  if (!isPrototypeLoginEnabled(req, env)) return null;
  if (!['GET', 'HEAD'].includes(req.method)) return json({error: 'Method not allowed.'}, 405, {Allow: 'GET, HEAD'});
  const assetUrl = new URL(req.url);
  assetUrl.pathname = '/prototype-login.html';
  const asset = await env.ASSETS.fetch(new Request(assetUrl, req));
  const headers = new Headers(asset.headers);
  headers.set('Cache-Control', 'no-store, max-age=0');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(asset.body, {status: asset.status, statusText: asset.statusText, headers});
}

export async function handlePrototypeLogin(req, env) {
  if (!isPrototypeLoginEnabled(req, env)) return null;
  if (req.method !== 'POST') return json({error: 'Method not allowed.'}, 405, {Allow: 'POST'});
  if (req.headers.get('Origin') !== PROTOTYPE_LOGIN_ORIGIN) {
    return json({error: 'Requests must come from this website.'}, 403);
  }
  if (!env.DB) return json({error: 'Database unavailable.'}, 503);

  let body;
  try { body = await req.json(); }
  catch { return json({error: 'The request contains invalid JSON.'}, 400); }

  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!TOKEN_PATTERN.test(token)) {
    return json({error: 'This sign-in link is invalid or has expired.'}, 401);
  }

  const now = Date.now();
  const tokenHash = await sha256Hex(token);
  const consumed = await env.DB.prepare(
    'DELETE FROM prototype_login_tokens WHERE token_hash=? AND expires_at>? RETURNING user_id'
  ).bind(tokenHash, now).first();
  if (!consumed?.user_id) {
    return json({error: 'This sign-in link is invalid or has expired.'}, 401);
  }

  const user = await env.DB.prepare(
    'SELECT id,email,display_name,studio_view FROM users WHERE id=?'
  ).bind(consumed.user_id).first();
  if (!user) {
    return json({error: 'This sign-in link is invalid or has expired.'}, 401);
  }

  const sessionId = crypto.randomUUID();
  const expiresAt = now + PROTOTYPE_SESSION_MAX_AGE_SECONDS * 1000;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND expires_at<=?').bind(user.id, now),
    env.DB.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(sessionId, user.id, expiresAt),
  ]);

  return json(
    {user: {id: user.id, email: user.email, display_name: user.display_name, studio_view: user.studio_view}},
    200,
    {'Set-Cookie': sessionCookie(sessionId, PROTOTYPE_SESSION_MAX_AGE_SECONDS)}
  );
}
