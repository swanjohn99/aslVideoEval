import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {chromium} from 'playwright';
import {hashChunk,computeContentFingerprint,CHUNK_BYTES} from '../shared/media-fingerprint.js';

const source=await readFile(new URL('../shared/media-fingerprint.js',import.meta.url),'utf8');
const run=`async function fingerprints() {
  const results=[];
  for(const totalBytes of [1,10485760,10485761,41943040]){
    const partHashes=[];
    for(let offset=0;offset<totalBytes;offset+=10485760)
      partHashes.push(await hashChunk(new Uint8Array(Math.min(10485760,totalBytes-offset)).fill(offset/10485760+1)));
    results.push({partHashes,digest:await computeContentFingerprint({totalBytes,partHashes})});
  }
  return results;
}`;
const expected=[];
for(const totalBytes of [1,CHUNK_BYTES,CHUNK_BYTES+1,4*CHUNK_BYTES]){
  const partHashes=[];
  for(let offset=0;offset<totalBytes;offset+=CHUNK_BYTES)
    partHashes.push(await hashChunk(new Uint8Array(Math.min(CHUNK_BYTES,totalBytes-offset)).fill(offset/CHUNK_BYTES+1)));
  expected.push({partHashes,digest:await computeContentFingerprint({totalBytes,partHashes})});
}
test('same bytes hash identically in Cloudflare workerd and Node',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:source.replace(/^export\s+/gm,'')+'\n'+run+'\nexport default {async fetch(){return Response.json(await fingerprints());}}',compatibilityDate:'2026-11-05',cf:false}));
  t.after(()=>mf.dispose());
  const response=await mf.dispatchFetch('https://fingerprint.test');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),expected);
});
test('same bytes hash identically in Chromium Web Worker and Node',async t=>{
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Fingerprint parity</title>'}));
  await page.goto('http://localhost/');
  const results=await page.evaluate(async script=>{
    const url=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));
    const worker=new Worker(url,{type:'module'});
    try{return await new Promise((resolve,reject)=>{worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(new Error(e.message));});}
    finally{worker.terminate();URL.revokeObjectURL(url);}
  },source+'\n'+run+'\npostMessage(await fingerprints());');
  assert.deepEqual(results,expected);
});

test('real Chromium tabs consolidate concurrent physical Blobs and preserve pinned references',async t=>{
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const context=await browser.newContext();
  const storeSource=await readFile(new URL('../web/browser-media-store.js',import.meta.url),'utf8');
  await context.route('http://localhost/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/web/browser-media-store.js')return route.fulfill({contentType:'text/javascript',body:storeSource});
    if(path==='/shared/media-fingerprint.js')return route.fulfill({contentType:'text/javascript',body:source});
    return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local deduplication</title>'});
  });
  const a=await context.newPage(),b=await context.newPage();
  await Promise.all([a.goto('http://localhost/'),b.goto('http://localhost/')]);
  await Promise.all([a,b].map(page=>page.evaluate(async()=>{
    const {createBrowserMediaStore}=await import('/web/browser-media-store.js');
    globalThis.mediaStore=createBrowserMediaStore({accountId:'same-account',dbName:'two-tab-test'});
    await mediaStore.open();
  })));
  await Promise.all([a.evaluate(()=>mediaStore.saveLocal({id:'one',blob:new Blob(['same']),kind:'download',disposable:true})),
    b.evaluate(()=>mediaStore.saveLocal({id:'two',blob:new Blob(['same']),kind:'download',disposable:true,pins:['playback']}))]);
  const [first,second]=await Promise.all([a.evaluate(()=>mediaStore.fingerprintMedia('one')),
    b.evaluate(()=>mediaStore.fingerprintMedia('two'))]);
  assert.equal(first.digest,second.digest);
  const physicalCount=page=>page.evaluate(async()=>{
    const db=await mediaStore.open();
    return new Promise((resolve,reject)=>{
      const req=db.transaction('local_blobs','readonly').objectStore('local_blobs').count();
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
  });
  assert.equal(await physicalCount(a),1);
  assert.equal(await a.evaluate(()=>mediaStore.evictDisposableMedia()),0);
  assert.equal(await b.evaluate(async()=> (await mediaStore.readBlob('two')).text()),'same');
  await b.evaluate(()=>mediaStore.removePin('two','playback'));
  assert.equal(await a.evaluate(()=>mediaStore.evictDisposableMedia()),4);
  assert.equal(await physicalCount(b),0);
});
