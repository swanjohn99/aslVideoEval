import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../../scripts/browser-launch.cjs';
import {clips, fps, height, patch, width} from './recipe.mjs';

async function encode({name, colors, w, h, rate}) {
  const {BufferTarget, CanvasSource, Mp4OutputFormat, Output} = await import('/mediabunny.mjs');
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const target = new BufferTarget();
  const output = new Output({format: new Mp4OutputFormat(), target});
  const source = new CanvasSource(canvas, {codec: 'avc', bitrate: 24000, keyFrameInterval: 1});
  output.addVideoTrack(source, {frameRate: rate});
  await output.start();
  for (let frame = 0; frame < colors.length * rate; frame++) {
    const time = frame / rate;
    ctx.fillStyle = name === 'alternate' ? '#51285d' : '#102d42';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgb(' + colors[Math.floor(time)].join(',') + ')';
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = 'white';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(name, 40, 24);
    ctx.font = 'bold 30px monospace';
    ctx.fillText(time.toFixed(1) + 's', 12, 83);
    await source.add(time, 1 / rate);
  }
  await output.finalize();
  return Array.from(new Uint8Array(target.buffer));
}

const mode = process.argv[2];
if (!['short', 'remaining'].includes(mode)) throw new Error('Specify short or remaining');
const manifest = new URL('manifest.json', import.meta.url);
const entries = mode === 'short' ? {} : JSON.parse(await readFile(manifest, 'utf8'));
const browser = await launchBrowser(chromium);
try {
  const page = await browser.newPage();
  const bundle = new URL('../../../web/vendor/mediabunny.mjs', import.meta.url);
  await page.route('https://fixture.invalid/**', route => {
    if (route.request().url().endsWith('/mediabunny.mjs')) {
      return route.fulfill({path: fileURLToPath(bundle), contentType: 'text/javascript'});
    }
    return route.fulfill({body: '<!doctype html>', contentType: 'text/html'});
  });
  await page.goto('https://fixture.invalid/');
  for (const clip of mode === 'short' ? clips.slice(0, 1) : clips.slice(1)) {
    const {name, seconds} = clip;
    const colors = Array.from({length: seconds}, (_, i) => patch(clip, i));
    const bytes = Buffer.from(await page.evaluate(encode, {name, colors, w: width, h: height, rate: fps}));
    if (bytes.length > 500000) throw new Error(name + ' exceeds budget at ' + bytes.length);
    entries[name] = {seconds, width, height, fps, mime: 'video/mp4', bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')};
    await writeFile(new URL(name + '.mp4', import.meta.url), bytes);
    console.log(browser.version(), name, entries[name]);
  }
  await writeFile(manifest, JSON.stringify(entries, null, 2) + '\n');
} finally {
  await browser.close();
}
