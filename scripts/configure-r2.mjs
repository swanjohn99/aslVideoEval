import {appendFile} from 'node:fs/promises';

// Routine deploys validate R2 without rewriting configuration.
const verifyOnly = process.argv.includes('--verify-only');
if (process.argv.slice(2).some(arg => arg !== '--verify-only')) throw new Error('Usage: configure-r2.mjs [--verify-only]');

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error('Set the michelle_cloudflare_token deployment secret to a Cloudflare API token with Workers, D1, and R2 Storage Write permissions.');

async function api(path, options = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...options, headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
  });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(`Cloudflare configuration failed (${response.status}): ${(data.errors || []).map(error => error.message).join('; ')}`);
  return data.result;
}

let account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!account) {
  const accounts = await api('/accounts');
  if (accounts.length !== 1) throw new Error('Set CLOUDFLARE_ACCOUNT_ID as an Actions variable or secret to select the deployment account.');
  account = accounts[0].id;
}
if (!/^[a-f0-9]{32}$/i.test(account)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be a Cloudflare account ID.');
if (process.env.GITHUB_ENV) await appendFile(process.env.GITHUB_ENV, `CLOUDFLARE_ACCOUNT_ID=${account}\n`);

const bucket = process.env.CLOUDFLARE_R2_BUCKET_NAME || 'clipresponse-videos';
const base = `/accounts/${account}/r2/buckets/${bucket}`;
// Fail rather than create a bucket in an unexpected account.
await api(base);
const managed = await api(`${base}/domains/managed`);
if (managed.enabled) {
  if (verifyOnly) throw new Error(`${bucket} has a public R2.dev endpoint. Run staging manually with configure_infrastructure enabled.`);
  await api(`${base}/domains/managed`, {method: 'PUT', body: JSON.stringify({enabled: false})});
}
const custom = await api(`${base}/domains/custom`);
if ((custom.domains || []).some(domain => domain.enabled)) throw new Error(`${bucket} has an enabled public custom domain. Disable public bucket access before deploying private participant storage.`);

const lifecycle = await api(`${base}/lifecycle`);
const id = 'still-student-archive-seven-days';
const rule = (lifecycle.rules || []).find(rule => rule.id === id);
if (verifyOnly) {
  if (!rule?.enabled || rule.conditions?.prefix !== 'Archive/' ||
      rule.deleteObjectsTransition?.condition?.type !== 'Age' ||
      rule.deleteObjectsTransition.condition.maxAge !== 7 * 86400) {
    throw new Error(`${bucket} Archive retention is not configured. Run staging manually with configure_infrastructure enabled.`);
  }
  console.log(`Verified private ${bucket} bucket and seven-day Archive retention (read-only).`);
} else {
  const rules = (lifecycle.rules || []).filter(rule => rule.id !== id);
  rules.push({id, enabled: true, conditions: {prefix: 'Archive/'},
    deleteObjectsTransition: {condition: {type: 'Age', maxAge: 7 * 86400}}});
  await api(`${base}/lifecycle`, {method: 'PUT', body: JSON.stringify({rules})});
  console.log(`Verified private ${bucket} bucket and configured seven-day Archive retention; preserved other lifecycle rules.`);
}
