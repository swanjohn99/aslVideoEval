import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaBrowser} from './browser-fixture.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}
async function take(page){
  const record=page.getByTestId('recorder-record');
  await record.click();
  await page.waitForFunction(()=>window.mediaProbe.recorders.at(-1)?.fixtureChunks>0);
  await record.click();
  await page.getByTestId('recorder-save').waitFor();
}
test('Recorder protects preview on Back and Escape and retains the retake through save failure (#549)',{timeout:90000},async t=>{
  const {page,pageErrors}=await mediaBrowser(t);
  page.removeAllListeners('dialog');
  phase('1. Record a clip and press Back. Decline discard.','The preview stays open in the same tab.');
  await page.evaluate(async()=>{
    const {recordCameraVideo}=await import('/unified-recorder.js');
    const probe=window.mediaProbe;
    await recordCameraVideo({countdownSeconds:0,defaultNoAudio:true,onClose:()=>probe.closed++,
      onSubmit:async file=>{
        probe.submitted.push(file);
        if(probe.submitted.length===1)await new Promise((_,reject)=>{probe.fail=()=>reject(Error('Local save interrupted'));});
      }});
  });
  await take(page);
  const save=page.getByTestId('recorder-save');
  for(const action of [()=>page.goBack(),()=>page.keyboard.press('Escape'),()=>page.getByTestId('close-recorder').click()]){
    const answer=page.waitForEvent('dialog').then(async d=>{const text=d.message();await d.dismiss();return text;});
    const [message]=await Promise.all([answer,action()]);
    assert.match(message,/Discard this recording/);
    assert.ok(await save.isEnabled());
  }
  phase('2. Retake, save, then press Back while saving.','The recorder explains the wait and stays open. The failed save leaves a playable preview.');
  await page.getByTestId('recorder-retake').click();
  await take(page);
  await save.click();
  await page.waitForFunction(()=>Boolean(window.mediaProbe.fail));
  await page.goBack();
  await page.getByRole('status').filter({hasText:'Please wait'}).waitFor();
  assert.ok(await save.isDisabled());
  await page.evaluate(()=>window.mediaProbe.fail());
  await page.getByRole('status').filter({hasText:'Local save interrupted'}).waitFor();
  const preview=page.locator('dialog video');
  await preview.evaluate(el=>el.play());
  await page.waitForFunction(()=>document.querySelector('dialog video').currentTime>0);
  phase('3. Retry Save.','The preview closes once and the camera turns off.');
  await save.click();
  await save.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>{
    const p=window.mediaProbe;
    return [p.closed,p.submitted.length,p.submitted[0]===p.submitted[1],p.urls.size,p.streams.every(s=>s.getTracks().every(track=>track.readyState==='ended'))];
  }),[1,2,true,0,true]);
  assert.deepEqual(pageErrors,[]);
});
