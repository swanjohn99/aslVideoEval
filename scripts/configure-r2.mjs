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
const abortRule = {id:'abort-incomplete-multipart-seven-days',enabled:true,conditions:{prefix:''},
  abortMultipartUploadsTransition:{condition:{type:'Age',maxAge:604800}}};
const current=lifecycle.rules||[];
function hasAbort(rules) {
  return rules.some(rule=>rule.enabled && rule.conditions?.prefix==='' &&
    rule.abortMultipartUploadsTransition?.condition?.type==='Age' &&
    rule.abortMultipartUploadsTransition.condition.maxAge===604800);
}
function verifyRules(rules) {
  if(rules.some(rule=>rule.enabled && rule.deleteObjectsTransition))
    throw new Error(`${bucket} has a completed-object deletion lifecycle rule; remove it before deployment.`);
  if(!hasAbort(rules))throw new Error(`${bucket} needs a seven-day incomplete multipart abort rule; run infrastructure configuration.`);
}
if(verifyOnly){
  verifyRules(current);
} else {
  // Remove completed-object expiration, preserving other transitions.
  let rules=current.filter(rule=>rule.id!=='still-student-archive-seven-days').map(rule=>{
    const {deleteObjectsTransition,...other}=rule;
    return other;
  }).filter(rule=>rule.abortMultipartUploadsTransition || rule.storageClassTransitions?.length);
  if(!hasAbort(rules)){
    rules=rules.filter(rule=>rule.id!==abortRule.id);
    rules.push(abortRule);
  }
  if(JSON.stringify(rules)!==JSON.stringify(current))
    await api(`${base}/lifecycle`,{method:'PUT',body:JSON.stringify({rules})});
  verifyRules((await api(`${base}/lifecycle`)).rules||[]);
}
console.log(`Verified private ${bucket}: incomplete multipart abort after seven days; no enabled completed-object deletion.`);
