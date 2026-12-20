import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {personalCloudflareFixture} from '../helpers/personal-cloudflare.mjs';
import {PROTOTYPE_ACCOUNTS, generatePrototypeLogins} from '../../scripts/generate-prototype-logins.mjs';
import {
  PROTOTYPE_LOGIN_ORIGIN,
  PROTOTYPE_SESSION_MAX_AGE_SECONDS,
  handlePrototypeLogin,
} from '../../cloudflare/prototype-login.js';
import worker from '../../cloudflare/personal-worker.js';
import {prototypeTarget} from '../../scripts/prototype-target.mjs';

const PASSPHRASE = 'synthetic-functional-test-passphrase-2026';

async function runGeneration(app, {now, outputPath, tokens = []}) {
  let index = 0;
  return generatePrototypeLogins({
    env: {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_ACTOR: 'owner-user',
      GH_TOKEN: 'synthetic-gh-token',
      CLOUDFLARE_API_TOKEN: 'synthetic-cf-token',
      CLOUDFLARE_ACCOUNT_ID: prototypeTarget.account,
      PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE: PASSPHRASE,
      PROTOTYPE_LOGIN_ARTIFACT_OUTPUT: outputPath,
    },
    githubApi: async () => ({owner: {login: 'owner-user'}}),
    verifyTarget: async () => {},
    queryD1: async (sql, params) => app.db.prepare(sql).bind(...params).run(),
    now: () => now,
    createToken: () => {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
      tokens.push({account: PROTOTYPE_ACCOUNTS[index++], token});
      return token;
    },
  });
}

