import {sessionCookie} from './session.js';

export const STAGING_TEST_AUTH_ORIGIN = 'https://clipresponse-staging.michelle-boruah.workers.dev';
export const TEST_SESSION_MAX_AGE_SECONDS = 60 * 60;

const encoder = new TextEncoder();
const json = (body, status = 200, headers = {}) =>
  Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});

export function isStagingTestAuthEnabled(req, env) {
  return new URL(req.url).origin === STAGING_TEST_AUTH_ORIGIN
    && env.APP_ORIGIN === STAGING_TEST_AUTH_ORIGIN
    && env.STAGING_TEST_AUTH_ENABLED === '1'
    && typeof env.STAGING_TEST_AUTH_SECRET === 'string'
    && env.STAGING_TEST_AUTH_SECRET.length >= 32;
}

async function secretMatches(expected, provided) {
  if (typeof provided !== 'string' || !provided) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(expected), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
  const expectedMac = await crypto.subtle.sign('HMAC', key, encoder.encode(expected));
  return crypto.subtle.verify('HMAC', key, expectedMac, encoder.encode(provided));
}

function testTeacherAccount(env) {
  const configured = String(env.CLASSES_DATA_TEACHER_IDS || '').trim();
  const id = configured && !configured.includes(',') ? configured : 'staging-test-teacher';
  return {
    id,
    email: 'staging-test-teacher@clipresponse.invalid',
    display_name: 'Staging Test Teacher',
  };
}

export async function handleStagingTestAuth(req, env) {
  if (!isStagingTestAuthEnabled(req, env)) return null;
  if (req.method !== 'POST') return json({error: 'Method not allowed.'}, 405, {Allow: 'POST'});
  if (!env.DB) return json({error: 'Database unavailable.'}, 503);

  const auth = req.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!match || !await secretMatches(env.STAGING_TEST_AUTH_SECRET, match[1])) {
    return json({error: 'Invalid test authentication credentials.'}, 401);
  }

  let body = {};
  const raw = await req.text();
  if (raw.trim()) {
    try { body = JSON.parse(raw); }
    catch { return json({error: 'The request contains invalid JSON.'}, 400); }
  }
  const roleKey = body?.user === undefined ? 'teacher' : String(body.user);
  if (roleKey !== 'teacher') {
    return json({error: 'Unknown preconfigured test user.'}, 400);
  }

  const account = testTeacherAccount(env);
  const now = Date.now();
  const sessionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,studio_view,submission_defaults_pending,onboarding_pending)
       VALUES(?,?,?,'','',?,?,'teaching',0,0)
       ON CONFLICT(id) DO UPDATE SET studio_view='teaching',onboarding_pending=0`
    ).bind(account.id, account.email, account.display_name, now, now),
    env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND expires_at<=?').bind(account.id, now),
    env.DB.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)')
      .bind(sessionId, account.id, now + TEST_SESSION_MAX_AGE_SECONDS * 1000),
  ]);

  return json(
    {user: {id: account.id, email: account.email, display_name: account.display_name}},
    200,
    {'Set-Cookie': sessionCookie(sessionId, TEST_SESSION_MAX_AGE_SECONDS)}
  );
}
