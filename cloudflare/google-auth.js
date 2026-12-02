import {HttpError} from './lms.js';
import {safeNext} from './app-auth.js';
import {sessionCookie} from './session.js';

const encoder = new TextEncoder();
const lifetime = 10 * 60000;
const callbackPath = '/api/auth/google/callback';
const stateCookieName = '__Host-still_google_state';
const nextCookieName = '__Host-still_login_next';
const random = () => crypto.randomUUID().replaceAll('-', '');
const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const digest = async value => base64url(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const stateCookie = (value, seconds) => `${stateCookieName}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${seconds}`;
function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid token encoding');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}
function configuration(req, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.APP_ORIGIN) throw new HttpError('Google sign-in is not configured yet.', 503);
  const origin = new URL(env.APP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== new URL(req.url).origin) throw new HttpError('Open the configured app address to sign in.', 400);
  return origin.origin + callbackPath;
}

// Only Google's fixed HTTPS endpoints supply keys and tokens. Never follow a URL from a JWT.
async function verifyIdentity(idToken, env, nonce) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw new Error('Invalid token');
    const header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid algorithm');
    const response = await fetch('https://www.googleapis.com/oauth2/v3/certs', {redirect: 'manual'});
    if (!response.ok) throw new Error('Signing keys unavailable');
    const keys = await response.json();
    const jwk = keys.keys?.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
    if (!jwk) throw new Error('Unknown signing key');
    const key = await crypto.subtle.importKey('jwk', jwk, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), encoder.encode(parts.slice(0, 2).join('.')))) throw new Error('Invalid signature');
    const now = Date.now() / 1000;
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
      || claims.aud !== env.GOOGLE_CLIENT_ID || (claims.azp && claims.azp !== env.GOOGLE_CLIENT_ID)
      || !Number.isFinite(claims.exp) || claims.exp <= now
      || !Number.isFinite(claims.iat) || claims.iat > now + 60 || claims.iat < now - 3600
      || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255
      || claims.email_verified !== true || typeof claims.email !== 'string') throw new Error('Invalid claims');
    const email = claims.email.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid email');
    return {...claims, email};
  } catch {
    throw new HttpError('Google could not verify this sign-in. Please try again.', 401);
  }
}

async function googleUser(db, identity) {
  let user = await db.prepare('SELECT * FROM users WHERE google_sub=?').bind(identity.sub).first();
  if (!user) {
    user = await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(identity.email).first();
    // Google is authoritative for Gmail and managed Workspace addresses. Do not
    // silently claim an existing account using an externally hosted email alone.
    if (user && (user.google_sub || !(identity.email.endsWith('@gmail.com') || identity.hd))) {
      throw new HttpError('This email is already linked to another sign-in. Contact your class creator.', 409);
    }
  }
  const id = user?.id || crypto.randomUUID(), now = Date.now();
  const displayName = String(identity.name || identity.email).trim().slice(0, 200) || identity.email;
  const sessionId = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,google_sub,studio_view,submission_defaults_pending,onboarding_pending)
      VALUES(?,?,?,'','',?,?,?,'participating',1,1) ON CONFLICT(id) DO UPDATE SET
      email=excluded.email,display_name=excluded.display_name,google_sub=excluded.google_sub,email_verified_at=excluded.email_verified_at`)
      .bind(id, identity.email, displayName, now, user?.created_at || now, identity.sub),
    db.prepare('UPDATE class_memberships SET user_id=? WHERE email=? COLLATE NOCASE AND user_id IS NULL').bind(id, identity.email),
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(sessionId, id, now + 7 * 86400000),
  ]);
  return sessionId;
}

export async function handleGoogleAuth(req, env, path) {
  if (req.method !== 'GET' || !['/api/auth/google/start', callbackPath].includes(path)) throw new HttpError('This sign-in action is unavailable.', 404);
  const redirectUri = configuration(req, env), url = new URL(req.url), db = env.DB;
  if (path === '/api/auth/google/start') {
    const now = Date.now(), ipHash = await digest(req.headers.get('CF-Connecting-IP') || 'unknown');
    const limit = await db.prepare(`INSERT INTO rate_limits(scope,subject,window_start,count) VALUES('google-login',?,?,1)
      ON CONFLICT(scope,subject,window_start) DO UPDATE SET count=count+1 RETURNING count`)
      .bind(ipHash, Math.floor(now / 3600000) * 3600000).first();
    if (limit.count > 60) throw new HttpError('Too many sign-in attempts. Please try again later.', 429);
    const state = random(), verifier = random() + random(), nonce = random();
    await db.prepare('DELETE FROM oauth_states WHERE expires_at<=?').bind(now).run();
    await db.prepare('INSERT INTO oauth_states(state_hash,verifier,nonce,expires_at) VALUES(?,?,?,?)')
      .bind(await digest(state), verifier, nonce, now + lifetime).run();
    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorization.search = new URLSearchParams({client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri,
      response_type: 'code', scope: 'openid email profile', state, nonce, prompt: 'select_account',
      code_challenge: await digest(verifier), code_challenge_method: 'S256'}).toString();
    const headers = new Headers({Location: authorization.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'});
    headers.append('Set-Cookie', stateCookie(state, 600));
    // The login page may have been opened with ?next=; the state cookie still
    // provides the browser binding for the OAuth callback.
    if (safeNext(url.searchParams.get('next'))) headers.append('Set-Cookie', nextCookieName + '=' + encodeURIComponent(safeNext(url.searchParams.get('next'))) + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600');
    return new Response(null, {status: 302, headers});
  }
  const state = url.searchParams.get('state');
  const browserState = req.headers.get('Cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(stateCookieName + '='))?.slice(stateCookieName.length + 1);
  if (!state || !browserState || state !== browserState) throw new HttpError('This sign-in request is invalid or expired. Start again.', 400);
  // DELETE RETURNING consumes the request atomically, including cancelled attempts.
  const pending = await db.prepare('DELETE FROM oauth_states WHERE state_hash=? RETURNING *').bind(await digest(state)).first();
  if (!pending || pending.expires_at <= Date.now()) throw new HttpError('This sign-in request is invalid or expired. Start again.', 400);
  const headers = new Headers({'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Set-Cookie': stateCookie('', 0)});
  if (url.searchParams.has('error')) {
    headers.set('Location', new URL('/login?error=google_cancelled', req.url).href);
    return new Response(null, {status: 302, headers});
  }
  const code = url.searchParams.get('code');
  if (!code) throw new HttpError('Google did not return a sign-in code. Start again.', 400);
  let tokens;
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', redirect: 'manual',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: pending.verifier})});
    if (!response.ok) throw new Error('Token exchange rejected');
    tokens = await response.json();
  } catch { throw new HttpError('Google sign-in could not finish. Please start again.', 401); }
  const identity = await verifyIdentity(tokens.id_token, env, pending.nonce);
  const token = await googleUser(db, identity);
  headers.append('Set-Cookie', sessionCookie(token));
  const rawNext = req.headers.get('Cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(nextCookieName + '='))?.slice(nextCookieName.length + 1);
  let next = null;
  try { next = safeNext(decodeURIComponent(rawNext || '')); } catch {}
  headers.append('Set-Cookie', nextCookieName + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  headers.set('Location', new URL(next || '/studio', req.url).href);
  return new Response(null, {status: 302, headers});
}