test('prototype link generation creates four persistent accounts, preserves edits/sessions on regeneration, and rotates unused links', async t => {
  const app = await personalCloudflareFixture({
    requestOrigin: PROTOTYPE_LOGIN_ORIGIN,
    bindings: {APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN, PROTOTYPE_LOGIN_LINKS_ENABLED: '1'},
  });
  t.after(() => app.close());

  const dir = await mkdtemp(join(tmpdir(), 'prototype-func-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const outputPath = join(dir, 'prototype-logins.html');

  const firstTokens = [];
  const t0 = Date.now();
  await runGeneration(app, {now: t0, outputPath, tokens: firstTokens});

  const usersBefore = (await app.db.prepare(
    'SELECT id, email, display_name, studio_view FROM users ORDER BY id'
  ).all()).results;
  assert.equal(usersBefore.length, 4);
  const byId = Object.fromEntries(usersBefore.map(u => [u.id, u]));
  assert.equal(byId['prototype-teacher'].studio_view, 'teaching');
  assert.equal(byId['prototype-student-1'].studio_view, 'participating');
  assert.equal(byId['prototype-student-2'].studio_view, 'participating');
  assert.equal(byId['prototype-student-3'].studio_view, 'participating');

  // Sign in as Teacher using first-generation link and update studio_view preference.
  const teacherLogin = await app.api('/api/auth/prototype-login', {
    body: {token: firstTokens[0].token},
    headers: {Origin: PROTOTYPE_LOGIN_ORIGIN},
  });
  assert.equal(teacherLogin.status, 200);
  const teacherCookie = teacherLogin.headers.get('set-cookie').split(';')[0];
  await app.db.prepare("UPDATE users SET studio_view='participating' WHERE id=?").bind('prototype-teacher').run();

  // Regenerate all four links; existing session and customized studio_view must survive,
  // while unused first-generation links must be rejected.
  const secondTokens = [];
  await runGeneration(app, {now: t0 + 1000, outputPath, tokens: secondTokens});
  const html = await readFile(outputPath, 'utf8');
  assert.ok(!html.includes(PASSPHRASE));
  for (const entry of secondTokens) assert.ok(!html.includes(entry.token));

  const teacherAfter = await app.db.prepare('SELECT studio_view FROM users WHERE id=?').bind('prototype-teacher').first();
  assert.equal(teacherAfter.studio_view, 'participating');
  const statusAfter = await app.ok('/api/auth/status', {cookie: teacherCookie});
  assert.equal(statusAfter.user.id, 'prototype-teacher');
  assert.equal(statusAfter.prototype_login_links_configured, true);

  // Obsolete unused link from first generation is rejected.
  const obsoleteRes = await app.api('/api/auth/prototype-login', {
    body: {token: firstTokens[1].token},
    headers: {Origin: PROTOTYPE_LOGIN_ORIGIN},
  });
  assert.equal(obsoleteRes.status, 401);

  // Fresh link from second generation succeeds.
  const freshRes = await app.api('/api/auth/prototype-login', {
    body: {token: secondTokens[1].token},
    headers: {Origin: PROTOTYPE_LOGIN_ORIGIN},
  });
  assert.equal(freshRes.status, 200);
  const studentCookie = freshRes.headers.get('set-cookie');
  assert.match(studentCookie, new RegExp(`Max-Age=${PROTOTYPE_SESSION_MAX_AGE_SECONDS}`));
});

test('prototype link exchange enforces expiry, atomic single-use under parallel requests, and input/method/origin validation', async t => {
  const app = await personalCloudflareFixture({
    requestOrigin: PROTOTYPE_LOGIN_ORIGIN,
    bindings: {APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN, PROTOTYPE_LOGIN_LINKS_ENABLED: '1'},
  });
  t.after(() => app.close());

  const user = await app.account('parallel-user');
  const makeHash = async token => Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))),
    b => b.toString(16).padStart(2, '0')
  ).join('');

  // Expired token rejected.
  const expiredToken = 'a'.repeat(64);
  await app.db.prepare('INSERT INTO prototype_login_tokens(user_id,token_hash,expires_at) VALUES(?,?,?)')
    .bind(user.id, await makeHash(expiredToken), Date.now() - 1000).run();
  assert.equal((await app.api('/api/auth/prototype-login', {
    body: {token: expiredToken},
    headers: {Origin: PROTOTYPE_LOGIN_ORIGIN},
  })).status, 401);

  // Parallel exchange of the exact same valid token: strictly one succeeds, one fails.
  const parallelToken = 'b'.repeat(64);
  await app.db.prepare(
    'INSERT INTO prototype_login_tokens(user_id,token_hash,expires_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at'
  ).bind(user.id, await makeHash(parallelToken), Date.now() + 600000).run();

  const [res1, res2] = await Promise.all([
    app.api('/api/auth/prototype-login', {body: {token: parallelToken}, headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}}),
    app.api('/api/auth/prototype-login', {body: {token: parallelToken}, headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}}),
  ]);
  assert.deepEqual([res1.status, res2.status].sort((a, b) => a - b), [200, 401]);

  // Method, Origin, JSON, and token syntax checks.
  assert.equal((await app.api('/prototype-login', {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}})).status, 405);
  assert.equal((await app.api('/api/auth/prototype-login', {method: 'GET'})).status, 405);
  assert.equal((await app.api('/api/auth/prototype-login', {body: {token: parallelToken}})).status, 403);
  assert.equal((await app.api('/api/auth/prototype-login', {
    body: {token: parallelToken},
    headers: {Origin: 'https://evil.example'},
  })).status, 403);
  assert.equal((await app.mf.dispatchFetch(PROTOTYPE_LOGIN_ORIGIN + '/api/auth/prototype-login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: PROTOTYPE_LOGIN_ORIGIN},
    body: '{bad-json',
  })).status, 400);
  assert.equal((await app.api('/api/auth/prototype-login', {
    body: {token: 'not-hex'},
    headers: {Origin: PROTOTYPE_LOGIN_ORIGIN},
  })).status, 401);
});

