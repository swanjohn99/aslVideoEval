import {HttpError} from './lms.js';
import {safeNext} from './app-auth.js';
import {sessionCookie} from './session.js';

const encoder = new TextEncoder();
const callbackPath = '/api/auth/microsoft/callback';
const stateCookieName = '__Host-still_microsoft_state';
const nextCookieName = '__Host-still_login_next';
const random = () => crypto.randomUUID().replaceAll('-', '');
const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const digest = async value => base64url(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const stateCookie = (value, age) => `${stateCookieName}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${age}`;
const getCookie = (req, name) => req.headers.get('Cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Malformed base64url');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), x => x.charCodeAt(0));
}
function config(req, env) {
  if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET || !env.APP_ORIGIN) throw new HttpError('Microsoft sign-in is not configured yet.', 503);
  const origin = new URL(env.APP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== new URL(req.url).origin) throw new HttpError('Open the configured app address to sign in.', 400);
  return origin.origin + callbackPath;
}
async function verifyIdToken(jwt, clientId, nonce) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length !== 3) throw new Error('Malformed token');
    const header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('Invalid signing algorithm');
    const tid = claims.tid;
    if (!/^[a-f0-9-]{36}$/i.test(tid || '') ||
        claims.iss !== `https://login.microsoftonline.com/${tid}/v2.0` ||
        claims.aud !== clientId || (claims.azp && claims.azp !== clientId) ||
        claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255)
      throw new Error('Invalid issuer/audience/nonce/subject');
    const now = Date.now() / 1000;
    if (!Number.isFinite(claims.exp) || claims.exp <= now ||
        !Number.isFinite(claims.iat) || claims.iat > now + 60 || claims.iat < now - 7200 ||
        (claims.nbf && claims.nbf > now + 60)) throw new Error('Expired token');
    // Trust only Microsoft's fixed key-discovery endpoint, never token-supplied URLs.
    const response = await fetch('https://login.microsoftonline.com/common/discovery/v2.0/keys', {redirect: 'manual'});
    if (!response.ok) throw new Error('Microsoft signing keys unavailable');
    const {keys} = await response.json();
    const jwk = keys?.find(k => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') &&
      (!k.alg || k.alg === 'RS256') &&
      (!k.issuer || k.issuer.replace('{tenantid}', tid) === claims.iss));
    if (!jwk) throw new Error('Unknown signing key');
    const key = await crypto.subtle.importKey('jwk', jwk, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), encoder.encode(parts[0] + '.' + parts[1])))
      throw new Error('Invalid signature');
    // Microsoft does not always provide an email. Avoid automatically interpreting
    // arbitrary profile strings as a verified email, especially for school tenants.
    const email = String(claims.email || claims.preferred_username || '').trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('No usable email address');
    return {subject: tid + ':' + claims.sub, email, name: String(claims.name || email).slice(0, 200)};
  } catch {
    throw new HttpError('Microsoft could not verify this sign-in. Please try again.', 401);
  }
}
async function createSession(db, identity) {
  let user = await db.prepare('SELECT * FROM users WHERE microsoft_sub=?').bind(identity.subject).first();
  if (!user) {
    // An email match alone is insufficient to link a Google or other identity.
    const conflict = await db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').bind(identity.email).first();
    if (conflict) throw new HttpError('An account already uses this email. Sign in with its existing provider; account linking is not enabled yet.', 409);
  }
  const id = user?.id || crypto.randomUUID(), now = Date.now(), sessionId = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,microsoft_sub,studio_view,submission_defaults_pending,onboarding_pending)
      VALUES(?,?,?,'','',?,?,?,'participating',1,1) ON CONFLICT(id) DO UPDATE SET
      email=excluded.email,display_name=excluded.display_name,microsoft_sub=excluded.microsoft_sub,email_verified_at=excluded.email_verified_at`)
      .bind(id, identity.email, identity.name, now, user?.created_at || now, identity.subject),
    db.prepare('UPDATE class_memberships SET user_id=? WHERE email=? COLLATE NOCASE AND user_id IS NULL').bind(id, identity.email),
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(sessionId, id, now + 7 * 86400000),
  ]);
  return sessionId;
}
export async function handleMicrosoftAuth(req, env, path) {
  if (req.method !== 'GET' || !['/api/auth/microsoft/start', callbackPath].includes(path))
    throw new HttpError('This sign-in action is unavailable.', 404);
  const redirectUri = config(req, env), url = new URL(req.url), db = env.DB;
  if (path.endsWith('/start')) {
    const now = Date.now(), ipHash = await digest(req.headers.get('CF-Connecting-IP') || 'unknown');
    const limit = await db.prepare(`INSERT INTO rate_limits(scope,subject,window_start,count) VALUES('microsoft-login',?,?,1)
      ON CONFLICT(scope,subject,window_start) DO UPDATE SET count=count+1 RETURNING count`)
      .bind(ipHash, Math.floor(now / 3600000) * 3600000).first();
    if (limit.count > 60) throw new HttpError('Too many sign-in attempts. Please try again later.', 429);
    const state = random(), verifier = random() + random(), nonce = random();
    await db.prepare('DELETE FROM oauth_states WHERE expires_at<=?').bind(now).run();
    await db.prepare('INSERT INTO oauth_states(state_hash,verifier,nonce,expires_at) VALUES(?,?,?,?)')
      .bind(await digest(state), verifier, nonce, now + 600000).run();
    const auth = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    auth.search = new URLSearchParams({client_id: env.MICROSOFT_CLIENT_ID, redirect_uri: redirectUri,
      response_type: 'code', response_mode: 'query', scope: 'openid profile email', state, nonce,
      prompt: 'select_account', code_challenge: await digest(verifier), code_challenge_method: 'S256'}).toString();
    const headers = new Headers({Location: auth.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'});
    headers.append('Set-Cookie', stateCookie(state, 600));
    const next = safeNext(url.searchParams.get('next'));
    if (next) headers.append('Set-Cookie', nextCookieName + '=' + encodeURIComponent(next) + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600');
    return new Response(null, {status: 302, headers});
  }
  const state = url.searchParams.get('state');
  if (!state || !getCookie(req, stateCookieName) || state !== getCookie(req, stateCookieName))
    throw new HttpError('This sign-in request is invalid or expired. Start again.', 400);
  const pending = await db.prepare('DELETE FROM oauth_states WHERE state_hash=? RETURNING *').bind(await digest(state)).first();
  if (!pending || pending.expires_at <= Date.now()) throw new HttpError('This sign-in request is invalid or expired. Start again.', 400);
  const headers = new Headers({'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Set-Cookie': stateCookie('', 0)});
  if (url.searchParams.has('error')) {
    headers.set('Location', new URL('/login?error=microsoft_cancelled', req.url).href);
    return new Response(null, {status: 302, headers});
  }
  const code = url.searchParams.get('code');
  if (!code) throw new HttpError('Microsoft did not return a sign-in code. Start again.', 400);
  let tokens;
  try {
    const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {method: 'POST', redirect: 'manual',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({code, client_id: env.MICROSOFT_CLIENT_ID, client_secret: env.MICROSOFT_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: pending.verifier})});
    if (!response.ok) throw new Error('Token exchange failed');
    tokens = await response.json();
  } catch { throw new HttpError('Microsoft sign-in could not finish. Please start again.', 401); }
  const identity = await verifyIdToken(tokens.id_token, env.MICROSOFT_CLIENT_ID, pending.nonce);
  const token = await createSession(db, identity);
  headers.append('Set-Cookie', sessionCookie(token));
  let next = null;
  try { next = safeNext(decodeURIComponent(getCookie(req, nextCookieName) || '')); } catch {}
  headers.append('Set-Cookie', nextCookieName + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  headers.set('Location', new URL(next || '/studio', req.url).href);
  return new Response(null, {status: 302, headers});
}
