import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseCliArgs, startLocalDevServer} from '../scripts/dev-local.mjs';
import {canonicalClassAssetIds, classAssetSetDigest} from '../shared/classes-data/asset-set.js';
import {encodeClass} from '../web/classes-data/workspace-compression-worker.js';

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  assert.equal(/;\s*Secure\b/i.test(setCookieHeader), false, `Cookie must not include Secure over HTTP: ${setCookieHeader}`);
  return setCookieHeader.split(';', 1)[0];
}

function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

async function buildPublishedClassSave(origin, classId, title = 'Local ASL 101') {
  const course = {
    id: classId,
    title,
    publication_state: 'published',
    starts_at: Date.UTC(2032, 0, 10),
    ends_at: Date.UTC(2032, 1, 10),
    revision: 0,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [],
  };
  const {teacher_bytes, student_bytes, active, student_asset_ids} = await encodeClass(course);
  const allAssets = canonicalClassAssetIds(student_bytes ? student_asset_ids : []);
  const signature = await classAssetSetDigest(allAssets);
  const assetBytes = allAssets.length ? new TextEncoder().encode(JSON.stringify(allAssets)) : null;
  const studentLen = student_bytes ? student_bytes.byteLength : 0;
  const assetLen = assetBytes ? assetBytes.byteLength : 0;
  const body = new Uint8Array(teacher_bytes.byteLength + studentLen + assetLen);
  body.set(teacher_bytes, 0);
  if (student_bytes) body.set(student_bytes, teacher_bytes.byteLength);
  if (assetBytes) body.set(assetBytes, teacher_bytes.byteLength + studentLen);

  return {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/octet-stream',
      'X-Base-Revision': '0',
      'X-Save-Id': 'save-local-1',
      'X-Class-Active': String(active),
      'X-Teacher-Byte-Length': String(teacher_bytes.byteLength),
      'X-Student-Byte-Length': String(studentLen),
      ...(assetLen ? {'X-Student-Assets-Byte-Length': String(assetLen)} : {}),
      ...(signature ? {'X-Student-Assets-Signature': signature} : {}),
    },
    body,
  };
}

test('parseCliArgs validates loopback host, deadline/tz pairing, and flags', () => {
  assert.deepEqual(parseCliArgs(['--help']), {help: true});
  const parsed = parseCliArgs(['--port', '9001', '--host', 'localhost', '--fresh', '--as', 'student', '--no-auto-login', '--tz', 'America/New_York', '--deadline', '20:30']);
  assert.equal(parsed.port, 9001);
  assert.equal(parsed.host, 'localhost');
  assert.equal(parsed.fresh, true);
  assert.equal(parsed.defaultAccount, 'student');
  assert.equal(parsed.autoLogin, false);
  assert.equal(parsed.timezone, 'America/New_York');
  assert.equal(parsed.deadline, '20:30');

  assert.throws(() => parseCliArgs(['--host', '0.0.0.0']), /non-loopback/i);
  assert.throws(() => parseCliArgs(['--deadline', '17:00']), /requires --tz/i);
  assert.throws(() => parseCliArgs(['--tz', 'Mars/Olympus']), RangeError);
});

