import test from 'node:test';
import assert from 'node:assert/strict';
import * as archiveFormat from '../../web/class-archive-format.js';

const MSG = 'RED-GREEN: encrypted class archive must expose random-access range reader and Service Worker byte-range parser';

test('Encrypted class archive streams bounded byte ranges without full-file buffering', async () => {
  assert.equal(typeof archiveFormat.createArchiveMediaReader, 'function', MSG);

  let swMod;
  let playbackMod;
  try {
    swMod = await import('../../web/archive-media-sw.js');
    playbackMod = await import('../../web/class-archive-playback.js');
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') assert.fail(MSG);
    throw err;
  }

  assert.equal(typeof swMod.parseByteRange, 'function', MSG);
  assert.equal(typeof playbackMod.createArchiveMediaSource, 'function', MSG);
  assert.deepEqual(swMod.parseByteRange('bytes=0-1023', 4096), {start: 0, end: 1023});
  assert.deepEqual(swMod.parseByteRange('bytes=-512', 4096), {start: 3584, end: 4095});
  assert.equal(swMod.parseByteRange('bytes=5000-6000', 4096), null);
  assert.equal(swMod.parseByteRange('bytes=0-99999999', 100_000_000, 1024).end, 1023);
});
