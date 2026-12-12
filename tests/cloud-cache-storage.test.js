import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudCacheStorage} from '../web/cloud-cache-storage.js';
import {createBrowserMediaStore} from '../web/browser-media-store.js';
import {FakeIndexedDB} from './helpers/fake-indexeddb.js';

test('cloud video URLs are exposed only after IndexedDB persistence, without Cache Storage',async()=>{
  const storage=new CloudCacheStorage();
  const store=createBrowserMediaStore({indexedDB:new FakeIndexedDB(),accountId:'a'});
  storage.user={id:'a'};storage.mediaSession={store};
  try{
    assert.equal(storage.mediaUrl('asset-1'),'');
    const video=new Blob(['cached-video'],{type:'video/mp4'});
    const url=await storage.cacheUploadedMedia('asset-1',video);
    assert.match(url,/^blob:/);
    assert.equal(storage.mediaUrl('asset-1'),url);
    assert.equal(await (await store.readBlob('asset-1')).text(),'cached-video');
    assert.ok((await store.getMedia('asset-1')).digest);
  }finally{storage.dispose();}
});
