import {readFile, writeFile} from 'node:fs/promises';

const required = {
  REPLACE_WITH_NEW_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
  REPLACE_WITH_APP_ORIGIN: process.env.CLIPRESPONSE_APP_ORIGIN,
  REPLACE_WITH_VERIFIED_RESEND_SENDER: process.env.CLIPRESPONSE_EMAIL_FROM,
  REPLACE_WITH_TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
};
for (const secret of ['RESEND_API_KEY', 'TURNSTILE_SECRET_KEY']) {
  if (!process.env[secret]) throw new Error(`Deployment is missing the ${secret} GitHub Actions secret.`);
}
for (const [placeholder, value] of Object.entries(required)) {
  if (!value) throw new Error(`Deployment configuration is missing ${placeholder}. Set the matching GitHub Actions variable or secret.`);
}
let config = await readFile('wrangler.jsonc', 'utf8');
for (const [placeholder, value] of Object.entries(required)) config = config.replace(placeholder, value.replaceAll('\\', '\\\\').replaceAll('"', '\\"'));
await writeFile('.wrangler.deploy.jsonc', config);
