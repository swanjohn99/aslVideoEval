import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

const clientId = 'test.apps.googleusercontent.com';
const pair = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
const jwk = {...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig'};
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function fixture({sharedContent=true}={}) {
  const codes = new Map();
  let exchanges = 0;
  const app = await personalCloudflareFixture({sharedContent,bindings: {GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: 'test-client-secret', APP_ORIGIN: 'https://personal.test'},
    outboundService: async request => {
      const url = new URL(request.url);
      if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({keys: [jwk]});
      assert.equal(url.href, 'https://oauth2.googleapis.com/token');
      exchanges++;
      const body = new URLSearchParams(await request.text()), item = codes.get(body.get('code'));
      assert.equal(body.get('client_id'), clientId);
      assert.equal(body.get('client_secret'), 'test-client-secret');
      assert.equal(body.get('redirect_uri'), 'https://personal.test/api/auth/google/callback');
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier')))).toString('base64url'), item.challenge);
      codes.delete(body.get('code'));
      if (item.rejected) return Response.json({error: 'invalid_grant'}, {status: 400});
      const now = Math.floor(Date.now() / 1000);
      const claims = {iss: 'https://accounts.google.com', aud: clientId, sub: 'google-user-1', email: 'learner@gmail.com',
        email_verified: true, name: 'Google Learner', iat: now, exp: now + 3600, nonce: item.nonce, ...item.claims};
      const content = `${encode({alg: 'RS256', kid: 'test-key', ...item.header})}.${encode(claims)}`;
      const signature = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(content))).toString('base64url');
      return Response.json({id_token: `${content}.${item.badSignature ? Buffer.alloc(256).toString('base64url') : signature}`});
    }});
  async function begin(options = {}) {
    const response = await app.api('/api/auth/google/start'+(options.next?'?'+new URLSearchParams({next:options.next}):''), {redirect: 'manual'});
    assert.equal(response.status, 302, await response.clone().text());
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(url.searchParams.get('scope'), 'openid email profile');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const cookie = response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    assert.match(response.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
    const code = crypto.randomUUID();
    codes.set(code, {nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge'), ...options});
    return {path: `/api/auth/google/callback?state=${url.searchParams.get('state')}&code=${code}`, cookie};
  }
  async function finish(attempt) { return app.api(attempt.path, {cookie: attempt.cookie, redirect: 'manual'}); }
  return {...app, begin, finish, exchanges: () => exchanges};
}
const sessionCookie = response => response.headers.getSetCookie().find(value => value.startsWith('still_session=')).split(';')[0];

test('Google sign-in creates a verified account without granting pending class access and starts a revocable session', async () => {
  const app = await fixture();
  try {
    const teacher = await app.account('teacher');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Google class'}}, 201);
    await app.db.prepare("UPDATE classes SET publication_state='published' WHERE id=?").bind(course.id).run();
    assert.equal((await app.api(`/api/classes/${course.id}/members`, {cookie:teacher.cookie,body:{emails:['learner@gmail.com']}})).status,410);
    await app.db.prepare('INSERT INTO class_memberships(id,class_id,email,created_at) VALUES(?,?,?,?)').bind('legacy-pending',course.id,'learner@gmail.com',Date.now()).run();
    const attempt = await app.begin(), response = await app.finish(attempt);
    assert.equal(response.status, 302, await response.clone().text());
    assert.equal(new URL(response.headers.get('location')).pathname, '/studio');
    assert.match(response.headers.getSetCookie().find(value => value.startsWith('still_session=')),
      /HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=604800/);
    const cookie = sessionCookie(response), status = await app.ok('/api/auth/status', {cookie});
    assert.equal(status.user.email, 'learner@gmail.com');
    assert.equal(status.user.display_name, 'Google Learner');
    const dashboard = await app.ok('/api/lms/dashboard', {cookie});
    assert.equal(dashboard.classes_participating.length,0);
    assert.equal((await app.db.prepare('SELECT user_id FROM class_memberships WHERE id=?').bind('legacy-pending').first()).user_id,null);
    const again = await app.finish(await app.begin());
    assert.equal((await app.ok('/api/auth/status', {cookie: sessionCookie(again)})).user.id, status.user.id);
    assert.equal((await app.finish(attempt)).status, 400, 'a completed callback cannot be replayed');
    const logout = await app.api('/api/auth/logout', {cookie, body: {}});
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('Set-Cookie'), /^still_session=;.*Max-Age=0/);
    assert.equal((await app.ok('/api/auth/status', {cookie})).user, null);
  } finally {await app.close();}
});

test('Google sign-in retains existing users and ownership, and binds later logins to Google subject', async () => {
  const app = await fixture();
  try {
    const existing = await app.account('legacy');
    await app.db.prepare('UPDATE users SET email=? WHERE id=?').bind('learner@gmail.com', existing.id).run();
    const course = await app.ok('/api/classes', {cookie: existing.cookie, body: {name: 'Existing class'}}, 201);
    let response = await app.finish(await app.begin());
    assert.equal(response.status, 302, await response.clone().text());
    assert.equal((await app.ok('/api/auth/status', {cookie: sessionCookie(response)})).user.id, existing.id);
    response = await app.finish(await app.begin({claims: {email: 'renamed@gmail.com'}}));
    const dashboard = await app.ok('/api/lms/dashboard', {cookie: sessionCookie(response)});
    assert.equal(dashboard.user.id, existing.id);
    assert.equal(dashboard.user.email, 'renamed@gmail.com');
    assert.equal(dashboard.classes_teaching[0].id, course.id);
    response = await app.finish(await app.begin({claims: {sub: 'different-google-user', email: 'renamed@gmail.com'}}));
    assert.equal(response.status, 409, 'another Google subject cannot take over the same email');
  } finally {await app.close();}
});

test('Google sign-in rejects incorrect, missing, expired, and replayed browser state before exchanging codes', async () => {
  const app = await fixture();
  try {
    const attempt = await app.begin();
    assert.equal((await app.api(attempt.path, {redirect: 'manual'})).status, 400);
    assert.equal((await app.finish({...attempt, cookie: '__Host-still_google_state=wrong'})).status, 400);
    assert.equal(app.exchanges(), 0);
    await app.db.prepare('UPDATE oauth_states SET expires_at=0').run();
    assert.equal((await app.finish(attempt)).status, 400);
    const cancelled = await app.begin();
    cancelled.path = cancelled.path.replace(/&code=.*/, '&error=access_denied');
    const response = await app.finish(cancelled);
    assert.equal(response.status, 302);
    assert.equal(new URL(response.headers.get('location')).search, '?error=google_cancelled');
    assert.equal((await app.finish(cancelled)).status, 400);
    assert.equal(app.exchanges(), 0);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM sessions').first()).n, 0);
  } finally {await app.close();}
});

test('Google sign-in rejects forged tokens and invalid identity claims without creating sessions', async t => {
  const app = await fixture();
  try {
    const invalid = [
      ['bad signature', {badSignature: true}], ['wrong algorithm', {header: {alg: 'none'}}],
      ['unknown key', {header: {kid: 'untrusted'}}], ['wrong issuer', {claims: {iss: 'https://evil.test'}}],
      ['wrong audience', {claims: {aud: 'another-client'}}], ['wrong authorized party', {claims: {azp: 'another-client'}}],
      ['expired token', {claims: {exp: 1}}], ['future token', {claims: {iat: Date.now() / 1000 + 3600}}],
      ['wrong nonce', {claims: {nonce: 'wrong'}}], ['missing subject', {claims: {sub: ''}}],
      ['unverified email', {claims: {email_verified: false}}], ['malformed email', {claims: {email: 'bad'}}],
      ['failed exchange', {rejected: true}],
    ];
    for (const [name, options] of invalid) await t.test(name, async () => {
      const response = await app.finish(await app.begin(options));
      assert.equal(response.status, 401, await response.text());
    });
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM users').first()).n, 0);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM sessions').first()).n, 0);
  } finally {await app.close();}
});

