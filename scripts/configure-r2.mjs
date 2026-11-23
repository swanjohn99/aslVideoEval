import {appendFile} from 'node:fs/promises';

// Normal verification is read-only. Retiring the one obsolete lifecycle rule
// is an idempotent, narrow migration: never modify unrelated bucket settings.
const verifyOnly = process.argv.includes('--verify-only');
const retireArchive = process.argv.includes('--retire-obsolete-archive');
if ((verifyOnly && retireArchive) || process.argv.slice(2).some(arg => !['--verify-only','--retire-obsolete-archive'].includes(arg)))
  throw new Error('Usage: configure-r2.mjs [--verify-only | --retire-obsolete-archive]');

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
  if (verifyOnly || retireArchive) throw new Error(`${bucket} has a public R2.dev endpoint. Run staging manually with configure_infrastructure enabled.`);
  await api(`${base}/domains/managed`, {method: 'PUT', body: JSON.stringify({enabled: false})});
}
const custom = await api(`${base}/domains/custom`);
if ((custom.domains || []).some(domain => domain.enabled)) throw new Error(`${bucket} has an enabled public custom domain. Disable public bucket access before deploying private participant storage.`);

const lifecycle = await api(`${base}/lifecycle`);
// The Worker enforces per-class retention using D1's last-media-update clock.
// The previous fixed 7-day R2 rule could erase Archive/ objects before the
// owner's 60/90/180/365/730-day policy. Retire it without changing unrelated rules.
const obsolete = (lifecycle.rules || []).find(rule => rule.id === 'still-student-archive-seven-days');
if (verifyOnly) {
  if (obsolete?.enabled)
    throw new Error(`${bucket} still has early Archive/ deletion. Run staging manually with configure_infrastructure enabled before deployment.`);
  console.log(`Verified private ${bucket} bucket with no obsolete seven-day Archive lifecycle rule (read-only).`);
} else if (retireArchive) {
  if (obsolete) {
    const rules = (lifecycle.rules || []).filter(rule => rule.id !== 'still-student-archive-seven-days');
    await api(`${base}/lifecycle`, {method: 'PUT', body: JSON.stringify({rules})});
    console.log(`Removed obsolete seven-day Archive rule from ${bucket}; preserved ${rules.length} unrelated rules.`);
  } else {
    console.log(`Obsolete Archive rule is already absent from ${bucket}; no configuration write needed.`);
  }
  const updated = await api(`${base}/lifecycle`);
  if ((updated.rules || []).some(rule => rule.id === 'still-student-archive-seven-days'))
    throw new Error(`Obsolete Archive lifecycle rule remains present in ${bucket} after migration.`);
} else {
  const rules = (lifecycle.rules || []).filter(rule => rule.id !== 'still-student-archive-seven-days');
  await api(`${base}/lifecycle`, {method: 'PUT', body: JSON.stringify({rules})});
  console.log(`Removed obsolete seven-day Archive rule; preserved all unrelated R2 lifecycle rules.`);
}
