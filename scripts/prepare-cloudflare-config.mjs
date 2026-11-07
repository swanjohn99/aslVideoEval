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
JSON.parse(config); // Fail before migration if the resolved binding configuration is invalid.
await writeFile('.wrangler.deploy.jsonc', config);
