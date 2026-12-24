import {setTimeout as hold} from 'node:timers/promises';
import {classroom, uploadInstruction, replaceInstruction, draftCorrection, publishCorrection,
  player, tile, correction, seek} from '../../tests/helpers/studio-video.mjs';

export const roles = {replacement: 'teacher', correction: 'student'};
export async function preparePhaseFive(t, name) {
  const room = await classroom(t);
  if (name === 'replacement') {
    await uploadInstruction(room);
  } else {
    await draftCorrection(room);
    await publishCorrection(room);
  }
  const actor = name === 'replacement' ? room.teacher : room.student;
  const storageState = await actor.context.storageState();
  if (name === 'replacement') await actor.page.close();
  return {browser: actor.context.browser(), storageState,
    url: name === 'replacement' ? new URL('/classes', room.url).href : room.url, room};
}
export const phaseFive = {
  async replacement(page, step, setup) {
    setup.room.teacher.page = page;
    for (const [key] of [['class:'+setup.room.ids.classId, 'class'], ['unit:'+setup.room.ids.unitId, 'unit']]) {
      const toggle = page.locator('[data-class-focus-key="' + key + '"]');
      await toggle.waitFor();
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    }
    const show = async text => {
      await page.locator('.classes-edit-in-studio:visible').click();
      await page.locator('[data-authoring] .unit-video-tile').click();
      await seek(page, '[data-authoring-player]', 30);
      step(text, true);
      await page.locator('[data-authoring-player]').evaluate(el => el.play());
      await hold(2500);
      await page.locator('[data-authoring-back]').click();
    };
    await show('Review Standard A at 30 seconds');
    await replaceInstruction(setup.room, false);
    await show('Cancelled replacement retains Standard A');
    await replaceInstruction(setup.room, true);
    await show('Confirmed replacement shows Alternate B at the same time');
  },
  async correction(page, step) {
    await page.locator(tile).waitFor();
    if (!await page.locator(player).getAttribute('src')) await page.locator(tile).click();
    await page.locator('[data-evaluation-markers] button').click();
    await seek(page, correction, 5);
    step('Review reopened Library correction in student view', true);
    await page.locator(correction).evaluate(el => el.play());
    await hold(4000);
  }
};
