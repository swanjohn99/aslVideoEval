import test from 'node:test';
import assert from 'node:assert/strict';
import {studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {classroom, uploadInstruction, replaceInstruction, items, libraryItems,
  draftCorrection, publishCorrection, player, tile, correction, seek} from '../../helpers/studio-video.mjs';

const timeout = 120000;
async function bytes(actor, asset, name) {
  const result = await actor.context.request.get('/media/' + asset);
  assert.equal(result.status(), 200);
  assert.ok((await result.body()).equals((await videoPayload(name)).buffer), 'Expected exact ' + name + ' MP4');
}

test('cancel retains A and confirmed replacement reopens B for teacher and student', {timeout}, async t => {
  const room = await classroom(t);
  await uploadInstruction(room);
  const [original] = (await items(room))[0].comments;
  const originalAsset = original.content.videos[0].assetId;
  await bytes(room.teacher, originalAsset, 'standard');
  await replaceInstruction(room, false);
  assert.deepEqual((await items(room))[0].comments, [original]);
  await bytes(room.student, originalAsset, 'standard');
  await replaceInstruction(room, true);
  const [updated] = (await items(room))[0].comments;
  const updatedAsset = updated.content.videos[0].assetId;
  assert.equal(updated.id, original.id);
  assert.notEqual(updatedAsset, originalAsset);
  for (const actor of [room.teacher, room.student]) {
    await bytes(actor, updatedAsset, 'alternate');
    if (actor === room.teacher) {
      await actor.page.locator('.classes-edit-in-studio:visible').click();
      assert.deepEqual(await seek(actor.page, '[data-authoring-player]', 30), [120, 30]);
      await actor.page.locator('[data-authoring-back]').click();
      continue;
    }
    await actor.page.goto(room.url);
    await actor.page.locator(tile).click();
    assert.deepEqual(await seek(actor.page, player, 30), [120, 30]);
  }
});

test('linked and copied assignments retain the uploaded instruction video', {timeout}, async t => {
  const room = await classroom(t);
  await uploadInstruction(room);
  const [original] = (await items(room))[0].comments;
  const originalAsset = original.content.videos[0].assetId;
  const added = await libraryItems(room);
  assert.equal(added[0].reuse_mode, 'link');
  assert.ok(added[0].library_id);
  assert.equal(added[1].library_id, undefined);
  assert.equal(added.length, 2);
  for (const item of added) {
    assert.equal(item.comments[0].content.videos[0].assetId, originalAsset);
    await bytes(room.teacher, item.comments[0].content.videos[0].assetId, 'standard');
    const page = room.teacher.page;
    await page.locator('[data-publication-state=draft]').first().click();
    await page.locator('.publication-status-menu[open] .row-menu-options button').first().click();
    await page.getByText('All changes saved', {exact:true}).waitFor({state:'attached'});
    await room.student.page.goto(studioPath({...room.ids, assignmentId:item.id}, 'participating'));
    await room.student.page.locator(tile).click();
    assert.deepEqual(await seek(room.student.page, player, 30), [120,30]);
    await bytes(room.student, item.comments[0].content.videos[0].assetId, 'standard');
  }
});

test('Teacher Response Library reuses a private correction and publishes just the selected marker', {timeout}, async t => {
  const room = await classroom(t);
  const id = await draftCorrection(room);
  const [entry] = await room.feedback(room.teacher);
  const [first, reused] = entry.feedback;
  assert.deepEqual(entry.feedback.map(f => [f.start, f.status]), [[5,'draft'], [30,'draft']]);
  const asset = first.clips[0].asset_id;
  assert.equal(reused.clips[0].asset_id, asset);
  assert.equal(reused.clips[0].library_id, id);
  await bytes(room.teacher, asset, 'alternate');
  assert.deepEqual(await room.feedback(room.student), []);
  assert.equal((await room.student.context.request.get('/media/' + asset)).status(), 403);
  await publishCorrection(room);
  const [visible] = await room.feedback(room.student);
  assert.deepEqual(visible.feedback.map(f => [f.start, f.clips[0].asset_id]), [[30, asset]]);
  await bytes(room.student, asset, 'alternate');
  const page = room.student.page;
  await page.reload();
  await page.locator(tile).click();
  await page.locator('[data-evaluation-markers] button').click();
  assert.deepEqual(await seek(page, correction, 5), [120, 5]);
});
