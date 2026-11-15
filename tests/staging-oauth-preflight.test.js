import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/check-staging-oauth.mjs', import.meta.url));
const credentials = {
  GOOGLE_CLIENT_ID: 'dummy-google-client-id',
  GOOGLE_CLIENT_SECRET: 'dummy-google-secret-with-private-content',
  MICROSOFT_CLIENT_ID: 'dummy-microsoft-client-id',
  MICROSOFT_CLIENT_SECRET: 'dummy-microsoft-secret-with-private-content',
};

function check(overrides = {}) {
  const env = {...process.env, ...credentials, ...overrides};
  const result = spawnSync(process.execPath, [script], {env, encoding: 'utf8'});
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  // Neither the presence report nor the failure annotation may disclose values.
  const output = result.stdout + result.stderr;
  for (const value of Object.values(credentials)) assert.ok(!output.includes(value));
  assert.doesNotMatch(output, /length|bytes|characters/i);
  return result;
}

test('populated OAuth credentials report presence without disclosing values', () => {
  const result = check();
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, Object.keys(credentials).map(name => `${name}: present\n`).join(''));
});

test('configured Microsoft client without a secret fails with a staging delivery diagnostic', () => {
  const result = check({MICROSOFT_CLIENT_SECRET: ''});
  assert.equal(result.status, 1);
  assert.match(result.stdout, /MICROSOFT_CLIENT_ID: present\nMICROSOFT_CLIENT_SECRET: absent\n/);
  assert.match(result.stderr, /^::error::Staging MICROSOFT_CLIENT_ID is configured, but GitHub Actions did not supply MICROSOFT_CLIENT_SECRET\./);
});

test('disabled Microsoft credentials do not block Google deployment', () => {
  const result = check({MICROSOFT_CLIENT_ID: '', MICROSOFT_CLIENT_SECRET: ''});
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /MICROSOFT_CLIENT_ID: absent\nMICROSOFT_CLIENT_SECRET: absent\n/);
});

test('missing Google credentials remain subject to existing deployment validation', () => {
  const result = check({GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: ''});
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^GOOGLE_CLIENT_ID: absent\nGOOGLE_CLIENT_SECRET: absent\n/);
});
