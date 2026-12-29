const prefix='clipresponse-studio-shell-';
const page='/studio';
const header='X-ClipResponse-Release';
export function installStudioWorker(worker,release,paths){
  const key=prefix+release;
  const assets=new Set(paths);
  const sameRelease=response=>response?.ok&&!response.redirected&&release&&response.headers.get(header)===release;
  const validPage=response=>sameRelease(response)&&response.url===worker.location.origin+page&&
    response.headers.get('Content-Type')?.startsWith('text/html');
  worker.addEventListener('install',event=>event.waitUntil((async()=>{
    const cache=await worker.caches.open(key);
    try{
      await cache.addAll([page,...paths].map(path=>new Request(new URL(path,worker.location.origin),{cache:'reload',credentials:'same-origin'})));
      if(!validPage(await cache.match(page)))throw Error('Invalid Studio shell');
      for(const path of paths){
        if(!sameRelease(await cache.match(path)))throw Error('Incomplete Studio release');
      }
    }catch(error){await worker.caches.delete(key);throw error;}
  })()));
  worker.addEventListener('activate',event=>event.waitUntil((async()=>{
    for(const name of await worker.caches.keys()){
      if(name.startsWith(prefix)&&name!==key)await worker.caches.delete(name);
    }
    await worker.clients.claim();
  })()));
  worker.addEventListener('message',event=>{
    if(event.data==='SKIP_WAITING')event.waitUntil(worker.skipWaiting());
  });
  worker.addEventListener('fetch',event=>{
    const request=event.request,url=new URL(request.url);
    if(request.method!=='GET'||url.origin!==worker.location.origin)return;
    const navigation=request.mode==='navigate'&&url.pathname===page;
    if(!navigation&&!assets.has(url.pathname+url.search))return;
    event.respondWith((async()=>{
      const cache=await worker.caches.open(key);
      if(!validPage(await cache.match(page)))return worker.fetch(request);
      const cached=await cache.match(navigation?page:request);
      if(sameRelease(cached))return cached;
      const response=await worker.fetch(request);
      return sameRelease(response)?response:Response.error();
    })());
  });
}
