import test from 'node:test';
import assert from 'node:assert/strict';

const MSG = 'RED-GREEN: library ZIP import must normalize title keys and compute canonical media fingerprints for duplicate detection';

test('Local-first library ZIP import normalizes titles and fingerprints duplicate media', async () => {
  let dupMod;
  try {
    dupMod = await import('../../web/library-import-duplicates.js');
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') assert.fail(MSG);
    throw err;
  }

  assert.equal(typeof dupMod.normalizeTitleKey, 'function', MSG);
  assert.equal(typeof dupMod.fingerprintBlob, 'function', MSG);
  assert.equal(dupMod.normalizeTitleKey('  Unit 1: Greetings  '), 'unit 1: greetings');

  const fpA = await dupMod.fingerprintBlob(new Blob(['same-media-bytes'], {type: 'video/mp4'}));
  const fpB = await dupMod.fingerprintBlob(new Blob(['same-media-bytes'], {type: 'video/mp4'}));
  const fpC = await dupMod.fingerprintBlob(new Blob(['different-bytes'], {type: 'video/mp4'}));
  assert.match(fpA, /^fp:sha256-chunks-10m-v1:[a-f0-9]{64}:16$/, MSG);
  assert.equal(fpA, fpB);
  assert.notEqual(fpA, fpC);
  assert.equal(await dupMod.fingerprintBlob(new Blob([])), null);
});
