import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {buildClassesOffline} from '../../../scripts/classes-offline-build.mjs';

test('built Classes release caches its shell, Web Worker closure, and serves page+worker offline without caching API calls',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'classes-offline-'));
  try{
    await cp('web',dir,{recursive:true});
    await mkdir(join(dir,'shared'),{recursive:true});
    await cp('shared/classes-data',join(dir,'shared/classes-data'),{recursive:true});
    await cp('shared/media-fingerprint.js',join(dir,'shared/media-fingerprint.js'));
    const assets=await buildClassesOffline(dir);
    for(const path of ['/favicon.svg','/cloud-portal.css?v=20261127-visible-select','/classes.css','/account-menu.css','/schedule-slider.css','/ui-palette.css',
      '/classes-data/preview.js','/classes-data/offline-shell.js','/classes-data/workspace-store.js','/classes-data/classes-adapter.js',
      '/classes-data/workspace-compression-worker.js','/shared/classes-data/workspace-binary-limits.js',
      '/classes-data/views/node-editor.js','/shared/classes-data/model.js','/shared/media-fingerprint.js','/class-archive-format.js'])assert.ok(assets.includes(path),path);
    assert.ok(assets.every(path=>!path.startsWith('/api/')));
    // Exercise the generated worker's install, navigation, static asset,
    // dedicated Web Worker module import, API bypass, and readiness behavior.
    const source=await readFile(join(dir,'classes-offline-sw.js'),'utf8');
    const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
    const callbacks=new Map(),entries=new Map(),cacheNames=new Set();
    const key=request=>new URL(typeof request==='string'?request:request.url,origin).href;
    const cache={
      async addAll(requests){for(const request of requests)entries.set(key(request),{ok:true,url:key(request)});},
      async match(request){return entries.get(key(request));}
    };
    const caches={async open(name){cacheNames.add(name);return cache;},async has(name){return cacheNames.has(name);},
      async delete(name){cacheNames.delete(name);entries.clear();},async keys(){return [...cacheNames];}};
    const clientsMap=new Map([
      ['classes',{url:origin+'/classes',type:'window'}],
      ['worker',{url:origin+'/classes-data/workspace-compression-worker.js',type:'worker'}],
      ['original',{url:origin+'/studio',type:'window'}]
    ]);
    const self={location:{origin},addEventListener:(name,handler)=>callbacks.set(name,handler),
      clients:{async claim(){},async get(id){return clientsMap.get(id);}}};
    const Request=class {constructor(path,options={}){this.url=key(path);this.method=options.method||'GET';this.mode=options.mode;}};
    const networkHits=[];
    vm.runInNewContext(source,{self,caches,Request,URL,fetch:async req=>{networkHits.push(req.url);return {ok:true,network:true,url:req.url};}});
    let pending;
    callbacks.get('install')({waitUntil(promise){pending=promise;}});await pending;
    assert.equal(entries.size,assets.length+1);
    const dispatchFetch=(path,mode='cors',method='GET',clientId='classes')=>{
      let response;callbacks.get('fetch')({request:new Request(path,{mode,method}),clientId,respondWith(value){response=value;}});return response;
    };
    assert.equal((await dispatchFetch('/classes','navigate')).url,origin+'/classes');
    for(const path of assets)assert.equal((await dispatchFetch(path)).url,origin+path);
    // Dedicated compression worker module imports must also resolve from cache offline.
    const workerImport=await dispatchFetch('/shared/classes-data/model.js','cors','GET','worker');
    assert.equal(workerImport.url,origin+'/shared/classes-data/model.js');
    assert.equal(workerImport.network,undefined);
    assert.equal(networkHits.length,0);
    // Studio must bypass Classes cache.
    const originalAsset=await dispatchFetch('/lms.css','cors','GET','original');
    assert.equal(originalAsset.network,true);
    // API endpoints and unrelated navigation must stay network-only.
    assert.equal(dispatchFetch('/api/classes-data/status'),undefined);
    assert.equal(dispatchFetch('/api/classes-data/teacher/classes/revisions'),undefined);
    assert.equal(dispatchFetch('/api/classes-data/teacher/classes/c1','cors','POST'),undefined);
    assert.equal(dispatchFetch('/api/classes-data/student/classes/c1'),undefined);
    assert.equal(dispatchFetch('/studio','navigate'),undefined);
    assert.equal(dispatchFetch('/classes2','navigate'),undefined);
    async function readiness(){
      let result;
      callbacks.get('message')({data:'CHECK_CLASSES_OFFLINE',ports:[{postMessage(value){result=value;}}],waitUntil(promise){pending=promise;}});await pending;return result.ready;
    }
    assert.equal(await readiness(),true);
    entries.delete(origin+'/classes-data/preview.js');
    assert.equal(await readiness(),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});
