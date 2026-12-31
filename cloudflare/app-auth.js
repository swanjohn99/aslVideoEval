// Shared authentication/authorization gateway for independently deployed applications.
// All checks take place on the server; child Workers MUST verify signed assertions.
import {HttpError} from './lms.js';

export const applications = Object.freeze({
  recorder: {binding: 'RECORDER', policy: 'authenticated'},
});
const encoder = new TextEncoder();
const b64 = data => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = str => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - str.length % 4) % 4)), x => x.charCodeAt(0));

export function appFromPath(path) {
  const match = /^\/([a-z][a-z0-9-]*)(?:\/|$)/.exec(path);
  return match && Object.hasOwn(applications, match[1]) ? match[1] : null;
}
export function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f]/.test(value)) return null;
  try {
    const url = new URL(value, 'https://internal.invalid');
    return url.origin === 'https://internal.invalid' && (appFromPath(url.pathname) || url.pathname === '/classes' || url.pathname === '/invite' || url.pathname === '/grant' || url.pathname === '/grant/' || url.pathname === '/library2' || url.pathname === '/library2/' || url.pathname === '/library' || url.pathname === '/library/' || url.pathname === '/slide-recorder' || url.pathname.startsWith('/slide-recorder/')) ? url.pathname + url.search + url.hash : null;
  } catch { return null; }
}
export async function appPermission(db, user, app) {
  const config = applications[app];
  if (!config || !user) return null;
  const grant = await db.prepare('SELECT role FROM app_grants WHERE user_id=? AND app_id=?').bind(user.id, app).first();
  if (grant?.role === 'blocked') return null;
  if (grant?.role === 'admin' || grant?.role === 'member') return grant.role;
  return config.policy === 'authenticated' ? 'member' : null;
}
async function hmac(secret, content) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
  return b64(await crypto.subtle.sign('HMAC', key, encoder.encode(content)));
}
export async function signAssertion(secret, principal) {
  if (!secret || secret.length < 32) throw new HttpError('App gateway signing key is not configured.', 503);
  const token = b64(encoder.encode(JSON.stringify(principal)));
  return {token, signature: await hmac(secret, token)};
}
export async function verifyAssertion(secret, token, signature, request, app, now = Date.now()) {
  if (!secret || secret.length < 32 || !token || !signature || !/^[A-Za-z0-9_-]+$/.test(token) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  // Compare the MAC with WebCrypto, without a timing-sensitive string comparison.
  try {
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
    if (!await crypto.subtle.verify('HMAC', key, unb64(signature), encoder.encode(token))) return null;
  } catch { return null; }
  try {
    const claim = JSON.parse(new TextDecoder().decode(unb64(token)));
    if (claim.app !== app || claim.method !== request.method || claim.path !== new URL(request.url).pathname
        || !Number.isFinite(claim.iat) || Math.abs(now - claim.iat) > 30000 || !claim.sub || !claim.email
        || !['member','admin'].includes(claim.role)) return null;
    return claim;
  } catch { return null; }
}
export async function routeApplication(request, env, db, user) {
  const url = new URL(request.url), app = appFromPath(url.pathname);
  if (!app) return null;
  if (!user) {
    if (request.method === 'GET' && !url.pathname.startsWith('/api/')) {
      return Response.redirect(new URL('/login?next=' + encodeURIComponent(url.pathname + url.search), url.origin), 302);
    }
    return Response.json({error: 'Sign in is required.'}, {status: 401});
  }
  const role = await appPermission(db, user, app);
  if (!role) return Response.json({error: 'Access to this application is denied.'}, {status: 403});
  const binding = env[applications[app].binding];
  if (!binding || !env.APP_GATEWAY_SECRET) return Response.json({error: 'This application is not deployed on this environment.'}, {status: 503});
  const origin = request.headers.get('Origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin && origin !== url.origin) {
    return Response.json({error: 'Requests must come from this website.'}, {status: 403});
  }
  const claim = {sub: user.id, email: user.email, name: user.display_name, app, role, method: request.method, path: url.pathname, iat: Date.now()};
  const assertion = await signAssertion(env.APP_GATEWAY_SECRET, claim);
  const headers = new Headers(request.headers);
  headers.delete('cookie'); headers.delete('authorization'); headers.delete('x-platform-assertion'); headers.delete('x-platform-signature');
  headers.set('x-platform-assertion', assertion.token);
  headers.set('x-platform-signature', assertion.signature);
  const upstream = new Request(request, {headers});
  const response = await binding.fetch(upstream);
  const result = new Response(response.body, response);
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}
