import {readFile, writeFile} from 'node:fs/promises';
import {releaseManifest} from './lifecycle-release.mjs';
import {assertPrototype} from './prototype-target.mjs';

const prototypeLinkMode = process.env.CLOUDFLARE_WORKER_NAME === 'clipresponse-prototype'
  && process.env.PROTOTYPE_LOGIN_LINKS_ENABLED === '1';
const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
const required = {
  REPLACE_WITH_NEW_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
  REPLACE_WITH_APP_ORIGIN: process.env.CLIPRESPONSE_APP_ORIGIN,
  ...(prototypeLinkMode ? {} : {REPLACE_WITH_GOOGLE_CLIENT_ID: googleClientId}),
};
if (!prototypeLinkMode) {
  for (const secret of ['GOOGLE_CLIENT_SECRET']) {
    if (!process.env[secret]) throw new Error(`Deployment is missing the ${secret} GitHub Actions secret.`);
  }
}
for (const [placeholder, value] of Object.entries(required)) {
  if (!value) throw new Error(`Deployment configuration is missing ${placeholder}. Set the matching GitHub Actions variable or secret.`);
}
const origin = new URL(process.env.CLIPRESPONSE_APP_ORIGIN);
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('CLIPRESPONSE_APP_ORIGIN must be an HTTPS origin with no path, query, credentials, or fragment.');
}
if ((!prototypeLinkMode || googleClientId) && !/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(googleClientId)) {
  throw new Error('GOOGLE_CLIENT_ID must be a Google OAuth web client ID ending in .apps.googleusercontent.com.');
}
let config = await readFile('wrangler.jsonc', 'utf8');
for (const [placeholder, value] of Object.entries({...required, REPLACE_WITH_GOOGLE_CLIENT_ID: googleClientId})) {
  config = config.replace(placeholder, () => JSON.stringify(value).slice(1, -1));
}
const resolved = JSON.parse(config);
if (prototypeLinkMode) resolved.vars.PROTOTYPE_LOGIN_LINKS_ENABLED = '1';
const manifest=JSON.parse(await readFile('dist/lifecycle-release.json','utf8'));
if(manifest.release_id!==(await releaseManifest()).release_id)throw new Error('Rebuild the complete client/Worker before preparing deployment.');
resolved.vars.LIFECYCLE_RELEASE_ID=manifest.release_id;
resolved.vars.LIFECYCLE_SCHEMA_FINGERPRINT=manifest.schema_fingerprint;
if (process.env.CLOUDFLARE_WORKER_NAME) resolved.name = process.env.CLOUDFLARE_WORKER_NAME;
if (process.env.CLOUDFLARE_D1_DATABASE_NAME) resolved.d1_databases[0].database_name = process.env.CLOUDFLARE_D1_DATABASE_NAME;
if (process.env.CLOUDFLARE_R2_BUCKET_NAME) resolved.r2_buckets[0].bucket_name = process.env.CLOUDFLARE_R2_BUCKET_NAME;
if (process.env.RECORDER_WORKER_NAME) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(process.env.RECORDER_WORKER_NAME)) throw new Error('Invalid RECORDER_WORKER_NAME.');
  resolved.services = [{binding: 'RECORDER', service: process.env.RECORDER_WORKER_NAME}];
}
if (resolved.name === 'clipresponse-staging') {
  if (resolved.d1_databases[0].database_name !== 'clipresponse-staging' ||
      resolved.r2_buckets[0].bucket_name !== 'clipresponse-videos-staging') {
    throw new Error('Staging must use isolated D1 and R2 resources.');
  }
  if (!origin.hostname.startsWith('clipresponse-staging.') || !origin.hostname.endsWith('.workers.dev')) {
    throw new Error('Staging APP_ORIGIN must use the clipresponse-staging workers.dev hostname.');
  }
}
if (resolved.name === 'clipresponse-prototype') assertPrototype(resolved, process.env.CLOUDFLARE_ACCOUNT_ID);
await writeFile('.wrangler.deploy.jsonc', JSON.stringify(resolved, null, 2) + '\n');
