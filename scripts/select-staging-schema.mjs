import {createHash, randomBytes} from 'node:crypto';
import {readFile, readdir, writeFile, appendFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const baseDb = 'clipresponse-staging';
const baseBucket = 'clipresponse-videos-staging';
const stagingOrigin = 'https://clipresponse-staging.michelle-boruah.workers.dev';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function schemaFingerprint(dir) {
  const files = (await readdir(dir)).filter(name => name.endsWith('.sql')).sort();
  if (!files.length) throw new Error('No D1 migrations found; refusing staging resource selection.');
  const hash = createHash('sha256');
  for (const name of files) {
    const content = await readFile(join(dir, name));
    hash.update(JSON.stringify([name, content.length]) + '\n');
    hash.update(content);
  }
  return hash.digest('hex').slice(0, 24);
}

export function resourceNames(fingerprint) {
  if (!/^[0-9a-f]{24}$/.test(fingerprint)) throw new Error('Invalid schema fingerprint.');
  return {database: baseDb + '-' + fingerprint, bucket: baseBucket + '-' + fingerprint};
}

export function validClassesBinding(config) {
  return config.d1_databases?.length===1;
}

export function assertStaging(config, names = {database: baseDb, bucket: baseBucket}) {
  const db = config.d1_databases?.[0];
  const bucket = config.r2_buckets?.[0];
  if (config.name !== baseDb || config.vars?.APP_ORIGIN !== stagingOrigin ||
      !validClassesBinding(config) || config.r2_buckets.length !== 1 ||
      db?.binding !== 'DB' || db.database_name !== names.database ||
      !uuid.test(db.database_id) || db.migrations_dir !== 'migrations-personal' ||
      bucket?.binding !== 'VIDEOS' || bucket.bucket_name !== names.bucket)
    throw new Error('Refusing resource changes outside isolated ClipResponse staging.');
}

export async function selectResources(config, api, fingerprint, {requireFresh=false}={}) {
  assertStaging(config);
  const names = resourceNames(fingerprint);
  const original = await api('/d1/database/' + config.d1_databases[0].database_id);
  if (original.name !== baseDb) throw new Error('Configured staging D1 ID does not belong to the staging database.');
  const databases = await api('/d1/database?name=' + encodeURIComponent(names.database));
  if (!Array.isArray(databases)) throw new Error('Unexpected D1 list response.');
  let database = databases.find(item => item.name === names.database);
  const listed = await api('/r2/buckets?name_contains=' + encodeURIComponent(names.bucket));
  if (!Array.isArray(listed.buckets)) throw new Error('Unexpected R2 list response.');
  const bucketExists = listed.buckets.some(item => item.name === names.bucket);
  if (requireFresh && (database || bucketExists)) throw new Error('Reset target already exists; refusing to reuse staging data.');
  if (!database) database = await api('/d1/database', {method:'POST', body:JSON.stringify({name:names.database})});
  if (database.name !== names.database || !uuid.test(database.uuid))
    throw new Error('Unexpected staging database identity.');
  if (!bucketExists)
    await api('/r2/buckets', {method:'POST', body:JSON.stringify({name:names.bucket})});
  const next = structuredClone(config);
  next.d1_databases[0].database_name = names.database;
  next.d1_databases[0].database_id = database.uuid;
  next.r2_buckets[0].bucket_name = names.bucket;
  assertStaging(next, names);
  return next;
}

export async function chooseResourceFingerprint(fingerprint, {reset=false, fetchRelease=()=>fetch(stagingOrigin+'/api/lifecycle/release',{cache:'no-store',signal:AbortSignal.timeout(15000)})}={}) {
  if (reset) return randomBytes(12).toString('hex');
  // Once initialized, migrate the same isolated resources. A later schema
  // fingerprint must never strand work accepted during manual acceptance.
  const deployed=await fetchRelease();
  if(deployed.ok){
    const release=await deployed.json();
    if(release.release_id){
      if(!/^[a-f0-9]{24}$/.test(release.resource_fingerprint||''))throw new Error('Deployed lifecycle resource identity is missing; refuse to switch staging resources.');
      fingerprint=release.resource_fingerprint;
    }
  // The pre-PRD-7 authenticated router returns 401 for this then-unknown URL.
  }else if(![401,404].includes(deployed.status))throw new Error('Could not establish the current staging release; refusing resource selection.');
  return fingerprint;
}

async function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !/^[a-f0-9]{32}$/i.test(account || '')) throw new Error('Staging Cloudflare credentials are required.');
  const configPath = '.wrangler.deploy.jsonc';
  const config = JSON.parse(await readFile(configPath,'utf8'));
  assertStaging(config);
  const reset = process.env.RESET_STAGING_DATA === 'true';
  if (reset && process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('Staging reset requires manual workflow dispatch.');
  const fingerprint = await chooseResourceFingerprint(await schemaFingerprint(config.d1_databases[0].migrations_dir), {reset});
  const api = async (path, options = {}) => {
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + account + path, {
      ...options, headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json'}
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error('Staging resource selection failed (' + response.status + '): ' + (result.errors || []).map(error => error.message).join('; '));
    return result.result;
  };
  const next = await selectResources(config, api, fingerprint, {requireFresh:reset});
  next.vars.LIFECYCLE_RESOURCE_FINGERPRINT=fingerprint;
  await writeFile(configPath, JSON.stringify(next,null,2) + '\n');
  if (process.env.GITHUB_OUTPUT)
    await appendFile(process.env.GITHUB_OUTPUT, 'database_name=' + next.d1_databases[0].database_name + '\nbucket_name=' + next.r2_buckets[0].bucket_name + '\n');
  console.log('Selected staging resource fingerprint ' + fingerprint + ': ' + next.d1_databases[0].database_name + ' / ' + next.r2_buckets[0].bucket_name + (reset ? '. Explicit reset: new empty resources; previous resources retained but no longer selected.' : '. Existing initialized resources and previous resources are retained.'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
