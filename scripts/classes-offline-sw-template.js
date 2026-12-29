// Generated release-specific worker. Keep API calls and writes network-only.
const CACHE=__CLASSES_CACHE__;
const ASSETS=__CLASSES_ASSETS__;
// Retain the existing cache family so activation removes obsolete releases.
const RELEASE=__SHELL_RELEASE__;
const PREFIX='clipresponse-classes2-shell-';
const PAGES=new Set(['/classes','/classes/','/classes.html']);
const assets=new Set(ASSETS);
const releaseHeader='X-ClipResponse-Release';
function usableShell(response){
  if(!response?.ok||response.redirected||!response.url)return false;
  const url=new URL(response.url);
  return url.origin===self.location.origin&&PAGES.has(url.pathname)&&
    /^text\/html(?:\s*;|$)/i.test(response.headers.get('Content-Type')||'');
}
async function cachedResponse(request){
  try{return await (await caches.open(CACHE)).match(request);}catch{return undefined;}
}
function unavailablePage(){
  return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Classes temporarily unavailable</title><h1>Classes temporarily unavailable</h1><p>Connect to the internet and try again. Your saved local work has not been deleted.</p><p><a href="/classes">Try again</a></p></html>',{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
}
async function navigateClasses(request){
  const cached=await cachedResponse('/classes');
  const shell=usableShell(cached)?cached:undefined;
  const reload=request.isReloadNavigation||request.cache==='reload'||request.cache==='no-cache';
  if(shell&&!reload)return shell;
  try{
    // Preserve navigation redirect semantics: never follow login redirects here.
    const online=await fetch(request);
    const cachedRelease=shell?.headers.get(releaseHeader),serverRelease=online.headers.get(releaseHeader);
    // Do not pair a new HTML shell with an older release's cached JS/CSS.
    // The cached release guard checks the server and activates the new worker.
    if(shell&&usableShell(online)&&cachedRelease&&serverRelease&&cachedRelease!==serverRelease)return shell;
    return online;
  }catch{return shell||unavailablePage();}
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  try{
    await cache.addAll(['/classes',...ASSETS].map(path=>new Request(path,{cache:'reload',credentials:'same-origin'})));
    const shell=await cache.match('/classes');
    if(!usableShell(shell))throw Error('Invalid Classes offline shell');
    const release=shell.headers.get(releaseHeader);
    if(RELEASE&&release!==RELEASE)throw Error('Shell changed during installation');
    for(const path of ASSETS){
      const asset=await cache.match(path);
      const version=asset?.headers.get(releaseHeader);
      if(!asset?.ok||asset.redirected||(RELEASE&&version!==RELEASE)||(release&&version&&version!==release))throw Error('Incomplete or mixed offline release');
    }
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
        ready=usableShell(entries[0])&&entries.slice(1).every(response=>response?.ok&&!response.redirected);
      }
    }catch{}
    port.postMessage({ready});
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(request.mode==='navigate'&&PAGES.has(url.pathname)){
    event.respondWith(navigateClasses(request));
    return;
  }
  if(!assets.has(url.pathname+url.search)||!event.clientId)return;
  event.respondWith((async()=>{
    const client=await self.clients.get(event.clientId);
    const clientUrl=client?new URL(client.url):null;
    const allowed=clientUrl&&(PAGES.has(clientUrl.pathname)||(client.type==='worker'&&assets.has(clientUrl.pathname+clientUrl.search)));
    if(!allowed)return fetch(request);
    // An invalid shell cannot certify that its cached dependencies are safe.
    if(!usableShell(await cachedResponse('/classes')))return fetch(request);
    const cached=await cachedResponse(request);
    if(cached?.ok&&!cached.redirected)return cached;
    const fresh=await fetch(request);
    if(RELEASE&&fresh.headers.get(releaseHeader)!==RELEASE)return Response.error();
    return fresh;
  })());
});
