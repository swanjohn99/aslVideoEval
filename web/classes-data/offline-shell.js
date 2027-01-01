const enabled=()=>['clipresponse-staging.michelle-boruah.workers.dev',
  'clipresponse-prototype.michelle-boruah.workers.dev'].includes(location.hostname)&&navigator.serviceWorker;
export async function registerStudioOffline(){
  if(!enabled())return;
  try{await navigator.serviceWorker.register('/studio-offline-sw.js',{scope:'/studio',type:'module',updateViaCache:'none'});}catch{ /* Offline storage may be unavailable. */ }
}
export async function registerClassesOffline(onReady=()=>{}){
  if(!enabled()){onReady(false);return;}
  const script=new URL('/classes-offline-sw.js',location.origin).href;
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
    try{controller.postMessage('CHECK_CLASSES_OFFLINE',[channel.port2]);}catch{finish(false);}
  };
  navigator.serviceWorker.addEventListener('controllerchange',report);
  report();
  try{
    // Keep the offline worker scoped to Classes.
    await navigator.serviceWorker.register(script,{scope:'/classes',updateViaCache:'none'});
    // Retire the old, more-specific scope so cached legacy pages cannot intercept redirects.
    const legacyScope=new URL('/classes2',location.origin).href;
    for(const registration of await navigator.serviceWorker.getRegistrations()){
      if(registration.scope===legacyScope||registration.scope===legacyScope+'/')await registration.unregister();
    }
    report();
  }catch{report();}
}


// Separate registration keeps Classes/Library cache activation independent.
export async function registerLibraryOffline(){
  if(!enabled())return;
  try{await navigator.serviceWorker.register('/library-offline-sw.js',{scope:'/library',updateViaCache:'none'});}catch{ /* Offline storage may be unavailable. */ }
}