test('local dev server bypasses OAuth, preserves settings, enforces CSRF, rewrites invitations, and persists across restarts', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'clipresponse-dev-local-'));
  let activeServer = null;
  t.after(async () => {
    await activeServer?.close().catch(() => {});
    await rm(stateDir, {recursive: true, force: true});
  });

  // 1. Auto-login & Studio/Classes access + live assets
  activeServer = await startLocalDevServer({port: 0, stateDir});
  const baseUrl = activeServer.url;

  const homeRes = await fetch(baseUrl + '/', {redirect: 'manual'});
  assert.equal(homeRes.status, 302);
  assert.equal(homeRes.headers.get('location'), baseUrl + '/studio');
  const teacherCookies = getSetCookies(homeRes);
  assert.equal(teacherCookies.length, 1);
  const teacherCookie = extractCookiePair(teacherCookies[0]);

  const teacherStatusRes = await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: teacherCookie}});
  assert.equal(teacherStatusRes.status, 200);
  const teacherStatus = await teacherStatusRes.json();
  assert.equal(teacherStatus.user.email, 'teacher@local.test');
  assert.equal(teacherStatus.user.studio_view, 'teaching');
  assert.equal(teacherStatus.user.onboarding_pending, false);
  assert.equal(teacherStatus.user.submission_defaults_pending, true);

  const classesPageRes = await fetch(baseUrl + '/classes', {headers: {Cookie: teacherCookie}});
  assert.equal(classesPageRes.status, 200);
  const classesHtml = await classesPageRes.text();
  assert.match(classesHtml, /name="classes-account" content="11111111-1111-4111-8111-111111111111"/);
  assert.match(classesHtml, /name="classes-user" content="[^"]*teacher@local\.test/);

  const classesStatusRes = await fetch(baseUrl + '/api/classes-data/status', {headers: {Cookie: teacherCookie}});
  assert.equal(classesStatusRes.status, 200);
  const classesStatus = await classesStatusRes.json();
  assert.equal(classesStatus.writes_available, true);

  const runtimeCfgRes = await fetch(baseUrl + '/runtime-config.js');
  assert.equal(runtimeCfgRes.status, 200);
  const runtimeCfg = await runtimeCfgRes.text();
  assert.match(runtimeCfg, /mode = 'cloudflare'/);
  assert.match(runtimeCfg, /mediaModulesReady = true/);

  const sharedFingerprintRes = await fetch(baseUrl + '/shared/media-fingerprint.js');
  assert.equal(sharedFingerprintRes.status, 200);

  const studioIndexRes = await fetch(baseUrl + '/index.html', {headers: {Cookie: teacherCookie}});
  assert.equal(studioIndexRes.status, 200);
  assert.match(await studioIndexRes.text(), /data-studio-startup/);

  // 2. Account switching, settings persistence & overrides
  const studentLoginRes = await fetch(baseUrl + '/__dev/login?as=student', {redirect: 'manual'});
  assert.equal(studentLoginRes.status, 302);
  assert.equal(studentLoginRes.headers.get('location'), baseUrl + '/studio');
  let studentCookie = extractCookiePair(getSetCookies(studentLoginRes)[0]);

  const studentInitialStatus = await (await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: studentCookie}})).json();
  assert.equal(studentInitialStatus.user.email, 'student@local.test');
  assert.equal(studentInitialStatus.user.studio_view, 'participating');

  const switchViewRes = await fetch(baseUrl + '/api/lms/studio-view', {
    method: 'PUT',
    headers: {Cookie: studentCookie, Origin: baseUrl, 'Content-Type': 'application/json'},
    body: JSON.stringify({view: 'teaching'}),
  });
  assert.equal(switchViewRes.status, 200);

  const setDefaultsRes = await fetch(baseUrl + '/api/auth/submission-defaults', {
    method: 'PUT',
    headers: {Cookie: studentCookie, Origin: baseUrl, 'Content-Type': 'application/json'},
    body: JSON.stringify({schedule_timezone: 'America/Chicago', submission_deadline_time: '23:59'}),
  });
  assert.equal(setDefaultsRes.status, 200);

  // Re-visiting /__dev/login?as=student without overrides preserves saved settings
  const studentReloginRes = await fetch(baseUrl + '/__dev/login?as=student', {redirect: 'manual'});
  assert.equal(studentReloginRes.status, 302);
  studentCookie = extractCookiePair(getSetCookies(studentReloginRes)[0]);
  const preservedStatus = await (await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: studentCookie}})).json();
  assert.equal(preservedStatus.user.studio_view, 'teaching');
  assert.equal(preservedStatus.user.default_schedule_timezone, 'America/Chicago');
  assert.equal(preservedStatus.user.default_submission_deadline_time, '23:59');
  assert.equal(preservedStatus.user.submission_defaults_pending, false);

  // Explicit overrides update settings
  const studentOverrideRes = await fetch(
    baseUrl + '/__dev/login?as=student&view=participating&tz=America/New_York&deadline=21:30',
    {redirect: 'manual'}
  );
  assert.equal(studentOverrideRes.status, 302);
  studentCookie = extractCookiePair(getSetCookies(studentOverrideRes)[0]);
  const overriddenStatus = await (await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: studentCookie}})).json();
  assert.equal(overriddenStatus.user.studio_view, 'participating');
  assert.equal(overriddenStatus.user.default_schedule_timezone, 'America/New_York');
  assert.equal(overriddenStatus.user.default_submission_deadline_time, '21:30');
  assert.equal(overriddenStatus.user.submission_defaults_pending, false);

  // New user onboarding preset
  const newUserRes = await fetch(baseUrl + '/__dev/login?as=new', {redirect: 'manual'});
  assert.equal(newUserRes.status, 302);
  assert.equal(newUserRes.headers.get('location'), baseUrl + '/welcome');
  const newUserCookie = extractCookiePair(getSetCookies(newUserRes)[0]);
  const newUserStatus = await (await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: newUserCookie}})).json();
  assert.equal(newUserStatus.user.email, 'newuser@local.test');
  assert.equal(newUserStatus.user.onboarding_pending, true);

  // Custom slug account
  const customRes = await fetch(baseUrl + '/__dev/login?as=student2', {redirect: 'manual'});
  assert.equal(customRes.status, 302);
  const customCookie = extractCookiePair(getSetCookies(customRes)[0]);
  const customStatus = await (await fetch(baseUrl + '/api/auth/status', {headers: {Cookie: customCookie}})).json();
  assert.equal(customStatus.user.email, 'student2@local.test');

  // Invalid params return 400
  for (const invalidPath of ['/__dev/login?tz=Invalid/Zone', '/__dev/login?view=admin', '/__dev/login?as=../bad']) {
    const badRes = await fetch(baseUrl + invalidPath, {redirect: 'manual'});
    assert.equal(badRes.status, 400, `Expected 400 for ${invalidPath}`);
  }

  // 3. Sign-out & /login dev quick-login panel
  const logoutRes = await fetch(baseUrl + '/api/auth/logout', {
    method: 'POST',
    headers: {Cookie: customCookie, Origin: baseUrl},
  });
  assert.equal(logoutRes.status, 204);
  const logoutCookies = getSetCookies(logoutRes);
  assert.equal(logoutCookies.length, 1);
  assert.match(logoutCookies[0], /^still_session=;/);
  assert.equal(/;\s*Secure\b/i.test(logoutCookies[0]), false);

  const loginPageRes = await fetch(baseUrl + '/login?next=%2Fclasses', {redirect: 'manual'});
  assert.equal(loginPageRes.status, 200);
  const loginHtml = await loginPageRes.text();
  assert.match(loginHtml, /id="local-dev-auth"/);
  assert.match(loginHtml, /\/__dev\/login\?as=student&amp;next=%2Fclasses/);

  // 4. CSRF enforcement, binary class save & invitation URL rewrite
  const evilOriginRes = await fetch(baseUrl + '/api/lms/studio-view', {
    method: 'PUT',
    headers: {Cookie: teacherCookie, Origin: 'https://evil.example', 'Content-Type': 'application/json'},
    body: JSON.stringify({view: 'participating'}),
  });
  assert.equal(evilOriginRes.status, 403);

  const savePayload = await buildPublishedClassSave(baseUrl, 'class-local-1');
  const saveClassRes = await fetch(baseUrl + '/api/classes-data/teacher/classes/class-local-1', {
    ...savePayload,
    headers: {...savePayload.headers, Cookie: teacherCookie},
  });
  assert.equal(saveClassRes.status, 200, await saveClassRes.clone().text());

  const inviteRes = await fetch(baseUrl + '/api/classes-data/teacher/classes/class-local-1/invitation', {
    headers: {Cookie: teacherCookie},
  });
  assert.equal(inviteRes.status, 200);
  const inviteData = await inviteRes.json();
  assert.ok(inviteData.url.startsWith(baseUrl + '/invite?code='), `Unexpected invitation URL: ${inviteData.url}`);

  const inviteCode = new URL(inviteData.url).searchParams.get('code');
  const lookupInviteRes = await fetch(baseUrl + '/api/class-invitations/' + inviteCode, {
    headers: {Cookie: studentCookie},
  });
  assert.equal(lookupInviteRes.status, 200);
  assert.equal((await lookupInviteRes.json()).state, 'enroll');

  const joinInviteRes = await fetch(baseUrl + '/api/class-invitations/' + inviteCode, {
    method: 'POST',
    headers: {Cookie: studentCookie, Origin: baseUrl, 'Content-Type': 'application/json'},
    body: JSON.stringify({coupon: '123'}),
  });
  assert.equal(joinInviteRes.status, 200);
  const joinInviteJson = await joinInviteRes.json();
  assert.equal(joinInviteJson.state, 'member');
  assert.equal(joinInviteJson.class_id, 'class-local-1');

  // 5. Restart persistence & --fresh reset
  await activeServer.close();
  activeServer = await startLocalDevServer({port: 0, stateDir, fresh: false});
  const baseUrl2 = activeServer.url;

  const teacherLogin2 = await fetch(baseUrl2 + '/__dev/login?as=teacher', {redirect: 'manual'});
  const teacherCookie2 = extractCookiePair(getSetCookies(teacherLogin2)[0]);
  const revRes2 = await fetch(baseUrl2 + '/api/classes-data/teacher/classes/revisions', {
    headers: {Cookie: teacherCookie2},
  });
  assert.equal(revRes2.status, 200);
  const revData2 = await revRes2.json();
  assert.equal(revData2.classes.some(c => c.class_id === 'class-local-1'), true);

  const studentLogin2 = await fetch(baseUrl2 + '/__dev/login?as=student', {redirect: 'manual'});
  const studentCookie2 = extractCookiePair(getSetCookies(studentLogin2)[0]);
  const studentStatus2 = await (await fetch(baseUrl2 + '/api/auth/status', {headers: {Cookie: studentCookie2}})).json();
  assert.equal(studentStatus2.user.default_schedule_timezone, 'America/New_York');
  assert.equal(studentStatus2.user.default_submission_deadline_time, '21:30');

  await activeServer.close();
  activeServer = await startLocalDevServer({port: 0, stateDir, fresh: true});
  const baseUrl3 = activeServer.url;

  const teacherLogin3 = await fetch(baseUrl3 + '/__dev/login?as=teacher', {redirect: 'manual'});
  const teacherCookie3 = extractCookiePair(getSetCookies(teacherLogin3)[0]);
  const revRes3 = await fetch(baseUrl3 + '/api/classes-data/teacher/classes/revisions', {
    headers: {Cookie: teacherCookie3},
  });
  assert.equal(revRes3.status, 200);
  const revData3 = await revRes3.json();
  assert.equal(revData3.classes.length, 0);

  const studentLogin3 = await fetch(baseUrl3 + '/__dev/login?as=student', {redirect: 'manual'});
  const studentCookie3 = extractCookiePair(getSetCookies(studentLogin3)[0]);
  const studentStatus3 = await (await fetch(baseUrl3 + '/api/auth/status', {headers: {Cookie: studentCookie3}})).json();
  assert.equal(studentStatus3.user.default_schedule_timezone, null);
  assert.equal(studentStatus3.user.submission_defaults_pending, true);
});

test('local dev server --no-auto-login serves landing page on GET / without cookie', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'clipresponse-dev-noauto-'));
  let server = null;
  t.after(async () => {
    await server?.close().catch(() => {});
    await rm(stateDir, {recursive: true, force: true});
  });

  server = await startLocalDevServer({port: 0, stateDir, autoLogin: false});
  const res = await fetch(server.url + '/', {redirect: 'manual'});
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Sign in to ClipResponse/);
  assert.match(html, /id="local-dev-auth"/);
});
