import {readFile, writeFile} from 'node:fs/promises';

const required = {
  REPLACE_WITH_NEW_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
  REPLACE_WITH_APP_ORIGIN: process.env.CLIPRESPONSE_APP_ORIGIN,
  REPLACE_WITH_GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
};
for (const secret of ['GOOGLE_CLIENT_SECRET']) {
  if (!process.env[secret]) throw new Error(`Deployment is missing the ${secret} GitHub Actions secret.`);
}
for (const [placeholder, value] of Object.entries(required)) {
  if (!value) throw new Error(`Deployment configuration is missing ${placeholder}. Set the matching GitHub Actions variable or secret.`);
}
const origin = new URL(process.env.CLIPRESPONSE_APP_ORIGIN);
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('CLIPRESPONSE_APP_ORIGIN must be an HTTPS origin with no path, query, credentials, or fragment.');
}
if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(process.env.GOOGLE_CLIENT_ID)) {
  throw new Error('GOOGLE_CLIENT_ID must be a Google OAuth web client ID ending in .apps.googleusercontent.com.');
}
let config = await readFile('wrangler.jsonc', 'utf8');
for (const [placeholder, value] of Object.entries(required)) config = config.replace(placeholder, () => JSON.stringify(value).slice(1, -1));
const resolved = JSON.parse(config);
if (process.env.CLOUDFLARE_WORKER_NAME) resolved.name = process.env.CLOUDFLARE_WORKER_NAME;
if (process.env.CLOUDFLARE_D1_DATABASE_NAME) resolved.d1_databases[0].database_name = process.env.CLOUDFLARE_D1_DATABASE_NAME;
if (process.env.CLOUDFLARE_R2_BUCKET_NAME) resolved.r2_buckets[0].bucket_name = process.env.CLOUDFLARE_R2_BUCKET_NAME;
if (process.env.MICROSOFT_CLIENT_ID || process.env.MICROSOFT_CLIENT_SECRET) {
  if (!/^[a-f0-9-]{36}$/i.test(process.env.MICROSOFT_CLIENT_ID || '') || !process.env.MICROSOFT_CLIENT_SECRET) {
    throw new Error('Both MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET must be configured.');
  }
  resolved.vars.MICROSOFT_CLIENT_ID = process.env.MICROSOFT_CLIENT_ID;
}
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
await writeFile('.wrangler.deploy.jsonc', JSON.stringify(resolved, null, 2) + '\n');
