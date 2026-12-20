import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generatePrototypeLogins, executeD1Query} from '../scripts/generate-prototype-logins.mjs';
import {prototypeTarget} from '../scripts/prototype-target.mjs';

function validEnv(outputPath) {
  return {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_ACTOR: 'repo-owner',
    GH_TOKEN: 'synthetic-gh-token',
    CLOUDFLARE_API_TOKEN: 'synthetic-cf-token',
    CLOUDFLARE_ACCOUNT_ID: prototypeTarget.account,
    PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE: 'synthetic-passphrase-at-least-20-chars',
    PROTOTYPE_LOGIN_ARTIFACT_OUTPUT: outputPath,
  };
}

test('generatePrototypeLogins enforces owner/main gating, credentials, and target verification before D1 writes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'prototype-gen-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const outputPath = join(dir, 'prototype-logins.html');

  const d1Calls = [];
  const writeCalls = [];
  const baseDeps = {
    githubApi: async () => ({owner: {login: 'repo-owner'}}),
    verifyTarget: async () => {},
    queryD1: async (sql, params) => { d1Calls.push({sql, params}); return []; },
    writeOutput: async (path, html) => { writeCalls.push({path, html}); },
  };

  const invalidCases = [
    [{GITHUB_EVENT_NAME: 'push'}, /manual run on main/],
    [{GITHUB_REF: 'refs/heads/prototype'}, /manual run on main/],
    [{GITHUB_ACTOR: ''}, /actor and token/],
    [{GH_TOKEN: ''}, /actor and token/],
    [{CLOUDFLARE_API_TOKEN: ''}, /Cloudflare credentials/],
    [{CLOUDFLARE_ACCOUNT_ID: 'wrong-account'}, /Cloudflare credentials/],
    [{PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE: 'too-short'}, /at least 20/],
    [{PROTOTYPE_LOGIN_ARTIFACT_OUTPUT: ''}, /ARTIFACT_OUTPUT/],
    [{GITHUB_ACTOR: 'collaborator'}, /Only the repository owner/],
  ];

  for (const [overrides, pattern] of invalidCases) {
    await assert.rejects(
      generatePrototypeLogins({...baseDeps, env: {...validEnv(outputPath), ...overrides}}),
      pattern
    );
  }

  await assert.rejects(
    generatePrototypeLogins({
      ...baseDeps,
      env: validEnv(outputPath),
      verifyTarget: async () => { throw Error('Wrong target'); },
    }),
    /Wrong target/
  );
  assert.equal(d1Calls.length, 0);
  assert.equal(writeCalls.length, 0);

  // Happy path: verifyTarget runs before queryD1, and output HTML never leaks raw tokens/passphrase.
  const order = [];
  const result = await generatePrototypeLogins({
    env: validEnv(outputPath),
    githubApi: async () => { order.push('github'); return {owner: {login: 'repo-owner'}}; },
    verifyTarget: async () => { order.push('verify'); },
    queryD1: async () => { order.push('d1'); return []; },
    now: () => 1700000000000,
    createToken: () => 'd'.repeat(64),
  });
  assert.equal(result.accountCount, 4);
  assert.equal(result.expiresAt, 1700000600000);
  assert.deepEqual(order.slice(0, 3), ['github', 'verify', 'd1']);
  const html = await readFile(outputPath, 'utf8');
  assert.ok(!html.includes('d'.repeat(64)));
  assert.ok(!html.includes('synthetic-passphrase-at-least-20-chars'));
});

test('executeD1Query sends parameterized D1 requests and fails closed on API errors', async () => {
  const calls = [];
  const okResult = await executeD1Query(
    'SELECT 1 WHERE ?=?',
    [1, 1],
    {CLOUDFLARE_API_TOKEN: 'synthetic-token'},
    async (url, opts) => {
      calls.push({url, opts});
      return {ok: true, status: 200, json: async () => ({success: true, result: [{success: true}]})};
    }
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, new RegExp(`/accounts/${prototypeTarget.account}/d1/database/${prototypeTarget.uuid}/query$`));
  assert.deepEqual(JSON.parse(calls[0].opts.body), {sql: 'SELECT 1 WHERE ?=?', params: [1, 1]});
  assert.deepEqual(okResult, [{success: true}]);

  await assert.rejects(
    executeD1Query('SELECT 1', [], {CLOUDFLARE_API_TOKEN: 'synthetic-token'}, async () => ({
      ok: false,
      status: 500,
      json: async () => ({success: false}),
    })),
    /HTTP 500/
  );
});
