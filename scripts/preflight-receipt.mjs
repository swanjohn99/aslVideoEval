import {createHash} from 'node:crypto';
import {appendFileSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const RECEIPT_OPEN = '<!-- preflight-receipt';
const RECEIPT_CLOSE = '-->';

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function checkLocalGuards({dirty, base, targetCommit, stampMatches, depsPresent}) {
  const errors = [];
  if (!depsPresent || !stampMatches) {
    errors.push('Dependencies or setup stamp missing/stale. Run npm run preflight:setup and retry.');
  }
  if (base !== targetCommit) {
    errors.push('Target has advanced. Run git fetch origin main and update the branch before relying on preflight.');
  }
  if (dirty) {
    errors.push('Working tree has uncommitted changes. Commit intended changes and retry.');
  }
  return errors;
}

export function buildReceipt({
  head,
  base,
  tree,
  lockHash,
  workflowHash,
  checks,
  nodeVersion = process.version,
  platform = `${process.platform}-${process.arch}`,
  completedAt = new Date().toISOString()
}) {
  return {
    schema: 1,
    mode: 'full',
    head,
    base,
    tree,
    lockHash,
    workflowHash,
    nodeVersion,
    platform,
    completedAt,
    checks
  };
}

export function formatReceiptBlock(receipt) {
  return `${RECEIPT_OPEN}\n${JSON.stringify(receipt)}\n${RECEIPT_CLOSE}`;
}

export function extractReceipt(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf(RECEIPT_OPEN);
  if (start < 0) return null;
  const bodyStart = start + RECEIPT_OPEN.length;
  const end = text.indexOf(RECEIPT_CLOSE, bodyStart);
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(text.slice(bodyStart, end).trim());
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function verifyReceipt(receipt, {head, base, tree, lockHash, workflowHash, expectedJobs}) {
  if (!receipt || typeof receipt !== 'object') return {valid: false, reason: 'No preflight receipt found'};
  if (receipt.schema !== 1) return {valid: false, reason: `Unsupported receipt schema: ${receipt.schema}`};
  if (receipt.mode !== 'full') return {valid: false, reason: `Receipt mode must be full (got ${receipt.mode})`};
  if (receipt.head !== head) return {valid: false, reason: `Receipt head ${receipt.head} does not match PR head ${head}`};
  if (receipt.base !== base) return {valid: false, reason: `Receipt base ${receipt.base} does not match current base ${base}`};
  if (receipt.tree !== tree) return {valid: false, reason: 'Receipt tree hash does not match candidate tree'};
  if (receipt.lockHash !== lockHash) return {valid: false, reason: 'Receipt package-lock.json hash mismatch'};
  if (receipt.workflowHash !== workflowHash) return {valid: false, reason: 'Receipt pr-acceptance.yml hash mismatch'};
  if (!receipt.checks || typeof receipt.checks !== 'object') return {valid: false, reason: 'Receipt missing checks map'};
  for (const job of expectedJobs) {
    if (receipt.checks[job]?.passed !== true) {
      return {valid: false, reason: `Receipt missing passing result for mandatory job: ${job}`};
    }
  }
  return {valid: true};
}

function writeOutput(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

export function experimentalRef(ref) {
  return ref === 'ci-prototype' || Boolean(ref?.startsWith('ci-proto/'));
}

function verifyPullRequest() {
  // Legacy receipts are diagnostics only. No candidate input may waive a hosted job.
  writeOutput('skip_heavy', 'false');
  writeOutput('reason', 'independent-evidence-required');
  console.log('Full hosted validation required. PR descriptions are not independent evidence.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === 'verify') verifyPullRequest();
  else {
    console.error('Usage: node scripts/preflight-receipt.mjs verify');
    process.exit(2);
  }
}
