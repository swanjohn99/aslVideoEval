import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,draftCorrection,publishCorrection,tile} from '../../helpers/studio-video.mjs';

test('published feedback opens by keyboard and remains read-only at desktop and phone widths', {timeout:120000},async t=>{
  const room=await classroom(t);
  await draftCorrection(room);await publishCorrection(room);
  const page=room.student.page;
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000});
    const refreshed=page.waitForResponse(r=>r.url().includes('/student/classes/revisions')&&r.ok());
    await page.goto(room.url);
    await refreshed;
    await page.locator(tile).click();
    const marker=page.locator('[data-evaluation-markers] button');
    await marker.focus();
    await page.keyboard.press('Enter');
    const note=page.locator('#studio-evaluation-published-feedback-note');
    await note.waitFor();
    assert.equal(await note.inputValue(),'Review the handshape');
    assert.equal(await note.isEditable(),false);
    await note.focus();
    assert.equal(await note.evaluate(el=>document.activeElement===el),true);
  }
});
