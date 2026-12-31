import {refreshLibrary2Feedback} from './response-comment-blobs.js';
import {handleClasses, classesPage} from './classes-data/routes.js';
import {handleGrant} from './grant.js';
import {classInvitationRoute} from './class-invitations.js';
import {PROTECTED_RELEASE_ASSETS} from './protected-release-assets.js';
import {SharedContentError} from './shared-content.js';
import {submissionDefaults,persistSubmissionDefaults} from './submission-defaults.js';
import {handleLms, HttpError, scheduledCleanup, serveMedia} from './lms.js';
import {handleGoogleAuth} from './google-auth.js';
import {handleMicrosoftAuth} from './microsoft-auth.js';
import {handleStagingTestAuth} from './staging-test-auth.js';
import {handlePrototypeLogin, handlePrototypeLoginPage, isPrototypeLoginEnabled} from './prototype-login.js';
import {applications, appPermission, appFromPath, routeApplication, safeNext} from './app-auth.js';
import {actorFor, deleteSession, sessionCookie} from './session.js';
import {CONTENT_LIFECYCLE_CONTRACTS} from '../shared/lifecycle-contracts.js';
import {lifecycleLog,lifecycleErrorCode} from './lifecycle-observability.js';
import {createD1MetricsCollector,instrumentD1} from './d1-metrics.js';

