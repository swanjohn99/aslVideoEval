import {sessionCookie} from './session.js';

export const STAGING_TEST_AUTH_ORIGIN = 'https://clipresponse-staging.michelle-boruah.workers.dev';
export const TEST_SESSION_MAX_AGE_SECONDS = 60 * 60;

const encoder = new TextEncoder();
const json = (body, status = 200, headers = {}) =>
  Response.json(body, {status, headers: {'Cache-Control': 'no-store', ...headers}});

function testTeacherEmail(env) {
  const email = String(env.STAGING_TEST_TEACHER_EMAIL || '').trim().toLowerCase();
  return email && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function configuredSecret(env) {
  return String(env.STAGING_TEST_AUTH_SECRET || '').trim();
}

export function isStagingTestAuthEnabled(req, env) {
  return new URL(req.url).origin === STAGING_TEST_AUTH_ORIGIN
    && env.APP_ORIGIN === STAGING_TEST_AUTH_ORIGIN
    && env.STAGING_TEST_AUTH_ENABLED === '1'
    && configuredSecret(env).length >= 32
    && Boolean(testTeacherEmail(env));
}

async function secretMatches(expected, provided) {
  if (typeof provided !== 'string' || !provided) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(expected), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
  const expectedMac = await crypto.subtle.sign('HMAC', key, encoder.encode(expected));
  return crypto.subtle.verify('HMAC', key, expectedMac, encoder.encode(provided));
}

export async function handleStagingTestAuth(req, env) {
  if (!isStagingTestAuthEnabled(req, env)) return null;
  if (req.method !== 'POST') return json({error: 'Method not allowed.'}, 405, {Allow: 'POST'});
  if (!env.DB) return json({error: 'Database unavailable.'}, 503);

  const auth = req.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!match || !await secretMatches(configuredSecret(env), match[1].trim())) {
    return json({error: 'Invalid test authentication credentials.'}, 401);
  }

  let body = {};
  const raw = await req.text();
  if (raw.trim()) {
    try { body = JSON.parse(raw); }
    catch { return json({error: 'The request contains invalid JSON.'}, 400); }
  }
  const roleKey = body?.user === undefined ? 'teacher' : body.user;
  const student = roleKey === 'student';
  if (!student && roleKey !== 'teacher') {
    return json({error: 'Unknown preconfigured test user.'}, 400);
  }

  const studentEmail = 'classes-student@example.invalid';
  if (testTeacherEmail(env) === studentEmail) return json({error: 'Conflicting test identities.'}, 409);
  const email = student ? studentEmail : testTeacherEmail(env);
  const view = student ? 'participating' : 'teaching';
  const existing = await env.DB.prepare('SELECT id,email,display_name FROM users WHERE email=? COLLATE NOCASE')
    .bind(email)
    .first();
  const id = existing?.id || crypto.randomUUID();
  const displayName = existing?.display_name || (student ? 'Staging Test Student' : 'Staging Test Teacher');
  const now = Date.now();
  const sessionId = crypto.randomUUID();
  await env.DB.batch([
    existing
      ? env.DB.prepare("UPDATE users SET studio_view=?,onboarding_pending=0 WHERE id=?").bind(view, id)
      : env.DB.prepare(
          `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,studio_view,submission_defaults_pending,onboarding_pending)
           VALUES(?,?,?,'','',?,?,?,0,0)`
        ).bind(id, email, displayName, now, now, view),
    env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND expires_at<=?').bind(id, now),
    env.DB.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)')
      .bind(sessionId, id, now + TEST_SESSION_MAX_AGE_SECONDS * 1000),
  ]);

  return json(
    {user: {id, email: existing?.email || email, display_name: displayName}},
    200,
    {'Set-Cookie': sessionCookie(sessionId, TEST_SESSION_MAX_AGE_SECONDS)}
  );
}
