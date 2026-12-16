import assert from 'node:assert/strict';
import {test} from 'node:test';
import {authenticateStaging, browserMode, logoutStaging, origin, stagingSecret} from '../manual/staging-browser-auth.mjs';

const secret = 'x'.repeat(32);

test('browser modes keep CI headless and support visible or paused runs', () => {
  assert.deepEqual(browserMode([]), {launch: {headless: true, slowMo: 0}, debug: false});
  assert.deepEqual(browserMode(['--headed']), {launch: {headless: false, slowMo: 250}, debug: false});
  assert.deepEqual(browserMode(['--debug']), {launch: {headless: false, slowMo: 250}, debug: true});
  assert.throws(() => browserMode(['--typo']));
  assert.throws(() => browserMode(['--headed', '--debug']));
});

test('missing and short secrets fail before launching a browser', () => {
  assert.throws(() => stagingSecret({}));
  assert.throws(() => stagingSecret({STAGING_TEST_AUTH_SECRET: 'short'}));
  assert.equal(stagingSecret({STAGING_TEST_AUTH_SECRET: ' ' + secret + ' '}), secret);
});

test('role authentication targets only staging without following redirects', async () => {
  const calls = [];
  const context = {request: {post: async (url, options) => {
    calls.push({url, options});
    return {status: () => 200, json: async () => ({user: {id: options.data?.user}})};
  }}};
  for (const role of ['teacher', 'student']) {
    assert.equal((await authenticateStaging(context, role, secret)).id, role);
  }
  await assert.rejects(authenticateStaging(context, 'admin', secret));
  await logoutStaging(context);
  assert.deepEqual(calls, [
    ...['teacher', 'student'].map(user => ({
      url: origin + '/api/auth/test-session',
      options: {headers: {Authorization: 'Bearer ' + secret}, data: {user}, maxRedirects: 0},
    })),
    {url: origin + '/api/auth/logout', options: {maxRedirects: 0}},
  ]);
});

test('failed and malformed session responses stop authentication', async () => {
  const context = status => ({request: {post: async () => ({
    status: () => status, json: async () => ({}),
  })}});
  for (const status of [302, 401, 503]) {
    await assert.rejects(authenticateStaging(context(status), 'teacher', secret), new RegExp('HTTP ' + status));
  }
  await assert.rejects(authenticateStaging(context(200), 'student', secret), /did not return a user/);
});