test('prototype link endpoints stay disabled on staging, production, wrong host, and when flag is off', async t => {
  const cases = [
    {requestOrigin: PROTOTYPE_LOGIN_ORIGIN, bindings: {APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN}},
    {requestOrigin: 'https://clipresponse-staging.michelle-boruah.workers.dev', bindings: {APP_ORIGIN: 'https://clipresponse-staging.michelle-boruah.workers.dev', PROTOTYPE_LOGIN_LINKS_ENABLED: '1'}},
    {requestOrigin: 'https://app.clipresponse.com', bindings: {APP_ORIGIN: 'https://app.clipresponse.com', PROTOTYPE_LOGIN_LINKS_ENABLED: '1'}},
    {requestOrigin: 'https://other.example', bindings: {APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN, PROTOTYPE_LOGIN_LINKS_ENABLED: '1'}},
  ];
  for (const cfg of cases) {
    const app = await personalCloudflareFixture(cfg);
    t.after(() => app.close());
    assert.equal((await app.api('/prototype-login')).status, 404);
    assert.equal((await app.api('/prototype-login.html')).status, 404);
    assert.equal((await app.api('/api/auth/prototype-login', {
      body: {token: 'c'.repeat(64)},
      headers: {Origin: cfg.requestOrigin},
    })).status, 404);
    assert.equal((await app.ok('/api/auth/status')).prototype_login_links_configured, false);
  }
});

test('direct worker invocation covers all prototype login routes, error branches, and disabled fallbacks', async () => {
  const token = 'e'.repeat(64);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const tokens = new Map([[tokenHash, {user_id: 'prototype-teacher', expires_at: Date.now() + 600000}]]);
  const users = new Map([['prototype-teacher', {id: 'prototype-teacher', email: 't@example.invalid', display_name: 'Teacher', studio_view: 'teaching'}]]);
  const sessions = [];
  const fakeDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('DELETE FROM prototype_login_tokens')) {
                const row = tokens.get(args[0]);
                if (!row || row.expires_at <= args[1]) return null;
                tokens.delete(args[0]);
                return {user_id: row.user_id};
              }
              if (sql.includes('FROM users WHERE id=?')) return users.get(args[0]) || null;
              return null;
            },
            async run() {
              if (sql.includes('INSERT INTO sessions')) sessions.push({id: args[0], user_id: args[1], expires_at: args[2]});
              return {success: true};
            },
          };
        },
      };
    },
    async batch(statements) {
      return Promise.all(statements.map(statement => statement.run()));
    },
  };
  const env = {
    DB: fakeDb,
    APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN,
    PROTOTYPE_LOGIN_LINKS_ENABLED: '1',
    ASSETS: {fetch: async () => new Response('<html>prototype</html>', {status: 200, headers: {'Content-Type': 'text/html'}})},
  };

  // Page GET, method rejection, and disabled 404.
  const pageRes = await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`), env);
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`, {method: 'POST'}), env)).status, 405);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`), {...env, PROTOTYPE_LOGIN_LINKS_ENABLED: '0'})).status, 404);

  // Status endpoint and disabled fallback routes (including test-session, unknown auth, and non-API page).
  const statusRes = await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/status`), env);
  assert.equal((await statusRes.json()).prototype_login_links_configured, true);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/test-session`), env)).status, 404);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/unknown`), env)).status, 404);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/login`), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token})}), {...env, PROTOTYPE_LOGIN_LINKS_ENABLED: '0'})).status, 404);

  // Error paths: method, origin, missing DB, invalid JSON, invalid token syntax.
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'GET'}), env)).status, 405);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', body: JSON.stringify({token})}), env)).status, 403);
  assert.equal((await handlePrototypeLogin(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token})}), {...env, DB: null})).status, 503);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: '{bad'}), env)).status, 400);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token: 'short'})}), env)).status, 401);

  // Valid exchange + replay rejection + missing user row rejection.
  const okRes = await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token})}), env);
  assert.equal(okRes.status, 200);
  assert.equal(sessions.length, 1);
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token})}), env)).status, 401);

  const orphanToken = 'f'.repeat(64);
  const orphanHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(orphanToken))), b => b.toString(16).padStart(2, '0')).join('');
  tokens.set(orphanHash, {user_id: 'missing-user', expires_at: Date.now() + 600000});
  assert.equal((await worker.fetch(new Request(`${PROTOTYPE_LOGIN_ORIGIN}/api/auth/prototype-login`, {method: 'POST', headers: {Origin: PROTOTYPE_LOGIN_ORIGIN}, body: JSON.stringify({token: orphanToken})}), env)).status, 401);
});