test('external email cannot claim an existing account, legacy password endpoints are disabled, and cross-origin writes are denied', async () => {
  const app = await fixture();
  try {
    const existing = await app.account('external');
    const response = await app.finish(await app.begin({claims: {email: existing.email}}));
    assert.equal(response.status, 409);
    for (const action of ['signup', 'login', 'verify', 'forgot-password', 'reset-password', 'change-password']) {
      assert.equal((await app.api(`/api/auth/${action}`, {body: {}})).status, 404);
    }
    assert.equal((await app.api('/api/auth/logout', {cookie: existing.cookie, body: {}, headers: {Origin: 'https://evil.test'}})).status, 403);
  } finally {await app.close();}
});

test('missing Google configuration prevents sign-in with a clear status', async () => {
  const app = await personalCloudflareFixture();
  try {
    assert.equal((await app.ok('/api/auth/status')).google_configured, false);
    assert.equal((await app.api('/api/auth/google/start', {redirect: 'manual'})).status, 503);
    assert.match(await (await app.api('/login')).text(), /Continue with Google/);
  } finally {await app.close();}
});

test('google invitation survives signup and onboarding',async t=>{
  const app=await fixture({sharedContent:true});t.after(()=>app.close());
  const invitation='/invite?code='+'a'.repeat(32);
  const response=await app.finish(await app.begin({next:invitation}));
  assert.equal(response.status,302);
  const returned=new URL(response.headers.get('location'));
  assert.equal(returned.pathname+returned.search,invitation);
  const cookie=response.headers.getSetCookie().find(value=>value.startsWith('still_session=')).split(';')[0];
  const welcome=await app.api(invitation,{cookie,redirect:'manual'});
  assert.equal(welcome.status,302);
  const url=new URL(welcome.headers.get('location'));
  assert.equal(url.pathname,'/welcome');
  assert.equal(url.searchParams.get('next'),invitation);
  await app.ok('/api/lms/studio-view',{cookie,method:'PUT',body:{view:'participating'}});
  const next=await app.api(url.pathname+url.search,{cookie,redirect:'manual'});
  assert.equal(new URL(next.headers.get('location')).pathname+new URL(next.headers.get('location')).search,invitation);
  assert.equal((await app.api(invitation,{cookie})).status,200);
});
