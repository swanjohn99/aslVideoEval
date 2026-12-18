// Check actual browser line boxes against the video, including unspaced notes.
const {launchBrowser} = require('./browser-launch.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'caption-layout');
const longWord = '123ghjjhkkhkhkkjdjflasjflajfklasdjfalkdsjfalskdjflkasjflakejflkwejflwkejflkwefjlkfjlkefjlkwefjlkfjlkefjwlekjwlkrjlwkerw'.repeat(3);

(async () => {
  fs.mkdirSync(output, {recursive: true});
  const browser = await launchBrowser(loadPlaywright().chromium, browserOptions(output));
  try {
    const page = await browser.newPage({viewport: {width: 1200, height: 900}});
    await page.setContent('<div class="video-shell"><p id="feedback-subtitle" class="feedback-subtitle"></p></div>');
    await page.addStyleTag({path: path.join(root, 'web', 'style.css')});
    for (const [width, height] of [[800, 450], [320, 570], [330, 186]]) {
      await page.locator('.video-shell').evaluate((shell, size) => {
        shell.style.width = size.width + 'px'; shell.style.height = size.height + 'px';
      }, {width, height});
      for (const text of [longWord, 'Keep your palm facing outward while moving your hand slowly. '.repeat(3), 'First line\nSecond line']) {
        await page.locator('#feedback-subtitle').evaluate((caption, text) => {caption.textContent = text;}, text);
        const bounds = await page.locator('#feedback-subtitle').evaluate(caption => {
          const range = document.createRange(); range.selectNodeContents(caption);
          const video = caption.parentElement.getBoundingClientRect();
          return {left: video.left, right: video.right, client: caption.clientWidth, scroll: caption.scrollWidth,
            lines: [...range.getClientRects()].map(rect => ({left: rect.left, right: rect.right}))};
        });
        assert.ok(bounds.scroll <= bounds.client + 1, `No caption overflow at video width ${width}`);
        assert.ok(bounds.lines.length > 1, `Long notes and explicit newlines wrap at video width ${width}`);
        assert.ok(bounds.lines.every(line => line.left > bounds.left && line.right < bounds.right),
          `Every rendered line stays inside the ${width}px video`);
        if (text === longWord) await page.screenshot({path: path.join(output, `long-word-${width}.png`)});
      }
    }
    await page.locator('.video-shell').evaluate(shell => {shell.style.width = '800px';});
    await page.locator('#feedback-subtitle').evaluate(caption => {
      caption.textContent = 'Keep your palm facing outward while moving your hand slowly.';
    });
    const height = await page.locator('#feedback-subtitle').evaluate(caption =>
      caption.clientHeight - parseFloat(getComputedStyle(caption).lineHeight));
    assert.ok(height < 11, 'A sentence that fits the video uses one line, rather than half the video width');
    console.log('PASS: caption line bounds for landscape, portrait, and phone widths; unspaced text, sentences, and explicit newlines.');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
