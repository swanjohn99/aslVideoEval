import {handleLms, HttpError, scheduledCleanup, serveMedia} from './lms.js';
import {handleGoogleAuth} from './google-auth.js';
import {applications, appPermission, appFromPath, routeApplication, safeNext} from './app-auth.js';

const routes = {
  '/': '/cloud-portal.html', '/login': '/cloud-portal.html', '/signup': '/cloud-portal.html',
  '/classes': '/cloud-portal.html', '/quiz': '/quiz.html', '/studio': '/index.html', '/student': '/index.html',
  '/slide-recorder': '/slide-recorder/index.html',
};
const json = (body, status = 200, headers = {}) => Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});
export const sessionCookie = (token, maxAge) => `still_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
function publicUser(user) { return user && {id: user.id, email: user.email, display_name: user.display_name}; }
async function actorFor(req, db) {
  const token = req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
  if (!token) return null;
  return db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?').bind(token, Date.now()).first();
}
async function handleApi(req, env, path) {
  if (!env.DB) return json({error: 'D1 binding DB is not configured. Apply the personal-account migrations and bind a D1 database.'}, 503);
  try {
    const origin = req.headers.get('Origin');
    if (!['GET', 'HEAD'].includes(req.method) && origin && origin !== new URL(req.url).origin) throw new HttpError('Requests must come from this website.', 403);
    if (path.startsWith('/api/auth/google/')) return await handleGoogleAuth(req, env, path);
    const user = await actorFor(req, env.DB);
    if (path === '/api/auth/apps' && req.method === 'GET') {
      if (!user) throw new HttpError('Sign in is required.', 401);
      const result = {};
      for (const id of Object.keys(applications)) result[id] = {role: await appPermission(env.DB, user, id)};
      return json({apps: result});
    }
    if (path === '/api/auth/status' && req.method === 'GET') return json({user: publicUser(user), google_configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.APP_ORIGIN)});
    if (path === '/api/auth/logout' && req.method === 'POST') {
      const token = req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE id=?').bind(token).run();
      return new Response(null, {status: 204, headers: {'Set-Cookie': sessionCookie('', 0), 'Cache-Control': 'no-store'}});
    }
    if (path.startsWith('/api/auth/')) throw new HttpError('Use Google to sign in.', 404);
    if (!user) throw new HttpError('Sign in is required.', 401);
    if (path.startsWith('/media/')) return await serveMedia(req, env, user);
    return await handleLms(req, env, user, path);
  } catch (error) {
    if (error instanceof HttpError) return json({error: error.message}, error.status);
    if (error instanceof SyntaxError) return json({error: 'The request contains invalid JSON.'}, 400);
    if (String(error).includes('UNIQUE constraint')) return json({error: 'This Google account cannot be linked to that email address. Contact your class creator.'}, 409);
    if (/no such table|no such column|D1_ERROR.*table/i.test(String(error))) { console.error('D1 schema failure', error); return json({error: 'Database setup is incomplete. Apply the personal-account migrations and try again.'}, 503); }
    console.error('API failure', error); return json({error: 'The request could not be completed. Please try again.'}, 500);
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/feedback') {
      const params = new URLSearchParams();
      for (const key of ['view','class','unit']) if (url.searchParams.has(key)) params.set(key, url.searchParams.get(key));
      if (!params.has('view')) params.set('view', 'participating');
      const video = url.searchParams.get('video'); if (video) params.set('unit_video', video);
      return Response.redirect(new URL('/studio' + (params.size ? '?' + params : ''), request.url), 302);
    }
    // Local-only recorder: Google session required, no R2 / child Worker usage.
    const recorderPath = url.pathname === '/slide-recorder' || url.pathname.startsWith('/slide-recorder/');
    if (recorderPath) {
      const user = env.DB ? await actorFor(request, env.DB) : null;
      if (!user) {
        const page = ['/slide-recorder', '/slide-recorder/', '/slide-recorder/index.html'].includes(url.pathname);
        return page
          ? Response.redirect(new URL('/login?next=' + encodeURIComponent('/slide-recorder/'), url.origin), 302)
          : json({error: 'Sign in is required.'}, 401);
      }
      if (!['GET', 'HEAD'].includes(request.method)) return json({error: 'Method not allowed.'}, 405, {Allow: 'GET, HEAD'});
      if (url.pathname === '/slide-recorder') return Response.redirect(new URL('/slide-recorder/', url.origin), 308);
    }
    const app = appFromPath(url.pathname);
    if (app) {
      if (!env.DB) return json({error: 'Database unavailable.'}, 503);
      try { return await routeApplication(request, env, env.DB, await actorFor(request, env.DB)); }
      catch (error) { console.error('App gateway failure', error); return json({error: 'The application is temporarily unavailable.'}, 503); }
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) return handleApi(request, env, url.pathname);
    if (['/verify', '/forgot-password', '/reset-password'].includes(url.pathname)) return Response.redirect(new URL('/login', request.url), 302);
    if (['/', '/login', '/signup'].includes(url.pathname.replace(/\/$/, '') || '/')) {
      const user = env.DB ? await actorFor(request, env.DB) : null;
      if (user) return Response.redirect(new URL(safeNext(url.searchParams.get('next')) || '/studio', request.url), 302);
    }
    const path = routes[url.pathname.replace(/\/$/, '') || '/'] || url.pathname;
    const assetUrl = new URL(request.url); assetUrl.pathname = path;
    const assetResponse = await env.ASSETS.fetch(new Request(assetUrl, request));
    // Preserve a validated app destination across the Google OAuth round trip.
    if (url.pathname === '/login' && !request.headers.get('Cookie')?.includes('still_session=')) {
      const next = safeNext(url.searchParams.get('next'));
      if (next) {
        const response = new Response(assetResponse.body, assetResponse);
        response.headers.append('Set-Cookie', '__Host-still_login_next=' + encodeURIComponent(next) + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600');
        response.headers.set('Cache-Control', 'no-store');
        return response;
      }
    }
    return assetResponse;
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(scheduledCleanup(env)); },
};
