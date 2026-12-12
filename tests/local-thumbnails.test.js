import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudCacheStorage} from '../web/cloud-cache-storage.js';
import {localThumbnailUrl,releaseLocalThumbnailUrls,forgetLocalThumbnail} from '../web/local-thumbnails.js';

test('thumbnails persist, restore cache-only, isolate accounts and revoke active URLs',async t=>{
 const saved=new Map();let renders=0;
 const prior={caches:globalThis.caches,location:globalThis.location,document:globalThis.document,fetch:globalThis.fetch};
 t.after(()=>{releaseLocalThumbnailUrls();Object.assign(globalThis,prior);});
 globalThis.location={origin:'https://local.test'};
 globalThis.fetch=()=>{throw Error('Thumbnail lookup must not fetch video');};
 globalThis.caches={open:async()=>({match:async r=>saved.get(r.url)?.clone(),put:async(r,v)=>saved.set(r.url,v.clone()),delete:async r=>saved.delete(r.url)})};
 class Video extends EventTarget{
  duration=10;videoWidth=320;videoHeight=180;
  set src(v){queueMicrotask(()=>this.dispatchEvent(new Event('loadedmetadata')));}
  set currentTime(v){queueMicrotask(()=>this.dispatchEvent(new Event('seeked')));}
  removeAttribute(){} load(){}
 }
 globalThis.document={createElement(kind){if(kind==='video')return new Video();return {getContext:()=>({fillRect(){},drawImage(){renders++;}}),toBlob:fn=>fn(new Blob(['jpeg'],{type:'image/jpeg'}))};}};
 const storage=new CloudCacheStorage();storage.user={id:'one'};
 storage.cacheTeacherMedia=()=>{throw Error('Lookup must not download video');};
 assert.equal(await storage.ensureThumbnail('asset'),'');
 const first=await localThumbnailUrl(storage.thumbnailKey('asset'),new Blob(['video']));
 assert.match(first,/^blob:/);assert.equal(renders,1);
 storage.dispose();assert.equal(storage.thumbnailUrl('asset'),'');
 const restored=await storage.ensureThumbnail('asset');assert.match(restored,/^blob:/);assert.notEqual(restored,first);assert.equal(renders,1);
 storage.dispose();storage.user={id:'two'};assert.equal(await storage.ensureThumbnail('asset'),'');
 storage.user={id:'one'};await forgetLocalThumbnail(storage.thumbnailKey('asset'));assert.equal(await storage.ensureThumbnail('asset'),'');
});
