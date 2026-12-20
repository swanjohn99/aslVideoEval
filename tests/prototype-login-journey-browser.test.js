import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchBrowser} from '../scripts/browser-launch.cjs';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {PROTOTYPE_LOGIN_ORIGIN} from '../cloudflare/prototype-login.js';

async function attachPrototypeOrigin(context, app, loginPosts) {
  const cookies = new Map();
  await context.route(PROTOTYPE_LOGIN_ORIGIN + '/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/api/auth/prototype-login' && req.method() === 'POST') {
      loginPosts.push(url.pathname);
    }
    const headers = new Headers(req.headers());
    if (cookies.size) {
      headers.set('Cookie', [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    const postData = req.postDataBuffer();
    const res = await app.mf.dispatchFetch(req.url(), {
      method: req.method(),
      headers,
      body: postData ?? undefined,
      redirect: 'manual',
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const [pair] = setCookie.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (value) cookies.set(name, value);
        else cookies.delete(name);
      }
    }
    const responseHeaders = Object.fromEntries(res.headers.entries());
    const body = Buffer.from(await res.arrayBuffer());
    await route.fulfill({status: res.status, headers: responseHeaders, body});
  });
}

async function seedToken(app, userId, token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  await app.db.prepare(
    'INSERT INTO prototype_login_tokens(user_id,token_hash,expires_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at'
  ).bind(userId, hash, Date.now() + 600000).run();
}

test('prototype sign-in strips URL fragment, requires explicit confirmation, and isolates separate browser profiles', async t => {
  const app = await personalCloudflareFixture({
    requestOrigin: PROTOTYPE_LOGIN_ORIGIN,
    bindings: {APP_ORIGIN: PROTOTYPE_LOGIN_ORIGIN, PROTOTYPE_LOGIN_LINKS_ENABLED: '1'},
  });
  t.after(() => app.close());

  const teacher = await app.account('teacher-profile');
  const student = await app.account('student-profile');
  const teacherToken = '1'.repeat(64);
  const studentToken = '2'.repeat(64);
  await seedToken(app, teacher.id, teacherToken);
  await seedToken(app, student.id, studentToken);

  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());

  const teacherPosts = [];
  const studentPosts = [];
  const teacherContext = await browser.newContext();
  const studentContext = await browser.newContext();
  t.after(() => teacherContext.close());
  t.after(() => studentContext.close());
  await attachPrototypeOrigin(teacherContext, app, teacherPosts);
  await attachPrototypeOrigin(studentContext, app, studentPosts);

  // Profile 1: fragment is immediately stripped from the address bar and no POST fires before click.
  const teacherPage = await teacherContext.newPage();
  await teacherPage.goto(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login#${teacherToken}`);
  assert.equal(teacherPage.url(), `${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`);
  assert.equal(teacherPosts.length, 0);

  const teacherLoginDone = teacherPage.waitForResponse(res => res.url().endsWith('/api/auth/prototype-login'));
  await teacherPage.getByRole('button', {name: 'Sign in to Prototype'}).click();
  assert.equal((await teacherLoginDone).status(), 200);
  await teacherPage.waitForURL(`${PROTOTYPE_LOGIN_ORIGIN}/studio`);
  assert.equal(teacherPosts.length, 1);

  // Profile 2: independent browser context signs in as Student.
  const studentPage = await studentContext.newPage();
  await studentPage.goto(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login#${studentToken}`);
  assert.equal(studentPage.url(), `${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`);
  assert.equal(studentPosts.length, 0);
  const studentLoginDone = studentPage.waitForResponse(res => res.url().endsWith('/api/auth/prototype-login'));
  await studentPage.getByRole('button', {name: 'Sign in to Prototype'}).click();
  assert.equal((await studentLoginDone).status(), 200);
  await studentPage.waitForURL(`${PROTOTYPE_LOGIN_ORIGIN}/studio`);

  // Verify each profile has its own independent authenticated identity.
  const teacherStatus = await teacherPage.evaluate(async () => (await fetch('/api/auth/status')).json());
  const studentStatus = await studentPage.evaluate(async () => (await fetch('/api/auth/status')).json());
  assert.equal(teacherStatus.user.id, teacher.id);
  assert.equal(studentStatus.user.id, student.id);
  assert.notEqual(teacherStatus.user.id, studentStatus.user.id);

  // Opening a link without a token disables sign-in and surfaces an alert.
  const missingPage = await teacherContext.newPage();
  await missingPage.goto(`${PROTOTYPE_LOGIN_ORIGIN}/prototype-login`);
  await missingPage.getByRole('alert').waitFor({state: 'visible'});
  assert.equal(await missingPage.getByRole('button', {name: 'Sign in to Prototype'}).isDisabled(), true);
});
