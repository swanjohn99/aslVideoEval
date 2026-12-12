import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserMediaStore} from '../web/browser-media-store.js';
import {FakeIndexedDB} from './helpers/fake-indexeddb.js';

const make=(db,accountId='a')=>createBrowserMediaStore({indexedDB:db,accountId,dbName:'local-dedup-test'});
const fingerprint={digestAlg:'sha256-chunks-10m-v1',digest:'a'.repeat(64),size:4};
const bytes=(mime='video/mp4')=>new Blob(['same'],{type:mime});
async function physical(store) {
  const db=await store.open();
  return new Promise((resolve,reject)=>{
    const req=db.transaction('local_blobs','readonly').objectStore('local_blobs').getAll();
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}

test('pending bytes survive reload; promotion reuses physical storage and preserves logical MIME',async()=>{
  const db=new FakeIndexedDB(),store=make(db);
  await store.saveLocal({id:'one',blob:bytes(),kind:'download',disposable:true});
  await store.saveLocal({id:'two',blob:bytes('application/octet-stream'),kind:'download',disposable:true});
  assert.equal((await physical(store)).length,2);
  const reopened=make(db);
  assert.equal(await (await reopened.readBlob('one')).text(),'same');
  assert.equal((await reopened.getMedia('one')).blob,undefined);
  await reopened.promoteFingerprint('one',fingerprint);
  await reopened.promoteFingerprint('two',fingerprint);
  await reopened.promoteFingerprint('two',fingerprint);
  assert.equal((await physical(reopened)).length,1);
  assert.deepEqual((await reopened.getMedia('one')).blobKey,['a',fingerprint.digestAlg,fingerprint.digest]);
  assert.equal((await reopened.readBlob('two')).type,'application/octet-stream');
  assert.equal(await reopened.evictDisposableMedia({ids:['one']}),0);
  assert.equal(await reopened.readBlob('one'),null);
  assert.equal(await (await reopened.readBlob('two')).text(),'same');
  assert.equal(await reopened.evictDisposableMedia({ids:['two']}),4);
  assert.equal((await physical(reopened)).length,0);
});

test('identical fingerprints remain separate between accounts and failed promotion preserves staged bytes',async()=>{
  const db=new FakeIndexedDB(),a=make(db),b=make(db,'b');
  await a.saveLocal({id:'one',blob:bytes(),kind:'download',disposable:true});
  await b.saveLocal({id:'one',blob:bytes(),kind:'download',disposable:true});
  db.failNextWrite=true;
  await assert.rejects(a.promoteFingerprint('one',fingerprint));
  assert.equal(await (await a.readBlob('one')).text(),'same');
  assert.equal((await a.getMedia('one')).digest,undefined);
  await a.promoteFingerprint('one',fingerprint);
  await b.promoteFingerprint('one',fingerprint);
  assert.equal((await physical(a)).length,2);
  assert.equal(await a.evictDisposableMedia(),4);
  assert.equal(await (await b.readBlob('one')).text(),'same');
});

test('a pending or pinned logical record protects shared physical bytes',async()=>{
  const store=make(new FakeIndexedDB());
  await store.saveLocal({id:'pending',blob:bytes(),job:{id:'job',status:'queued'}});
  await store.saveLocal({id:'cached',blob:bytes(),kind:'download',disposable:true,pins:['playback']});
  await store.promoteFingerprint('pending',fingerprint);
  await store.promoteFingerprint('cached',fingerprint);
  assert.equal(await store.evictDisposableMedia(),0);
  await store.removePin('cached','playback');
  assert.equal(await store.evictDisposableMedia(),0);
  assert.equal((await physical(store)).length,1);
  assert.equal(await store.discardJob('job'),true);
  assert.equal((await physical(store)).length,0);
});
