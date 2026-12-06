import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {buildClasses2Offline} from '../../../scripts/classes2-offline-build.mjs';

test('built Classes2 release caches its actual shell and dependency closure, without caching API calls',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'classes2-offline-'));
  try{
    await cp('web',dir,{recursive:true});
    await mkdir(join(dir,'shared'),{recursive:true});
    await cp('shared/classes-data',join(dir,'shared/classes-data'),{recursive:true});
    const assets=await buildClasses2Offline(dir);
    for(const path of ['/favicon.svg','/cloud-portal.css?v=20261127-visible-select','/classes2.css','/schedule-slider.css',
      '/classes-data/preview.js','/classes-data/offline-shell.js','/classes-data/workspace-store.js','/classes-data/classes-adapter.js',
      '/classes-data/views/node-editor.js','/shared/classes-data/model.js'])assert.ok(assets.includes(path),path);
    assert.ok(assets.every(path=>!path.startsWith('/api/')));
    // Exercise the generated worker's install, navigation, static asset,
    // API bypass and readiness behavior in an isolated CacheStorage mock.
    const source=await readFile(join(dir,'classes2-offline-sw.js'),'utf8');
    const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
    const callbacks=new Map(),entries=new Map(),cacheNames=new Set();
    const key=request=>new URL(typeof request==='string'?request:request.url,origin).href;
    const cache={
      async addAll(requests){for(const request of requests)entries.set(key(request),{ok:true,url:key(request)});},
      async match(request){return entries.get(key(request));}
    };
    const caches={async open(name){cacheNames.add(name);return cache;},async has(name){return cacheNames.has(name);},
      async delete(name){cacheNames.delete(name);entries.clear();},async keys(){return [...cacheNames];}};
    const self={location:{origin},addEventListener:(name,handler)=>callbacks.set(name,handler),
      clients:{async claim(){},async get(){return {url:origin+'/classes2'};}}};
    const Request=class {constructor(path,options={}){this.url=key(path);this.method=options.method||'GET';this.mode=options.mode;}};
    vm.runInNewContext(source,{self,caches,Request,URL,fetch:async()=>assert.fail('Unexpected network request')});
    let pending;
    callbacks.get('install')({waitUntil(promise){pending=promise;}});await pending;
    assert.equal(entries.size,assets.length+1);
    const dispatchFetch=(path,mode='cors',method='GET')=>{
      let response;callbacks.get('fetch')({request:new Request(path,{mode,method}),clientId:'classes2',respondWith(value){response=value;}});return response;
    };
    assert.equal((await dispatchFetch('/classes2','navigate')).url,origin+'/classes2');
    for(const path of assets)assert.equal((await dispatchFetch(path)).url,origin+path);
    assert.equal(dispatchFetch('/api/classes-data/status'),undefined);
    assert.equal(dispatchFetch('/api/classes-data/teacher/commit','cors','POST'),undefined);
    assert.equal(dispatchFetch('/classes','navigate'),undefined);
    async function readiness(){
      let result;
      callbacks.get('message')({data:'CHECK_CLASSES2_OFFLINE',ports:[{postMessage(value){result=value;}}],waitUntil(promise){pending=promise;}});await pending;return result.ready;
    }
    assert.equal(await readiness(),true);
    entries.delete(origin+'/classes-data/preview.js');
    assert.equal(await readiness(),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});
