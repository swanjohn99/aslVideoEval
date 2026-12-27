import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sealArchiveCompletion,
  verifyArchiveCompletion,
} from '../../cloudflare/class-archive-signing.js';

const MSG = 'RED-GREEN: archive completion seal must reject tampered or mismatched media integrity digests';

test('Archive completion seal binds server-verified media integrity digest', async () => {
  const secret = 'test-archive-signing-secret-359-0123456789';
  const signature = 'a'.repeat(64);
  const digestA = '1'.repeat(64);
  const digestB = '2'.repeat(64);

  let integrityMod;
  try {
    integrityMod = await import('../../shared/classes-data/class-archive-integrity.js');
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') assert.fail(MSG);
    throw err;
  }

  const computedA = await integrityMod.computeArchiveMediaDigest(
    ['asset-1'],
    [{id: 'asset-1', digestAlg: 'sha256-chunks-10m-v1', digest: digestA, size: 1024}]
  );
  const computedB = await integrityMod.computeArchiveMediaDigest(
    ['asset-1'],
    [{id: 'asset-1', digestAlg: 'sha256-chunks-10m-v1', digest: digestB, size: 1024}]
  );
  assert.notEqual(computedA, computedB, MSG);

  const completion = await sealArchiveCompletion(secret, signature, computedA);
  await verifyArchiveCompletion(secret, signature, completion, computedA);

  let rejected = false;
  try {
    await verifyArchiveCompletion(secret, signature, completion, computedB);
  } catch {
    rejected = true;
  }
  assert.equal(rejected, true, MSG);

  let rejectedMissing = false;
  try {
    await sealArchiveCompletion(secret, signature);
  } catch {
    rejectedMissing = true;
  }
  assert.equal(rejectedMissing, true, MSG);
});
