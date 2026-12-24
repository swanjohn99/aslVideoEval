import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';
import {clips, fps, height, patch, width} from '../fixtures/video/recipe.mjs';
import {nativePlayback, videoPayload} from './mp4-helper.mjs';

test('Chromium plays the synthetic MP4s and presents the expected frame after each seek', {timeout: 90000}, async t => {
  const manifest = JSON.parse(await readFile(new URL('../fixtures/video/manifest.json', import.meta.url), 'utf8'));
  const selected = Object.keys(manifest).length === 1 ? clips.slice(0, 1) : clips;
  assert.deepEqual(Object.keys(manifest).sort(), selected.map(clip => clip.name).sort());
  const hashes = new Set();
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  t.diagnostic('Chromium ' + browser.version() + ' on ' + process.platform);
  const page = await browser.newPage();
  for (const clip of selected) {
    const {name, seconds} = clip;
    const payload = await videoPayload(name);
    const bytes = payload.buffer.length;
    const sha256 = createHash('sha256').update(payload.buffer).digest('hex');
    assert.ok(bytes > 0 && bytes <= 500000, name + ' size ' + bytes);
    assert.deepEqual(manifest[name], {seconds, width, height, fps, mime: payload.mimeType, bytes, sha256}, name);
    assert.ok(!hashes.has(sha256), name + ' duplicates another fixture');
    hashes.add(sha256);
    const targets = name === 'short' ? [5.5] : [5.5, 30.5, 90.5];
    const result = await nativePlayback(page, payload, targets);
    t.diagnostic(name + ' ' + JSON.stringify(result));
    assert.equal(result.width, width, name);
    assert.equal(result.height, height, name);
    assert.ok(Math.abs(result.duration - seconds) <= 1 / fps, name + ' duration ' + result.duration);
    assert.ok(result.advanced > 0 && result.presented > 0, name + ' must advance and present a frame');
    assert.deepEqual(result.samples.map(sample => sample.target), targets);
    for (const {target, time, mediaTime, rgb} of result.samples) {
      const expected = patch(clip, Math.floor(target));
      const detail = JSON.stringify({name, target, time, mediaTime, expected, rgb});
      assert.ok(Math.abs(time - target) <= 0.25 && Math.abs(mediaTime - target) <= 0.25, detail);
      assert.ok(expected.every((channel, i) => Math.abs(channel - rgb[i]) <= 16), detail);
    }
  }
});
