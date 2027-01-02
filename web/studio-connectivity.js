export const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
export const STARTUP_AUTH_TIMEOUT_MS = 5000;

export function isConnectivityError(error, nav = globalThis.navigator) {
  if (Number.isInteger(error?.status)) return false;
  if (nav?.onLine === false) return true;
  return Boolean(error && error.name !== 'AbortError' &&
    (error.name === 'TimeoutError' || error.name === 'TypeError' || error.code === 'NETWORK_ERROR'));
}

// Bound control-plane reads and writes, never media transfers. Abort the
// underlying request as well as releasing callers of non-cooperative transports.
export async function boundedFetch(fetcher,path,options={},timeout=DEFAULT_REQUEST_TIMEOUT_MS){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new DOMException('The operation was aborted due to timeout','TimeoutError')),timeout);
  const signal=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal;
  signal.throwIfAborted();
  let abort;
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
  });
  try{return await Promise.race([fetcher(path,{...options,signal}),cancelled]);}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
}

export async function workspaceFetch(path,options={}){
  const {timeout=DEFAULT_REQUEST_TIMEOUT_MS,...fetchOptions}=options;
  try{
    const response=await boundedFetch(globalThis.fetch,path,fetchOptions,timeout);
    if(response.status===401)globalThis.window?.dispatchEvent?.(new Event('still-sign-in-required'));
    else if(studioConnectivity.isOffline())void studioConnectivity.probe();
    else studioConnectivity.reportSuccess();
    return response;
  }catch(error){studioConnectivity.reportFailure(error);throw error;}
}
export function createStudioConnectivity({navigator: nav = globalThis.navigator,
  window: win = globalThis.window, fetcher = (...args)=>globalThis.fetch(...args), probeTimeout=8000} = {}) {
  let offline = nav?.onLine === false;
  const listeners = new Set();
  let expectedAccount=null;
  function watchAccount(id){
    expectedAccount=id;
    return ()=>{if(expectedAccount===id)expectedAccount=null;};
  }
  let probePromise = null, mounts=0, retry=null, delay=2000;
  const retryLater=()=>{
    if(!mounts||retry||!offline||nav?.onLine===false||win?.document?.hidden)return;
    retry=setTimeout(()=>{retry=null;void probe();},delay);
    retry?.unref?.();
    delay=Math.min(60000,delay*2);
  };
  function update(next) {
    if(!next){clearTimeout(retry);retry=null;delay=2000;}
    if (offline === next) {retryLater();return;}
    offline = next;retryLater();
    for (const listener of listeners) listener(offline);
    win?.dispatchEvent?.(new Event('still-studio-connectivity-change'));
    if (!offline) win?.dispatchEvent?.(new Event('still-studio-online'));
  }
  const isOffline = () => offline || nav?.onLine === false;
  const subscribe = listener => {
    listeners.add(listener);
    listener(isOffline());
    return () => listeners.delete(listener);
  };
  function reportFailure(error) {
    if (isConnectivityError(error, nav))
      update(true);
  }
  function reportSuccess() {
    if (nav?.onLine !== false) update(false);
  }
  async function probe() {
    if (nav?.onLine === false) {update(true); return false;}
    if (probePromise) return probePromise;
    probePromise = (async () => {
      try {
        // Even an HTTP error proves the network is reachable. Auth failures are
        // handled by the application, not mislabeled as offline.
        const response=await boundedFetch(fetcher,'/api/auth/status', {credentials:'same-origin', cache:'no-store'},probeTimeout);
        if(expectedAccount){
          if(response.status===401||(response.ok&&(await response.json()).user?.id!==expectedAccount)){
            win?.dispatchEvent?.(new Event('still-sign-in-required'));
            return false;
          }
          if(!response.ok){retryLater();return false;}
        }
        reportSuccess();
        return true;
      } catch (error) {
        reportFailure(error);
        return false;
      } finally {probePromise = null;}
    })();
    return probePromise;
  }
  const onOffline=()=>update(true);
  const onOnline=()=>{if(offline)void probe();};
  const onFocus=()=>{if(!win?.document?.hidden)onOnline();};
  function listen(method){
    win?.[method]?.('offline',onOffline);
    win?.[method]?.('online',onOnline);
    win?.[method]?.('focus',onFocus);
    win?.[method]?.('pageshow',onFocus);
    win?.document?.[method]?.('visibilitychange',onFocus);
  }
  function mount({header, label} = {}) {
    const render = value => {
      if (header) header.classList.toggle('studio-offline', value);
      if (label) {
        label.textContent = value ? 'Offline' : 'Online';
        label.dataset.connection = value ? 'offline' : 'online';
        label.title = value ? 'Working locally. Cloud changes are pending.' : 'Cloud connection available';
      }
    };
    const unsubscribe = subscribe(render);
    if(++mounts===1){listen('addEventListener');retryLater();}
    let disposed=false;
    return ()=>{
      if(disposed)return;
      disposed=true;
      unsubscribe();
      if(--mounts===0){listen('removeEventListener');clearTimeout(retry);retry=null;}
    };
  }
  return {watchAccount,isOffline, subscribe, reportFailure, reportSuccess, probe, mount};
}

export const studioConnectivity = createStudioConnectivity();

// The same upload scheduler runs in the student and recorder applications.
// Keep its shared connectivity state fresh even when the Studio header has
// not been mounted on the current page.
if (typeof window !== 'undefined') studioConnectivity.mount();
