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

test('shared fingerprint helper consolidates downloaded bytes and completed upload manifest',async()=>{
  const {hashChunk,computeContentFingerprint,DIGEST_ALG}=await import('../shared/media-fingerprint.js');
  const db=new FakeIndexedDB(),store=make(db);
  const partHashes=[await hashChunk(await bytes().arrayBuffer())];
  const digest=await computeContentFingerprint({totalBytes:4,partHashes});
  await store.saveLocal({id:'upload',blob:bytes(),job:{id:'upload-job',status:'queued',manifest:{version:1,part_size:10485760,total_size:4,sha256_parts:partHashes}}});
  await store.saveLocal({id:'download',blob:bytes(),kind:'download',disposable:true});
  await store.fingerprintMedia('upload',undefined,{partHashes});
  await make(db).fingerprintMedia('download');
  assert.equal((await store.getMedia('upload')).digest,digest);
  assert.equal((await physical(store)).length,1);
  const done=await store.completeJob('upload-job',{status:'committed'});
  assert.equal(done.digest,digest);
  assert.equal(done.digestAlg,DIGEST_ALG);
  assert.equal(done.manifest,null);
  assert.deepEqual(done.acknowledgedParts,[]);
});

test('authorized caller can attach a second logical ID without writing bytes; cross-account and size misses do not attach',async()=>{
  const db=new FakeIndexedDB(),a=make(db),b=make(db,'b');
  await a.saveLocal({id:'original',blob:bytes(),kind:'download',disposable:true});
  const {digest,digestAlg,size}=await a.fingerprintMedia('original');
  const request={id:'copy',digest,digestAlg,size,mime:'video/mp4'};
  assert.equal(await b.attachCachedFingerprint(request),null);
  assert.equal(await a.attachCachedFingerprint({...request,size:size+1}),null);
  assert.ok(await a.attachCachedFingerprint(request));
  assert.ok(await a.attachCachedFingerprint(request));
  assert.equal((await physical(a)).length,1);
  assert.equal(await (await a.readBlob('copy')).text(),'same');
  assert.equal(await a.evictDisposableMedia({ids:['original']}),0);
  assert.equal(await a.evictDisposableMedia({ids:['copy']}),size);
});

test('locked recovery takes use the same physical store, survive reload and replace atomically',async()=>{
  const db=new FakeIndexedDB(),a=make(db),b=make(db,'b');
  const first=await a.replaceRecoveryRecording('assignment',bytes(),{filename:'first.mp4'});
  await a.fingerprintMedia(first.id);
  assert.equal(await (await make(db).readRecoveryRecording('assignment')).blob.text(),'same');
  assert.equal(await b.readRecoveryRecording('assignment'),null);
  db.failNextWrite=true;
  await assert.rejects(a.replaceRecoveryRecording('assignment',new Blob(['second'])));
  assert.equal(await (await a.readRecoveryRecording('assignment')).blob.text(),'same');
  await a.replaceRecoveryRecording('assignment',new Blob(['second']),{filename:'second.mp4'});
  assert.equal((await physical(a)).length,1);
  assert.equal((await a.readRecoveryRecording('assignment')).metadata.filename,'second.mp4');
  assert.equal(await a.clearRecoveryRecording('assignment'),true);
  assert.equal(await a.readRecoveryRecording('assignment'),null);
  assert.equal((await physical(a)).length,0);
});
