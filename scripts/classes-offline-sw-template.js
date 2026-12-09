// Generated release-specific worker. Keep API calls and writes network-only.
const CACHE=__CLASSES_CACHE__;
const ASSETS=__CLASSES_ASSETS__;
// Retain the existing cache family so activation removes obsolete releases.
const PREFIX='clipresponse-classes2-shell-';
const PAGES=new Set(['/classes','/classes/','/classes.html']);
const assets=new Set(ASSETS);
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  try{
    await cache.addAll(['/classes',...ASSETS].map(path=>new Request(path,{cache:'reload',credentials:'same-origin'})));
  }catch(error){await caches.delete(CACHE);throw error;}
})()));
// Do not skipWaiting: keep the old release intact while its pages are open.
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('message',event=>{
  if(event.data==='SKIP_WAITING'){
    event.waitUntil(self.skipWaiting());
    return;
  }
  const port=event.ports[0];
  if(event.data!=='CHECK_CLASSES_OFFLINE'||!port)return;
  event.waitUntil((async()=>{
    let ready=false;
    try{
      if(await caches.has(CACHE)){
        const cache=await caches.open(CACHE);
        const entries=await Promise.all(['/classes',...ASSETS].map(path=>cache.match(path)));
        ready=entries.every(response=>response?.ok);
      }
    }catch{}
    port.postMessage({ready});
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(request.mode==='navigate'&&PAGES.has(url.pathname)){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      return (await cache.match('/classes'))||fetch(request);
    })());
    return;
  }
  if(!assets.has(url.pathname+url.search)||!event.clientId)return;
  event.respondWith((async()=>{
    const client=await self.clients.get(event.clientId);
    const clientUrl=client?new URL(client.url):null;
    const allowed=clientUrl&&(PAGES.has(clientUrl.pathname)||(client.type==='worker'&&assets.has(clientUrl.pathname+clientUrl.search)));
    if(!allowed)return fetch(request);
    const cache=await caches.open(CACHE);
    return (await cache.match(request))||fetch(request);
  })());
});
