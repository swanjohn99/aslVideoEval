import test from 'node:test';
import assert from 'node:assert/strict';
import {classroom,items,player,seek,tile,uploadInstruction} from '../../helpers/studio-video.mjs';
import {studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}

for(const reload of [false,true])test('Feedback closes during stalled sync and preserves the private draft '+(reload?'across reload':'during playback')+' (#548)',{timeout:120000},async t=>{
  phase('1. Submit a student video and open feedback at five seconds as the teacher.','A blank note beside the student clip.');
  const room=await classroom(t);
  const student=room.student.page;
  await student.goto(room.url);
  await student.locator('#unit-discussion [data-open-composer]').click();
  await student.locator('[data-comment-file]').setInputFiles(await videoPayload('standard'));
  await student.locator('dialog.student-record-dialog button.primary').click();
  await student.locator(tile).waitFor({timeout:60000});
  const {page,context}=room.teacher;
  await page.goto(studioPath(room.ids,'teaching'));
  await page.locator(tile).click();
  await seek(page,player,5);
  await page.locator('#unit-discussion [data-feedback]').click();
  const field=id=>page.locator('#studio-evaluation-'+id);
  const note='Check handshape at five seconds';
  await field('feedback-note').fill(note);
  const release=Promise.withResolvers();
  await context.route('**/api/media/preflight',async route=>{
    await release.promise;
    await route.continue();
  });
  phase('2. Attach the alternate clip and play during the upload delay. Choose Close.','The note locks, the player advances and the panel disappears immediately.');
  try{
    const chooser=page.waitForEvent('filechooser');
    await field('editor-upload').click();
    await (await chooser).setFiles(await videoPayload('alternate'));
    await field('panel').getByText(/Synchronizing/).waitFor();
    assert.equal(await field('feedback-note').isEditable(),false);
    assert.ok(await field('done-feedback').isDisabled());
    assert.equal(await field('panel').evaluate(el=>el.inert),false);
    await page.locator(player).evaluate(el=>el.play());
    await page.waitForFunction(s=>document.querySelector(s).currentTime>5.25,player);
    await field('close-feedback').click();
    await field('panel').waitFor({state:'hidden'});
    await page.waitForFunction(s=>document.querySelector(s).currentTime>6,player);
    if(reload){
      phase('3. Reload Studio while the upload is still pending.','Select the original submission again. The panel should stay closed.');
      await page.reload();
      await page.locator(tile).click();
      await field('panel').getByText(/Synchronizing/).waitFor({state:'attached'});
    }
  }finally{release.resolve();}
  phase((reload?'4':'3')+'. Let the upload finish, reopen the marker and choose Done.','The panel stays closed until selected. The original note has one private attachment.');
  await field('panel').getByText('Feedback video attached.',{exact:true}).waitFor({state:'attached',timeout:60000});
  assert.ok(await field('panel').isHidden());
  await page.locator('[data-evaluation-markers] button').click();
  assert.equal(await field('feedback-note').inputValue(),note);
  await field('done-feedback').click();
  await field('panel').waitFor({state:'hidden'});
  const [draft]=await room.feedback(room.teacher);
  assert.deepEqual(draft.feedback.map(f=>[f.start,f.note,f.clips.length]),[[5,note,1]]);
  assert.deepEqual(await room.feedback(room.student),[]);
});

for(const exit of ['Studio Back','browser Back']){
  test('Offline replacement survives '+exit+' and reload without duplicating the instruction (#549)',{timeout:120000},async t=>{
    phase('1. Save an instruction and replace its video offline.','A local save message before leaving Studio.');
    const room=await classroom(t);
    await uploadInstruction(room);
    const {page,context}=room.teacher;
    const [original]=(await items(room))[0].comments;
    const launch=page.locator('.classes-edit-in-studio:visible');
    await launch.click();
    const chooser=page.waitForEvent('filechooser');
    await page.locator('[data-instruction-action="replace-video"]').click();
    const clip=await videoPayload('alternate');
    await context.setOffline(true);
    page.once('dialog',d=>d.accept());
    await (await chooser).setFiles(clip);
    const status=page.locator('[data-authoring-status]');
    await status.filter({hasText:'Video saved locally'}).waitFor();
    phase('2. Use '+exit+' while offline. Reconnect, reload Classes and reopen Studio.','The original assignment returns. The replacement finishes once.');
    if(exit==='Studio Back')await page.locator('[data-authoring-back]').click();
    else await page.goBack();
    await launch.waitFor();
    await context.setOffline(false);
    await page.reload();
    await page.locator('#class-search').fill('Signed introduction');
    const saved=page.waitForResponse(r=>r.url().endsWith('/teacher/classes/'+room.ids.classId)&&Boolean(r.request().headers()['x-save-id']),{timeout:60000});
    await launch.click();
    await status.filter({hasText:'Video saved.'}).waitFor({timeout:60000});
    assert.ok((await saved).ok());
    const comments=(await items(room))[0].comments;
    assert.deepEqual(comments.map(c=>c.id),[original.id]);
    assert.notEqual(comments[0].asset_id,original.asset_id);
    const media=await context.request.get('/media/'+comments[0].asset_id);
    assert.ok((await media.body()).equals(clip.buffer));
  });
}
