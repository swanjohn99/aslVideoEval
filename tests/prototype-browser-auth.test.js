import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticatePrototype,
  logoutPrototype,
  origin,
  parsePrototypeLoginsHtml,
  redactPrototypeSecrets,
  resolvePrototypeLoginUrls,
  validatePrototypeLoginUrl,
} from './classes-data/manual/prototype-browser-auth.mjs';
import {renderLoginArtifact} from '../scripts/prototype-login-artifact.mjs';

const teacherToken = 'a'.repeat(64);
const studentToken = 'b'.repeat(64);
const teacherUrl = `${origin}/prototype-login#${teacherToken}`;
const studentUrl = `${origin}/prototype-login#${studentToken}`;

test('redactPrototypeSecrets masks prototype tokens in error messages and strings', () => {
  assert.equal(redactPrototypeSecrets(`Goto ${teacherUrl} failed`), `Goto ${origin}/prototype-login#[redacted] failed`);
  assert.equal(redactPrototypeSecrets(new Error(`bad token ${studentToken}`), [studentToken]), 'bad token [redacted]');
});

test('validatePrototypeLoginUrl enforces exact prototype origin, path and 64-hex fragment without leaking secrets', () => {
  assert.equal(validatePrototypeLoginUrl(teacherUrl, 'teacher'), teacherUrl);
  for (const bad of [
    '',
    'not-a-url',
    `https://evil.example/prototype-login#${teacherToken}`,
    `${origin}/studio#${teacherToken}`,
    `${origin}/prototype-login?x=1#${teacherToken}`,
    `${origin}/prototype-login#short`,
    `${origin}/prototype-login`,
  ]) {
    let caught = null;
    try {
      validatePrototypeLoginUrl(bad, 'teacher');
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, 'Expected rejection for invalid prototype URL');
    assert.equal(caught.message.includes(teacherToken), false, 'Error must never echo raw token');
  }
});

test('parsePrototypeLoginsHtml extracts Teacher and Student 1 links and rejects expired or malformed artifacts', async () => {
  const now = 1_700_000_000_000;
  const accounts = [
    {name: 'Teacher', url: teacherUrl},
    {name: 'Student 1', url: studentUrl},
    {name: 'Student 2', url: `${origin}/prototype-login#${'c'.repeat(64)}`},
    {name: 'Student 3', url: `${origin}/prototype-login#${'d'.repeat(64)}`},
  ];
  const html = await renderLoginArtifact({accounts, expiresAt: now + 60_000});
  assert.deepEqual(parsePrototypeLoginsHtml(html, {now}), {teacher: teacherUrl, student: studentUrl});

  const expired = await renderLoginArtifact({accounts, expiresAt: now - 1});
  assert.throws(() => parsePrototypeLoginsHtml(expired, {now}), /expired/i);
  assert.throws(() => parsePrototypeLoginsHtml('<html></html>', {now}), /login-payload/i);
});

test('resolvePrototypeLoginUrls supports env vars, HTML artifact file and explicit env overrides', async () => {
  const now = 1_700_000_000_000;
  const overrideStudent = `${origin}/prototype-login#${'e'.repeat(64)}`;
  const html = await renderLoginArtifact({
    accounts: [
      {name: 'Teacher', url: teacherUrl},
      {name: 'Student 1', url: studentUrl},
      {name: 'Student 2', url: `${origin}/prototype-login#${'c'.repeat(64)}`},
      {name: 'Student 3', url: `${origin}/prototype-login#${'d'.repeat(64)}`},
    ],
    expiresAt: now + 60_000,
  });

  assert.deepEqual(
    resolvePrototypeLoginUrls({
      PROTOTYPE_TEACHER_LOGIN_URL: teacherUrl,
      PROTOTYPE_STUDENT_LOGIN_URL: studentUrl,
    }),
    {teacher: teacherUrl, student: studentUrl}
  );

  assert.deepEqual(
    resolvePrototypeLoginUrls(
      {PROTOTYPE_LOGINS_FILE: 'prototype-logins.html'},
      {readFile: () => html, now}
    ),
    {teacher: teacherUrl, student: studentUrl}
  );

  assert.deepEqual(
    resolvePrototypeLoginUrls(
      {PROTOTYPE_LOGINS_FILE: 'prototype-logins.html', PROTOTYPE_STUDENT_LOGIN_URL: overrideStudent},
      {readFile: () => html, now}
    ),
    {teacher: teacherUrl, student: overrideStudent}
  );

  assert.throws(() => resolvePrototypeLoginUrls({}), /PROTOTYPE_TEACHER_LOGIN_URL/);
});

function fakeContext({loginStatus = 200, statusCode = 200, user = {id: 'u1', studio_view: 'teaching'}, stripped = true} = {}) {
  const calls = {logout: 0, closed: 0, goto: []};
  const page = {
    goto: async url => {
      calls.goto.push(url);
    },
    url: () => (stripped ? `${origin}/prototype-login` : teacherUrl),
    getByRole: () => ({
      waitFor: async () => {},
      isDisabled: async () => false,
      click: async () => {},
    }),
    waitForResponse: async () => ({status: () => loginStatus}),
    close: async () => {
      calls.closed++;
    },
  };
  const context = {
    newPage: async () => page,
    request: {
      get: async () => ({status: () => statusCode, json: async () => ({user})}),
      post: async url => {
        if (url === `${origin}/api/auth/logout`) calls.logout++;
        return {status: () => 204};
      },
    },
  };
  return {context, calls};
}

test('authenticatePrototype validates fragment stripping, HTTP errors, studio_view mismatch and logs out on mismatch', async () => {
  const ok = fakeContext();
  const user = await authenticatePrototype(ok.context, 'teacher', teacherUrl);
  assert.equal(user.id, 'u1');
  assert.equal(ok.calls.closed, 1);

  const expired = fakeContext({loginStatus: 401});
  await assert.rejects(
    authenticatePrototype(expired.context, 'teacher', teacherUrl),
    err => /expired or already used/i.test(err.message) && !err.message.includes(teacherToken)
  );
  assert.equal(expired.calls.closed, 1);

  const mismatched = fakeContext({user: {id: 'u1', studio_view: 'participating'}});
  await assert.rejects(
    authenticatePrototype(mismatched.context, 'teacher', teacherUrl),
    /studio_view="participating"/
  );
  assert.equal(mismatched.calls.logout, 1);
  assert.equal(mismatched.calls.closed, 1);

  const unstripped = fakeContext({stripped: false});
  await assert.rejects(
    authenticatePrototype(unstripped.context, 'teacher', teacherUrl),
    /did not strip/
  );

  await logoutPrototype(ok.context);
  assert.equal(ok.calls.logout, 1);
});
