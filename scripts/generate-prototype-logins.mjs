import {createHash, randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {github} from './deployment-policy.mjs';
import {prototypeTarget, verifyPrototypeTarget, cloudflareApi} from './prototype-target.mjs';
import {renderLoginArtifact} from './prototype-login-artifact.mjs';

export const PROTOTYPE_LINK_TTL_MS = 10 * 60 * 1000;

export const PROTOTYPE_ACCOUNTS = Object.freeze([
  Object.freeze({id: 'prototype-teacher', email: 'prototype-teacher@clipresponse.invalid', displayName: 'Teacher', studioView: 'teaching'}),
  Object.freeze({id: 'prototype-student-1', email: 'prototype-student-1@clipresponse.invalid', displayName: 'Student 1', studioView: 'participating'}),
  Object.freeze({id: 'prototype-student-2', email: 'prototype-student-2@clipresponse.invalid', displayName: 'Student 2', studioView: 'participating'}),
  Object.freeze({id: 'prototype-student-3', email: 'prototype-student-3@clipresponse.invalid', displayName: 'Student 3', studioView: 'participating'}),
]);

export function prototypeTargetConfig() {
  return {
    name: prototypeTarget.worker,
    vars: {APP_ORIGIN: prototypeTarget.origin},
    d1_databases: [{
      binding: 'DB',
      database_name: prototypeTarget.database,
      database_id: prototypeTarget.uuid,
      migrations_dir: 'migrations-personal',
    }],
    r2_buckets: [{
      binding: 'VIDEOS',
      bucket_name: prototypeTarget.bucket,
    }],
  };
}

const hashToken = value => createHash('sha256').update(value).digest('hex');
const randomHexToken = () => randomBytes(32).toString('hex');

export function buildProvisioningStatements(issued, now, expiresAt) {
  const userPlaceholders = issued.map(() => "(?,?,?,'','',?,?,?,0,0)").join(', ');
  const userParams = issued.flatMap(entry => [entry.id, entry.email, entry.displayName, now, now, entry.studioView]);
  const tokenPlaceholders = issued.map(() => '(?,?,?)').join(', ');
  const tokenParams = issued.flatMap(entry => [entry.id, entry.tokenHash, expiresAt]);
  const cleanupPlaceholders = issued.map(() => '?').join(', ');
  const cleanupParams = issued.map(entry => entry.id);
  return [
    {
      sql: `INSERT OR IGNORE INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,studio_view,submission_defaults_pending,onboarding_pending) VALUES ${userPlaceholders}`,
      params: userParams,
    },
    {
      sql: `INSERT INTO prototype_login_tokens(user_id,token_hash,expires_at) VALUES ${tokenPlaceholders} ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at`,
      params: tokenParams,
    },
    {
      sql: `DELETE FROM prototype_login_tokens WHERE user_id NOT IN (${cleanupPlaceholders})`,
      params: cleanupParams,
    },
  ];
}

export async function executeD1Query(sql, params, env = process.env, fetchImpl = fetch) {
  const response = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${prototypeTarget.account}/d1/database/${prototypeTarget.uuid}/query`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.CLOUDFLARE_API_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({sql, params}),
      signal: AbortSignal.timeout(30000),
    }
  );
  const output = await response.json().catch(() => null);
  if (!response.ok || !output?.success || !Array.isArray(output.result) || output.result.some(item => item.success !== true)) {
    throw Error('Prototype D1 link generation failed (HTTP ' + response.status + ').');
  }
  return output.result;
}

export async function generatePrototypeLogins({
  env = process.env,
  githubApi = endpoint => github(endpoint, {}, env),
  verifyTarget = (config, account) => verifyPrototypeTarget(config, account, cloudflareApi),
  queryD1 = (sql, params) => executeD1Query(sql, params, env),
  writeOutput = (path, html) => writeFile(path, html, {mode: 0o600}),
  now = () => Date.now(),
  createToken = randomHexToken,
} = {}) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main') {
    throw Error('Prototype sign-in links can only be generated from a manual run on main.');
  }
  if (!env.GITHUB_ACTOR || !env.GH_TOKEN) {
    throw Error('GitHub actor and token are required to verify repository ownership.');
  }
  if (!env.CLOUDFLARE_API_TOKEN || env.CLOUDFLARE_ACCOUNT_ID !== prototypeTarget.account) {
    throw Error('Dedicated prototype Cloudflare credentials are required.');
  }
  if (typeof env.PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE !== 'string' || env.PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE.length < 20) {
    throw Error('Configure a private artifact passphrase of at least 20 characters.');
  }
  if (!env.PROTOTYPE_LOGIN_ARTIFACT_OUTPUT) {
    throw Error('PROTOTYPE_LOGIN_ARTIFACT_OUTPUT is required.');
  }

  const repository = await githubApi('');
  if (env.GITHUB_ACTOR !== repository?.owner?.login) {
    throw Error('Only the repository owner can generate prototype sign-in links.');
  }

  await verifyTarget(prototypeTargetConfig(), env.CLOUDFLARE_ACCOUNT_ID);

  const issuedAt = now();
  const expiresAt = issuedAt + PROTOTYPE_LINK_TTL_MS;
  const issued = [];
  for (const account of PROTOTYPE_ACCOUNTS) {
    const token = createToken();
    const tokenHash = hashToken(token);
    issued.push({...account, token, tokenHash});
  }

  for (const statement of buildProvisioningStatements(issued, issuedAt, expiresAt)) {
    await queryD1(statement.sql, statement.params);
  }

  const payload = {
    expiresAt,
    accounts: issued.map(entry => ({
      name: entry.displayName,
      url: `${prototypeTarget.origin}/prototype-login#${entry.token}`,
    })),
  };
  const html = await renderLoginArtifact(payload, env.PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE);
  await writeOutput(env.PROTOTYPE_LOGIN_ARTIFACT_OUTPUT, html);
  return {expiresAt, outputPath: env.PROTOTYPE_LOGIN_ARTIFACT_OUTPUT, accountCount: issued.length};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await generatePrototypeLogins();
  console.log(JSON.stringify({accountCount: result.accountCount, expiresAt: result.expiresAt}));
}
