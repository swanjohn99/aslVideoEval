import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

test('standalone OPFS recordings survive interruption and reload until individually removed', {timeout:60000},async t=>{
  const {session}=await classroomBrowser(t);
  const {page}=await session('student');
  const source=await readFile(new URL('../../../slide-recorder/src/recording-catalog.ts',import.meta.url),'utf8');
  const {code}=await transform(source,{loader:'ts',format:'esm',target:'es2022'});
  await page.route('**/__catalog.js',route=>route.fulfill({contentType:'text/javascript',body:code}));
  await page.goto('/runtime-config.js');
  await page.setContent('<input type="file" multiple>');
  const ready=await videoPayload('standard');
  const unfinished=await videoPayload('alternate');
  await page.locator('input').setInputFiles([ready,unfinished]);
  const names=['slide-camera-ready.mp4','slide-camera-interrupted.mp4'];
  const statuses=await page.evaluate(async names=>{
    const catalog=await import('/__catalog.js');
    const root=await navigator.storage.getDirectory();
    const files=document.querySelector('input').files;
    for(const [index,name] of names.entries()){
      const entry=await catalog.createRecordingEntry(name);
      const handle=await root.getFileHandle(name,{create:true});
      const writer=await handle.createWritable();
      await writer.write(files[index]);
      await writer.close();
      // Reload before the second catalog entry can be marked ready.
      if(index===0) await catalog.markRecordingReady(entry.id);
    }
    return Object.fromEntries((await catalog.listSavedRecordings()).map(item=>[item.filename,item.status]));
  },names);
  assert.deepEqual(statuses,{[names[0]]:'ready',[names[1]]:'recording'});
  await page.reload();
  const recovered=await page.evaluate(async()=>{
    const catalog=await import('/__catalog.js');
    return Object.fromEntries((await catalog.reconcileInterruptedRecordings()).map(item=>[item.filename,item.status]));
  });
  assert.deepEqual(recovered,{[names[0]]:'ready',[names[1]]:'interrupted'});
  async function verifyDownload(name,expected){
    const [download]=await Promise.all([
      page.waitForEvent('download',{timeout:10000}),
      page.evaluate(async id=>{await (await import('/__catalog.js')).downloadSavedRecording(id);},name)
    ]);
    assert.equal(download.suggestedFilename(),name);
    assert.ok((await readFile(await download.path())).equals(expected.buffer));
  }
  await verifyDownload(names[1],unfinished);
  assert.equal(await page.evaluate(async id=>(await import('/__catalog.js')).removeSavedRecording(id),names[1]),true);
  await page.reload();
  const remaining=await page.evaluate(async()=>{
    const catalog=await import('/__catalog.js');
    return (await catalog.listSavedRecordings()).map(item=>item.filename);
  });
  assert.deepEqual(remaining,[names[0]]);
  await verifyDownload(names[0],ready);
});
