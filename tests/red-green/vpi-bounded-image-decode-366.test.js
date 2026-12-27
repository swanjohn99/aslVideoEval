import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeAttachmentImage} from '../../web/image-optimization.js';

const MESSAGE = 'RED-GREEN: optimizeAttachmentImage must reject >60 MP PNG headers with IMAGE_DIMENSIONS_TOO_LARGE before decoding';

function pngHeader(width, height) {
  const bytes = new Uint8Array(45);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  const v = new DataView(bytes.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  bytes.set([0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0], 33);
  return bytes;
}

test('bounded picture decode rejects >60 MP images from headers before createImageBitmap (#366)', async t => {
  const prevBitmap = globalThis.createImageBitmap;
  const prevCanvas = globalThis.OffscreenCanvas;
  let decodeCalls = 0;
  globalThis.createImageBitmap = async () => {
    decodeCalls++;
    return {width: 100, height: 100, close() {}};
  };
  globalThis.OffscreenCanvas = class FakeCanvas {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return {drawImage() {}}; }
    async convertToBlob() { return new Blob([new Uint8Array(10)], {type: 'image/png'}); }
  };
  t.after(() => {
    globalThis.createImageBitmap = prevBitmap;
    globalThis.OffscreenCanvas = prevCanvas;
  });

  const huge = new File([pngHeader(10000, 7000)], 'huge.png', {type: 'image/png'});
  let err = null;
  try {
    await optimizeAttachmentImage(huge);
  } catch (e) {
    err = e;
  }
  assert.equal(err?.code, 'IMAGE_DIMENSIONS_TOO_LARGE', MESSAGE);
  assert.equal(decodeCalls, 0, MESSAGE);
});
