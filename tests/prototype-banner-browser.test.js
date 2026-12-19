import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchBrowser} from '../scripts/browser-launch.cjs';
import {prototypeBanner} from '../scripts/prototype-banner.mjs';

test('prototype banner visibly identifies exact source and time at desktop and mobile widths', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const sha = 'a'.repeat(40), time = '2026-12-19T23:00:00.000Z';
  for (const width of [1280,375]) {
    await page.setViewportSize({width,height:800});
    await page.setContent(prototypeBanner('<!doctype html><html><body><main><button>Open Classes</button></main></body></html>',sha,time));
    const banner = page.getByRole('complementary', {name:'Prototype environment'});
    assert.equal(await banner.isVisible(),true);
    assert.match(await banner.textContent(),new RegExp(sha));
    assert.ok((await banner.textContent()).includes(time));
    assert.ok((await banner.boundingBox()).height >= 40);
    await page.getByRole('button',{name:'Open Classes'}).focus();
    assert.equal(await page.getByRole('button',{name:'Open Classes'}).evaluate(node => node === document.activeElement),true);
  }
});
