// Only the public staging Classes2 page registers this worker.
export async function registerClasses2Offline(onReady=()=>{}){
  if(location.hostname!=='clipresponse-staging.michelle-boruah.workers.dev'||!navigator.serviceWorker){onReady(false);return;}
  const script=new URL('/classes2-offline-sw.js',location.origin).href;
  let sequence=0;
  const report=()=>{
    const id=++sequence, controller=navigator.serviceWorker.controller;
    if(controller?.scriptURL!==script){onReady(false);return;}
    const channel=new MessageChannel();
    const finish=ready=>{
      clearTimeout(timeout);channel.port1.close();
      if(id===sequence)onReady(ready===true);
    };
    const timeout=setTimeout(()=>finish(false),5000);
    channel.port1.onmessage=event=>finish(event.data?.ready===true);
    try{controller.postMessage('CHECK_CLASSES2_OFFLINE',[channel.port2]);}catch{finish(false);}
  };
  navigator.serviceWorker.addEventListener('controllerchange',report);
  report();
  try{
    // A document under /classes2 can cache its dependencies anywhere on the
    // origin. There is no need to control the original Classes or Studio.
    await navigator.serviceWorker.register(script,{scope:'/classes2',updateViaCache:'none'});
    report();
  }catch{report();}
}