const routes = {
  '/grant': '/grant.html', '/invite': '/class-invitation.html',
  '/': '/cloud-portal.html', '/login': '/cloud-portal.html', '/signup': '/cloud-portal.html',
  '/welcome': '/welcome.html', '/library': '/library.html', '/library2': '/library.html', '/studio': '/index.html', '/student': '/index.html',
  '/help': '/help.html', '/slide-recorder': '/slide-recorder/index.html',
};
const RELEASE_HEADER = 'X-ClipResponse-Release';
const json = (body, status = 200, headers = {}) => Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});
function withReleaseHeader(response, env) {
  const releaseId = env?.LIFECYCLE_RELEASE_ID;
  if (!releaseId || !response || response.status === 101) return response;
  if (response.headers.get(RELEASE_HEADER) === releaseId) return response;
  const headers = new Headers(response.headers);
  headers.set(RELEASE_HEADER, releaseId);
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
function publicUser(user) { return user && {id: user.id, email: user.email, display_name: user.display_name,studio_view:user.studio_view,onboarding_pending:Boolean(user.onboarding_pending),...submissionDefaults(user)}; }
async function handleApi(req, env, path) {
  if (!env.DB) return json({error: 'D1 binding DB is not configured. Apply the personal-account migrations and bind a D1 database.'}, 503);
  try {
    if(path==='/api/lifecycle/release'&&req.method==='GET'){
      // Protected HTML requires authentication at its normal URL. Verify the
      // actual bound asset without exposing a new unauthenticated HTML route.
      const protected_assets={};
      for(const path of PROTECTED_RELEASE_ASSETS){
      const asset=await env.ASSETS.fetch(new Request(new URL(path,req.url)));
      if(!asset.ok)throw new Error('Release asset unavailable.');
      const digest=await crypto.subtle.digest('SHA-256',await asset.arrayBuffer());
      const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      protected_assets[path]=hash;
      }
      return json({release_id:env.LIFECYCLE_RELEASE_ID||null,schema_fingerprint:env.LIFECYCLE_SCHEMA_FINGERPRINT||null,
        resource_fingerprint:env.LIFECYCLE_RESOURCE_FINGERPRINT||null,protected_assets,
        contracts:CONTENT_LIFECYCLE_CONTRACTS});
    }
    const origin = req.headers.get('Origin');
    if (!['GET', 'HEAD'].includes(req.method) && origin && origin !== new URL(req.url).origin) throw new HttpError('Requests must come from this website.', 403);
    if (path.startsWith('/api/auth/google/')) return await handleGoogleAuth(req, env, path);
    if (path.startsWith('/api/auth/microsoft/')) return await handleMicrosoftAuth(req, env, path);
    const user = await actorFor(req, env.DB);
    if (path === '/api/grant') return await handleGrant(req, env.DB, user);
    if (path === '/api/auth/apps' && req.method === 'GET') {
      if (!user) throw new HttpError('Sign in is required.', 401);
      const result = {};
      for (const id of Object.keys(applications)) result[id] = {role: await appPermission(env.DB, user, id)};
      return json({apps: result});
    }
    if (path === '/api/auth/status' && req.method === 'GET') return json({user: publicUser(user), google_configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.APP_ORIGIN), microsoft_configured: Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET && env.APP_ORIGIN), prototype_login_links_configured: isPrototypeLoginEnabled(req, env)});
    if (path === '/api/auth/submission-defaults' && ['POST','PUT'].includes(req.method)) {
      if (!user) throw new HttpError('Sign in is required.',401);
      try{return json(await persistSubmissionDefaults(env.DB,user,await req.json(),req.method==='POST'));}
      catch(error){if(error instanceof RangeError)throw new HttpError(error.message);throw error;}
    }
    if (path === '/api/auth/logout' && req.method === 'POST') {
      await deleteSession(req, env.DB);
      return new Response(null, {status: 204, headers: {'Set-Cookie': sessionCookie('', 0), 'Cache-Control': 'no-store'}});
    }
    const optionalAuth = await handleOptionalAuthRoute(req, env, path);
    if (optionalAuth) {
      return optionalAuth;
    }
    if (path.startsWith('/api/auth/')) throw new HttpError('Use Google or Microsoft to sign in.', 404);
    if (!user) throw new HttpError('Sign in is required.', 401);
    const invitation=await classInvitationRoute(req,env,user,path);
    if(invitation)return invitation;
    if (path.startsWith('/media/')) return await serveMedia(req, env, user);
    return await handleLms(req, env, user, path);
  } catch (error) {
    if(String(error).includes('LIFECYCLE_MAINTENANCE'))return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'Lifecycle writes are temporarily unavailable. Your local work is retained.'}},503);
    if(error.code&&Number.isInteger(error.status))return json({error:{code:error.code,message:error.message,...(error.conflicting_ids?{conflicting_ids:error.conflicting_ids}:{})}},error.status);
    if(String(error).includes('PARTICIPATION_CLOSED'))return json({error:{code:'PARTICIPATION_CLOSED',message:'This participation window is closed.'}},409);
    if(String(error).includes('Use the content lifecycle Delete action'))return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'Use the content lifecycle Delete action.'}},426);
    const responseCode=['ASSIGNMENT_REPLACED','SUBMISSION_LOCKED','GROUP_CHANGED','REPLACEMENT_POLICY_REQUIRED','MISSING_REQUIRED_RESPONSE'].find(code=>String(error).includes(code));
    if(responseCode)return json({error:{code:responseCode,message:responseCode==='ASSIGNMENT_REPLACED'?'Your teacher replaced this assignment. Your local work has been retained.':responseCode==='MISSING_REQUIRED_RESPONSE'?'Required response components have not all been submitted.':'This response changed or is locked. Refresh before continuing.'}},409);
    if (error instanceof HttpError || error instanceof SharedContentError) return json({error:error.message,...(error.code?{code:error.code}:{})},error.status);
    if (error instanceof SyntaxError) return json({error: 'The request contains invalid JSON.'}, 400);
    if (String(error).includes('UNIQUE constraint')) return json({error: 'This account cannot be linked to that email address. Contact your class creator.'}, 409);
    if (/no such table|no such column|D1_ERROR.*table/i.test(String(error))) { lifecycleLog('lifecycle.schema.failed',{code:'SCHEMA_INCOMPLETE'}); return json({error: 'Database setup is incomplete. Apply the personal-account migrations and try again.'}, 503); }
    lifecycleLog('lifecycle.api.failed',{code:lifecycleErrorCode(error)}); return json({error: 'The request could not be completed. Please try again.'}, 500);
  }
}
async function handleRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/release') {
    if (!['GET', 'HEAD'].includes(request.method)) return json({error: 'Method not allowed.'}, 405, {Allow: 'GET, HEAD'});
    const body = request.method === 'HEAD' ? null : JSON.stringify({release_id: env.LIFECYCLE_RELEASE_ID || null,server_now:Date.now()});
    const headers = {'Cache-Control': 'no-store, max-age=0', 'Content-Type': 'application/json; charset=utf-8'};
    if (env.LIFECYCLE_RELEASE_ID) headers[RELEASE_HEADER] = env.LIFECYCLE_RELEASE_ID;
    return new Response(body, {status: 200, headers});
  }
  if (env.LIFECYCLE_RELEASE_ID && url.pathname.startsWith('/api/') && url.pathname !== '/api/auth/logout' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const clientRelease = request.headers.get(RELEASE_HEADER);
    if (clientRelease && clientRelease !== env.LIFECYCLE_RELEASE_ID) {
      return json({
        error: {
          code: 'CLIENT_UPDATE_REQUIRED',
          message: 'A new version of ClipResponse is available. Reloading to update.',
        },
        release_id: env.LIFECYCLE_RELEASE_ID,
      }, 426, {[RELEASE_HEADER]: env.LIFECYCLE_RELEASE_ID});
    }
  }
  if (url.pathname === '/api/classes-data' || url.pathname.startsWith('/api/classes-data/')) {
    const user = env.DB ? await actorFor(request, env.DB) : null;
    return handleClasses(request, env, user, url.pathname);
  }
  if (['/classes2','/classes2/','/classes2.html'].includes(url.pathname)) return Response.redirect(new URL('/classes'+url.search,url.origin),302);
  if (['/classes','/classes/','/classes.html'].includes(url.pathname)) return classesPage(request,env,actorFor);
  if (url.pathname === '/feedback') {
    const params = new URLSearchParams();
    for (const key of ['view','class','unit']) if (url.searchParams.has(key)) params.set(key, url.searchParams.get(key));
    if (!params.has('view')) params.set('view', 'participating');
    const video = url.searchParams.get('video'); if (video) params.set('unit_video', video);
    return Response.redirect(new URL('/studio' + (params.size ? '?' + params : ''), request.url), 302);
  }
  // Local-only recorder: authenticated session required, no R2 / child Worker usage.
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
    catch (error) { lifecycleLog('lifecycle.gateway.failed',{code:lifecycleErrorCode(error)}); return json({error: 'The application is temporarily unavailable.'}, 503); }
  }
  const directResponse = handleApiOrPrototype(request, env, url.pathname);
  if (directResponse) return directResponse;
  if (['/invite','/invite/','/class-invitation.html'].includes(url.pathname)) {
    if(!env.DB)return json({error:'Database unavailable.'},503);
    if(!['GET','HEAD'].includes(request.method))return json({error:'Method not allowed.'},405);
    const destination='/invite?'+new URLSearchParams({code:url.searchParams.get('code')||''});
    const user=await actorFor(request,env.DB);
    if(!user)return Response.redirect(new URL('/login?'+new URLSearchParams({next:destination}),url.origin),302);
    if(user.onboarding_pending)return Response.redirect(new URL('/welcome?'+new URLSearchParams({next:destination}),url.origin),302);
    if(url.pathname!=='/invite')return Response.redirect(new URL(destination,url.origin),302);
  }
  if (['/grant','/grant/','/grant.html'].includes(url.pathname)) {
    if(!env.DB)return json({error:'Database unavailable.'},503);
    const user=await actorFor(request,env.DB);
    if(!user)return Response.redirect(new URL('/login?next='+encodeURIComponent('/grant'+url.search),url.origin),302);
    if(user.onboarding_pending)return Response.redirect(new URL('/welcome',url.origin),302);
  }
  if (['/library2','/library2/','/library','/library/','/library.html'].includes(url.pathname) && env.DB) {
    const user=await actorFor(request,env.DB);
    if(!user)return Response.redirect(new URL('/login?next='+encodeURIComponent(url.pathname+url.search),url.origin),302);
  }
  if (['/verify', '/forgot-password', '/reset-password'].includes(url.pathname)) return Response.redirect(new URL('/login', request.url), 302);
  if (['/', '/login', '/signup'].includes(url.pathname.replace(/\/$/, '') || '/')) {
    const user = env.DB ? await actorFor(request, env.DB) : null;
    if (user) return Response.redirect(new URL(safeNext(url.searchParams.get('next')) || '/studio', request.url), 302);
  }
  let studioShellUser = null;
  if (['/studio','/student','/index.html','/cloud-portal.html','/library2','/library2/','/library','/library/','/library.html','/welcome','/welcome.html'].includes(url.pathname.replace(/\/$/, '') || '/') && env.DB) {
    const user = await actorFor(request,env.DB);
    studioShellUser = user;
    const welcome = ['/welcome','/welcome.html'].includes(url.pathname.replace(/\/$/, ''));
    const next=safeNext(url.searchParams.get('next'));
    const invitationNext=next&&new URL(next,url.origin).pathname==='/invite'?next:null;
    if (welcome && !user) return Response.redirect(new URL(invitationNext?'/login?'+new URLSearchParams({next:invitationNext}):'/login',url.origin),302);
    if (user?.onboarding_pending && !welcome) return Response.redirect(new URL('/welcome',url.origin),302);
    if (welcome && user && !user.onboarding_pending) return Response.redirect(new URL(invitationNext||'/studio',url.origin),302);
  }
  const path = routes[url.pathname.replace(/\/$/, '') || '/'] || url.pathname;
  const assetUrl = new URL(request.url); assetUrl.pathname = path;
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl, request));
  // Preserve a validated app destination across the Google OAuth round trip.
  if (['/login','/signup'].includes(url.pathname)) {
    const next = safeNext(url.searchParams.get('next'));
    if (next) {
      const response = new Response(assetResponse.body, assetResponse);
      response.headers.append('Set-Cookie', '__Host-still_login_next=' + encodeURIComponent(next) + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600');
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('Referrer-Policy','no-referrer');
      return response;
    }
  }
  // Embed the authenticated account identity in the Studio shell so IndexedDB
  // hydrates without waiting on an extra /api/auth/status round-trip.
  if (request.method === 'GET' && assetResponse.ok && (path === '/index.html' || path === '/library.html') &&
      studioShellUser && !studioShellUser.submission_defaults_pending) {
    const escaped = JSON.stringify(publicUser(studioShellUser))
      .replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
    const html = (await assetResponse.text())
      .replace(path === '/library.html' ? 'name="library-user" content=""' : 'name="studio-user" content=""', () => `name="${path === '/library.html' ? 'library-user' : 'studio-user'}" content="${escaped}"`);
    const headers = new Headers(assetResponse.headers);
    for (const name of ['Content-Length', 'Content-Encoding', 'ETag', 'Last-Modified']) headers.delete(name);
    headers.set('Cache-Control', 'private, no-store, max-age=0');
    return new Response(html, {status: assetResponse.status, headers});
  }
  // Studio JS/CSS modules must always revalidate after a deploy. Otherwise a
  // browser may run an obsolete app.js even when the Worker deployment succeeded.
  // The lifecycle manifest is also release-sensitive and must never be cached.
  if (path === '/lifecycle-release.json' || ['/studio', '/student', '/index.html'].includes(url.pathname) ||
      /\.(?:js|mjs|css|html)$/.test(path)) {
    const response = new Response(assetResponse.body, assetResponse);
    response.headers.set('Cache-Control', 'no-store, max-age=0');
    return response;
  }
  return assetResponse;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const trackD1 = Boolean(env?.DB && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')));
    if (!trackD1) return withReleaseHeader(await handleRequest(request, env), env);
    const highReadThreshold = Number(env.D1_HIGH_READ_THRESHOLD) > 0 ? Number(env.D1_HIGH_READ_THRESHOLD) : undefined;
    const collector = createD1MetricsCollector({route: url.pathname, method: request.method, highReadThreshold});
    const instrumentedEnv = {...env, DB: instrumentD1(env.DB, collector)};
    const response = await handleRequest(request, instrumentedEnv);
    collector.logIfExpensive();
    return withReleaseHeader(collector.attachHeaders(response), env);
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(scheduledCleanup(env)); ctx.waitUntil(refreshLibrary2Feedback(env.DB)); },
};
async function handleOptionalAuthRoute(req, env, path) {
  if (path === '/api/auth/prototype-login') return handlePrototypeLogin(req, env);
  if (path === '/api/auth/test-session') return handleStagingTestAuth(req, env);
  return null;
}
function handleApiOrPrototype(request, env, pathname) {
  if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) return handleApi(request, env, pathname);
  if (['/prototype-login', '/prototype-login/', '/prototype-login.html'].includes(pathname)) {
    return handlePrototypeLoginPage(request, env).then(res => res || new Response('Not found', {status: 404, headers: {'Cache-Control': 'no-store'}}));
  }
  return null;
}

