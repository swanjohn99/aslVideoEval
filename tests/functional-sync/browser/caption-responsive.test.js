import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareCaption,captionTexts} from '../../../scripts/video-review/phase-six.mjs';

test('caption CSS wraps and keyboard controls remain reachable at desktop and phone widths', {timeout:120000},async t=>{
  const setup=await prepareCaption(t,'caption-desktop');
  const context=await setup.browser.newContext({viewport:setup.viewport});
  t.after(()=>context.close());
  await setup.initialize(context);
  const page=await context.newPage();
  await page.goto(setup.url);
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000});
    for(const text of captionTexts){
      assert.equal(await page.locator('#review-caption').textContent(),text);
      const bounds=await page.locator('#review-caption').evaluate(el=>{
        const range=document.createRange();range.selectNodeContents(el);
        const box=el.parentElement.getBoundingClientRect();
        return {overflow:el.scrollWidth>el.clientWidth+1,lines:[...range.getClientRects()].map(r=>({left:r.left,right:r.right})),left:box.left,right:box.right};
      });
      assert.equal(bounds.overflow,false);
      assert.ok(bounds.lines.length>1);
      assert.ok(bounds.lines.every(r=>r.left>bounds.left&&r.right<bounds.right));
      await page.locator('#caption-next').focus();
      await page.keyboard.press('Enter');
    }
    await page.locator('#caption-next').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#caption-play').evaluate(el=>document.activeElement===el),true);
    const box=await page.locator('#caption-play').boundingBox();
    assert.ok(box.x>=0&&box.x+box.width<=width);
  }
});
