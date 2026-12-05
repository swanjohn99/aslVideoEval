// Read-only preflight for PR 7. Deliberately never creates resources,
// seeds databases, deploys a worker, or enables experiment writes.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const target = Object.freeze({
  worker: 'clipresponse-classes-data-staging',
  origin: 'https://clipresponse-classes-data-staging.michelle-boruah.workers.dev',
  authDatabase: 'clipresponse-classes-data-staging-auth',
  experimentDatabase: 'clipresponse-classes-data-staging-data',
  bucket: 'clipresponse-classes-data-staging-videos'
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = reason => { throw new Error('Classes data isolation preflight: ' + reason); };

export function assertIsolatedConfig(config) {
  if (config?.name !== target.worker || config.vars?.APP_ORIGIN !== target.origin ||
      config.workers_dev !== true || config.env || config.route || config.routes?.length ||
      config.triggers?.crons?.length)
    fail('unexpected worker, origin, overrides, routes or scheduled triggers');
  if (config.vars.CLASSES_DATA_ENABLED !== '0')
    fail('preflight requires the experiment disabled; it cannot activate writes');
  if (config.main !== 'cloudflare/personal-worker.js' ||
      config.assets?.binding !== 'ASSETS' || config.assets?.directory !== './dist' ||
      config.assets?.run_worker_first !== true || config.assets?.html_handling !== 'none')
    fail('unexpected worker entry or asset routing');
  const databases = config.d1_databases;
  if (!Array.isArray(databases) || databases.length !== 2)
    fail('exactly two isolated database bindings are required');
  const auth = databases.find(db => db.binding === 'DB');
  const data = databases.find(db => db.binding === 'CLASSES_DATA_DB');
  if (auth?.database_name !== target.authDatabase || auth.migrations_dir !== 'migrations-personal' ||
      data?.database_name !== target.experimentDatabase || data.migrations_dir !== 'migrations-classes-data' ||
      !uuid.test(auth.database_id) || !uuid.test(data.database_id) ||
      auth.database_id.toLowerCase() === data.database_id.toLowerCase() ||
      auth.preview_database_id || data.preview_database_id)
    fail('incorrect or overlapping database identities/migrations');
  if (config.r2_buckets?.length !== 1 || config.r2_buckets[0]?.binding !== 'VIDEOS' ||
      config.r2_buckets[0]?.bucket_name !== target.bucket || config.r2_buckets[0]?.preview_bucket_name)
    fail('media binding must also be isolated');
  if (config.services?.length || config.dispatch_namespaces?.length)
    fail('unexpected cross-worker bindings');
  return {worker: target.worker, origin: target.origin, authDatabaseId: auth.database_id,
    experimentDatabaseId: data.database_id, bucket: target.bucket};
}

export async function verifyRemoteIdentity(config, {account, token, fetchImpl = globalThis.fetch} = {}) {
  const expected = assertIsolatedConfig(config);
  if (!/^[0-9a-f]{32}$/i.test(account || '') || !token || typeof fetchImpl !== 'function')
    fail('authenticated Cloudflare account required');
  const root = 'https://api.cloudflare.com/client/v4/accounts/' + account;
  async function get(path) {
    const response = await fetchImpl(root + path, {
      method: 'GET', headers: {Authorization: 'Bearer ' + token},
      signal: AbortSignal.timeout(15000), redirect: 'error'
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success !== true || !body.result) fail('remote identity could not be verified');
    return body.result;
  }
  for (const [id, name] of [[expected.authDatabaseId, target.authDatabase],
    [expected.experimentDatabaseId, target.experimentDatabase]]) {
    const db = await get('/d1/database/' + id);
    if (db.uuid?.toLowerCase() !== id.toLowerCase() || db.name !== name)
      fail('remote database identity does not match the isolated target');
  }
  const bucket = await get('/r2/buckets/' + encodeURIComponent(target.bucket));
  if (bucket.name !== target.bucket) fail('remote bucket identity does not match');
  return {...expected, account, featureEnabled: false, remoteResourceIdentityVerified: true,
    deploymentVerified: false, fixtureVerified: false, writesAvailableVerified: false};
}

async function main() {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3 || resolve(path) === resolve('wrangler.jsonc') ||
      resolve(path) === resolve('.wrangler.deploy.jsonc'))
    fail('supply an explicit experiment-only JSON configuration file');
  const config = JSON.parse(await readFile(path, 'utf8'));
  const report = await verifyRemoteIdentity(config, {
    account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN
  });
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
