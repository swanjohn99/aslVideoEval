import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as poll} from 'node:timers/promises';
import {classroom,uploadInstruction,replaceInstruction,items,player,tile,seek} from '../helpers/studio-video.mjs';
import {videoPayload} from '../media-functional/mp4-helper.mjs';

test('student reopening a replaced instruction refreshes and plays the accepted video', {timeout:90000}, async t=>{
  const room=await classroom(t);
  await uploadInstruction(room);
  const page=room.student.page;
  const context=room.student.context;
  await page.goto(room.url);
  await page.locator(tile).click();
  assert.deepEqual(await seek(page,player,30),[120,30]);
  const [original]=(await items(room))[0].comments;
  await replaceInstruction(room,false);
  assert.deepEqual((await items(room))[0].comments,[original]);
  await page.goto(room.url);
  await page.locator(tile).click();
  assert.deepEqual(await seek(page,player,30),[120,30]);
  await replaceInstruction(room,true);
  const [replacement]=(await items(room))[0].comments;
  const [originalVideo]=original.content.videos;
  const [replacementVideo]=replacement.content.videos;
  assert.notEqual(replacementVideo.assetId,originalVideo.assetId);

  // Keep the real updated class response behind the student's selection of
  // cached A. No response bytes or browser media behavior are substituted.
  let release;
  const selected=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/classes-data/student/classes/'+room.ids.classId,async route=>{
    await selected;
    await route.continue();
  });
  try {
    await page.goto(room.url);
    await page.locator(tile).click();
  } finally {release();}
  const deadline=Date.now()+6000;
  let playable=false;
  while(Date.now()<deadline){
    playable=await page.locator(player).evaluate((el,id)=>
      el.dataset.mediaAssetId===id&&el.readyState>=2&&!!el.currentSrc,replacementVideo.assetId);
    if(playable)break;
    await poll(50);
  }
  assert.equal(playable,true,'RED-GREEN: student reopening plays replacement B');
  assert.deepEqual(await seek(page,player,30),[120,30]);
  await page.locator(player).evaluate(el=>el.play());
  await page.waitForFunction(s=>document.querySelector(s).currentTime>30.25,player);
  const bytes=await context.request.get('/media/'+replacementVideo.assetId);
  assert.equal(bytes.status(),200);
  assert.ok((await bytes.body()).equals((await videoPayload('alternate')).buffer));
});
