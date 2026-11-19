import test from 'node:test';
import assert from 'node:assert/strict';
import {createR2ThumbnailManager, thumbnailEndpoint} from '../web/r2-thumbnails.js';
import {createLibraryPreviewPlayer} from '../web/library-preview.js';
import {readFileSync} from 'node:fs';

const photo = size => new Blob([size], {type:'image/jpeg'});
const flush = async () => {for(let i=0;i<15;i++) await Promise.resolve();};

test('the Library can render small thumbnails without downloading any video', async () => {
  assert.equal(thumbnailEndpoint('clip 1','small'), '/api/thumbnails/clip%201/small');
  assert.equal(thumbnailEndpoint('clip-1','large'), '/api/thumbnails/clip-1/large');
  const app = readFileSync(new URL('../web/app.js', import.meta.url),'utf8');
  const start = app.indexOf('function renderLibrary()');
  const end = app.indexOf('function previewLibrary(', start);
  const render = app.slice(start,end);
  assert.match(render,/thumbnailRemoteUrl\(entry\.asset_id, 'small'\)/);
  assert.doesNotMatch(render,/cacheTeacherMedia|videoBlob\(|bindPlayer\(|cacheMediaOnDemand/);
});

test('a normal new upload creates two thumbnail objects from one browser decode', async () => {
  const stored = new Map(), calls = [], updated = [];
  let generates = 0, owner = 'teacher-1';
  const fetcher = async (url, options) => {
    calls.push([url,options.method]);
    if (options.method === 'HEAD') return new Response(null,{status:stored.has(url)?200:404});
    if (options.method === 'PUT') {
      assert.equal(options.body.type,'image/jpeg');
      stored.set(url,options.body);
      return new Response(null,{status:201});
    }
    throw new Error('Unexpected request');
  };
  const manager = createR2ThumbnailManager({
    getAccountId:()=>owner, fetcher, generate: async input => {
      generates++; assert.ok(input instanceof Blob);
      return {small:photo('small'),large:photo('large')};
    }, onUpdated:(id,sizes)=>updated.push([id,sizes])
  });
  assert.equal(calls.length,0, 'no prefetch on construction');
  const a=manager.uploadFromBlob('a1',new Blob(['video']));
  const b=manager.backfillAfterPreview('a1',()=>{throw Error('Already in progress; do not read video twice');});
  await Promise.all([a,b]);
  assert.equal(generates,1);
  assert.deepEqual(updated,[['a1',['small','large']]]);
  assert.equal(calls.filter(x=>x[1]==='PUT').length,2);
  await manager.uploadFromBlob('a1',new Blob(['video']));
  assert.equal(generates,1,'existing R2 images are reused');
  assert.equal(calls.filter(x=>x[1]==='PUT').length,2);
});

test('existing Library Preview backfills only the missing resolution, once',async()=>{
  const stored=new Map([['/api/thumbnails/old/small',photo('cached small')]]);
  let reads=0, generations=0, owner='teacher-2';
  const manager=createR2ThumbnailManager({
    getAccountId:()=>owner,
    fetcher:async(url,{method,body})=>{
      if(method==='HEAD')return new Response(null,{status:stored.has(url)?200:404});
      if(method==='PUT'){stored.set(url,body);return new Response(null,{status:201});}
      throw Error('Unexpected request');
    },
    generate:async video=>{generations++;return {small:photo('small'),large:photo('large')};}
  });
  const local=()=>{reads++;return Promise.resolve(new Blob(['cached video']));};
  await manager.backfillAfterPreview('old',local);
  assert.equal(reads,1);assert.equal(generations,1);
  assert.ok(stored.has('/api/thumbnails/old/large'));
  await manager.backfillAfterPreview('old',local);
  assert.equal(reads,1,'HEAD existing images avoids reading even the cached video');
  assert.equal(generations,1);
});

test('Preview cancellation cannot trigger thumbnail backfill',async()=>{
  let ready=0, resolve;
  const bound=new Promise(r=>{resolve=r;});
  const video={dataset:{},attributes:new Map(),getAttribute(name){return this.attributes.get(name)||null;},
    removeAttribute(name){this.attributes.delete(name);},set src(value){this.attributes.set('src',value);},
    pause(){},load(){},play(){return Promise.resolve();}};
  const preview=createLibraryPreviewPlayer({video,storage:{mode:'cloudflare',mediaUrl:()=>'',thumbnailRemoteUrl:()=>'/api/thumbnails/a/large',
    bindPlayer:async()=>{await bound;}
  },onReady:()=>{ready++;}});
  preview.preview('old');await flush();preview.clear();resolve();await flush();
  assert.equal(ready,0);
  preview.preview('new');await flush();preview.clear();resolve();await flush();
  assert.equal(ready,0);
});

test('a thumbnail upload fails closed when the active account changes',async()=>{
  let owner='teacher-one', release;
  const gate=new Promise(r=>{release=r;});
  let puts=0;
  const manager=createR2ThumbnailManager({
    getAccountId:()=>owner,
    fetcher:async(url,{method})=>{if(method==='HEAD'){await gate;return new Response(null,{status:404});}puts++;return new Response(null,{status:201});},
    generate:async()=>({small:photo('small'),large:photo('large')})
  });
  const result=manager.uploadFromBlob('asset',new Blob(['bytes']));
  owner='teacher-two';release();
  await assert.rejects(result,/account changed/);
  assert.equal(puts,0);
});
