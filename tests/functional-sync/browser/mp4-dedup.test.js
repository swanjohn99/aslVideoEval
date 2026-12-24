import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

test('native IndexedDB shares identical MP4 bytes and keeps alternate media and accounts distinct',async t=>{
  const {session}=await classroomBrowser(t);
  const {page}=await session('student');
  await page.goto('/runtime-config.js');
  await page.setContent('<input id="clips" type="file" multiple>');
  const a=await videoPayload('standard'),b=await videoPayload('alternate');
  await page.locator('#clips').setInputFiles([a,{...a,name:'copy.mp4'},b]);
  const result=await page.evaluate(async()=>{
    const {createBrowserMediaStore}=await import('/browser-media-store.js');
    const files=[...document.querySelector('#clips').files];
    const dbName='p2-dedup-'+crypto.randomUUID();
    const store=createBrowserMediaStore({dbName,accountId:'synthetic-a'});
    const ids=['a','copy','b'];
    for(let i=0;i<files.length;i++){
      await store.saveLocal({id:ids[i],blob:files[i],kind:'download',disposable:true});
      await store.fingerprintMedia(ids[i]);
    }
    const records=await Promise.all(ids.map(id=>store.getMedia(id)));
    const reopened=createBrowserMediaStore({dbName,accountId:'synthetic-a'});
    const matches=await Promise.all(ids.map(async(id,i)=>{
      const blob=await reopened.readBlob(id);
      const original=new Uint8Array(await files[i].arrayBuffer());
      const restored=new Uint8Array(await blob.arrayBuffer());
      return restored.length===original.length&&restored.every((b,n)=>b===original[n]);
    }));
    const other=createBrowserMediaStore({dbName,accountId:'synthetic-b'});
    await other.saveLocal({id:'a',blob:files[0],kind:'download',disposable:true});
    await other.fingerprintMedia('a');
    const foreign=await other.getMedia('a');
    const db=await store.open();
    const count=await new Promise((resolve,reject)=>{
      const req=db.transaction('local_blobs','readonly').objectStore('local_blobs').count();
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    return {keys:records.map(r=>r.blobKey),foreign:foreign.blobKey,matches,count};
  });
  assert.deepEqual(result.matches,[true,true,true]);
  assert.deepEqual(result.keys[0],result.keys[1]);
  assert.notDeepEqual(result.keys[0],result.keys[2]);
  assert.notDeepEqual(result.keys[0],result.foreign);
  assert.equal(result.count,3);
});
