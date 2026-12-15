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
    await cp('shared/lifecycle-contracts.js',join(dir,'shared/lifecycle-contracts.js'));
    const assets=await buildClassesOffline(dir);
    for(const path of ['/favicon.svg','/cloud-portal.css?v=20261127-visible-select','/classes.css','/account-menu.css','/schedule-slider.css','/ui-palette.css',
      '/classes-data/preview.js','/classes-data/offline-shell.js','/classes-data/workspace-store.js','/classes-data/classes-adapter.js',
      '/classes-data/workspace-compression-worker.js','/shared/classes-data/workspace-binary-limits.js',
      '/classes-data/views/node-editor.js','/shared/classes-data/model.js','/shared/media-fingerprint.js','/class-archive-format.js'])assert.ok(assets.includes(path),path);
    assert.ok(assets.every(path=>!path.startsWith('/api/')));
    // Exercise the generated worker's install, navigation, static asset,
    // dedicated Web Worker module import, API bypass, and readiness behavior.
    const librarySource=await readFile(join(dir,'library-offline-sw.js'),'utf8');
    const libraryAssets=JSON.parse(librarySource.match(/const ASSETS=(\[[^\n]+\]);/)[1]);
    for(const path of ['/library-page.js','/shared/lifecycle-contracts.js','/classes-data/library-workspace.js','/classes-data/workspace-compression-worker.js','/teaching-library.js?v=20261127-extra-options','/release-guard.js'])assert.ok(libraryAssets.includes(path),path);
    assert.ok(libraryAssets.every(path=>!path.startsWith('/api/')));
    assert.match(librarySource,/clipresponse-library-shell-/);
    assert.match(librarySource,/new Set\(\['\/library','\/library\/','\/library\.html'\]\)/);
    const source=await readFile(join(dir,'classes-offline-sw.js'),'utf8');
    const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
    const callbacks=new Map(),entries=new Map(),cacheNames=new Set();
    const key=request=>new URL(typeof request==='string'?request:request.url,origin).href;
    const responseFor=(url,extra={})=>({ok:true,url,redirected:false,headers:new Headers({'Content-Type':'text/html','X-ClipResponse-Release':'release-a'}),...extra});
    let cacheBroken=false,networkBroken=false,networkRelease='release-a';
    const cache={
      async addAll(requests){for(const request of requests)entries.set(key(request),responseFor(key(request)));},
      async match(request){if(cacheBroken)throw Error('Cache lookup failed');return entries.get(key(request));}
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
    const Request=class {constructor(path,options={}){this.url=key(path);this.method=options.method||'GET';this.mode=options.mode;this.cache=options.cache;}};
    const networkHits=[];
    vm.runInNewContext(source,{self,caches,Request,Response,URL,fetch:async req=>{networkHits.push(req.url);if(networkBroken)throw Error('offline');return responseFor(req.url,{network:true,headers:new Headers({'Content-Type':'text/html','X-ClipResponse-Release':networkRelease})});}});
    let pending;
    callbacks.get('install')({waitUntil(promise){pending=promise;}});await pending;
    assert.equal(entries.size,assets.length+1);
    const dispatchFetch=(path,mode='cors',method='GET',clientId='classes',cacheMode='default')=>{
      let response;callbacks.get('fetch')({request:new Request(path,{mode,method,cache:cacheMode}),clientId,respondWith(value){response=value;}});return response;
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
    const reload=()=>dispatchFetch('/classes','navigate','GET','classes','no-cache');
    assert.equal((await reload()).network,true);
    networkRelease='release-b';
    assert.equal((await reload()).network,undefined,'Keep the old complete shell until the release guard upgrades');
    networkBroken=true;
    assert.equal((await reload()).network,undefined,'Offline reload uses valid cache');
    networkBroken=false;
    cacheBroken=true;
    assert.equal((await reload()).network,true,'Cache exceptions must not block the network');
    assert.equal((await dispatchFetch('/classes-data/preview.js')).network,true);
    cacheBroken=false;
    const shell=entries.get(origin+'/classes');
    entries.set(origin+'/classes',responseFor(origin+'/login',{redirected:true}));
    assert.equal(await readiness(),false);
    assert.equal((await dispatchFetch('/classes','navigate')).network,true,'Redirected shell must not be returned');
    networkBroken=true;
    const fallback=await reload();assert.equal(fallback.status,503);assert.match(await fallback.text(),/Try again/);
    networkBroken=false;
    entries.set(origin+'/classes',shell);
    entries.delete(origin+'/classes-data/preview.js');
    assert.equal(await readiness(),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});
