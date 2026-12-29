import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchBrowser} from '../scripts/browser-launch.cjs';
import {prototypeBanner} from '../scripts/prototype-banner.mjs';

test('prototype build omits sticky banner, colors the account button yellow, and exposes commit/time metadata', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const sha = 'a'.repeat(40), time = '2026-12-19T23:00:00.000Z';
  const html = '<!doctype html><html><body><header><div id="account-menu-host" class="account-menu-host"><details class="account-menu"><summary aria-label="TE · Account options">TE</summary></details></div></header><main><button id="open-classes">Open Classes</button></main></body></html>';
  for (const width of [1280, 375]) {
    await page.setViewportSize({width, height: 800});
    await page.setContent(prototypeBanner(html, sha, time));
    assert.equal(await page.locator('[data-prototype-banner]').count(), 0);
    const meta = await page.evaluate(() => ({
      build: document.body.dataset.prototypeBuild,
      commit: document.body.dataset.prototypeCommit,
      deployed: document.body.dataset.prototypeDeployed
    }));
    assert.equal(meta.build, '1');
    assert.equal(meta.commit, sha);
    assert.equal(meta.deployed, time);
    const summary = page.locator('.account-menu > summary');
    assert.equal(await summary.isVisible(), true);
    const colors = await summary.evaluate(node => {
      const style = getComputedStyle(node);
      return {bg: style.backgroundColor, color: style.color};
    });
    assert.equal(colors.bg, 'rgb(255, 223, 117)');
    assert.equal(colors.color, 'rgb(23, 23, 23)');
    await page.locator('#open-classes').focus();
    assert.equal(await page.locator('#open-classes').evaluate(node => node === document.activeElement), true);
  }
});
