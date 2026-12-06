// Only the staging Classes2 page registers this worker. No API/media caching.
export async function registerClasses2Offline(onReady=()=>{}){
  if(location.hostname!=='clipresponse-staging.michelle-boruah.workers.dev'||!navigator.serviceWorker){onReady(false);return;}
  const script=new URL('/classes2-offline-sw.js',location.origin).href;
  const report=()=>onReady(navigator.serviceWorker.controller?.scriptURL===script);
  navigator.serviceWorker.addEventListener('controllerchange',report);
  report();
  try{
    await navigator.serviceWorker.register(script,{scope:'/',updateViaCache:'none'});
    report();
  }catch{report();}
}
