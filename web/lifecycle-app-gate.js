// Studio startup must acquire the account's origin-local Web Lock before
// its controllers or media recovery start. Other app routes still check server policy.
// The D1 capability endpoint, not a browser feature flag, decides activation.
import {createActiveAppSession,isClipResponseAppPath,isClipResponseStudioPath,mountActiveAppNotice} from './active-app-session.js';
import {assertContentLifecycleCapabilities} from './lifecycle-contracts.js';
import {boundedFetch,isConnectivityError,STARTUP_AUTH_TIMEOUT_MS,workspaceFetch,studioConnectivity} from './studio-connectivity.js';
import {releaseStudioWindowName} from './studio-tab.js';

function showBlockedNotice({session,accountId,onReady,document,window,surface}){
  if(!document?.body) throw new Error('A document is needed for the tab ownership notice.');
  const host=document.createElement('div');
  host.className='clipresponse-ownership-screen';
  host.style.cssText='position:fixed;inset:0;z-index:2147483600;background:Canvas;color:CanvasText;display:grid;place-items:center;padding:24px';
  document.body.append(host);
  const notice=mountActiveAppNotice({host,session,accountId,surface,onReady:async()=>{
    notice.dispose();host.remove();await onReady();
  }});
  void notice.start();
  return notice;
}
function maintenance({document,window}){
  const panel=document.createElement('div');
  panel.setAttribute('role','alert');
  panel.style.cssText='position:fixed;inset:0;z-index:2147483600;background:Canvas;color:CanvasText;display:grid;place-items:center;padding:24px';
  const content=document.createElement('p'),retry=document.createElement('button');
  content.textContent='ClipResponse is temporarily unavailable for new work during an update. Recordings and pending commands on this device are retained. Retry when the update is complete.';
  retry.textContent='Retry';retry.type='button';retry.onclick=()=>window.location.reload();
  panel.append(content,retry);document.body.append(panel);
  retry.focus?.();
}
/**
 * Starts the supplied application exactly once. Authentication and capabilities
 * are fetched before the existing controller boots. A duplicate Studio tab
 * never starts its controllers; blocked Retry acquires the same account.
 *
 * @returns {Promise<'started'|'blocked'|'maintenance'|'sign-in'>}
 */
export async function runGuardedLifecycleApp({
  initialize=null,
  pathname=globalThis.location?.pathname||'',
  fetchImpl=workspaceFetch,offlineUser=null,
  startupAuthTimeoutMs=STARTUP_AUTH_TIMEOUT_MS,
  connectivity=studioConnectivity,
  document=globalThis.document,window=globalThis.window,
  locks=globalThis.navigator?.locks,
  createSession=options=>createActiveAppSession(options),
  onBlocked=showBlockedNotice,onMaintenance=maintenance
}={}){
  if(typeof initialize!=='function')throw new TypeError('Startup function is required.');
  if(!isClipResponseAppPath(pathname)){
    await initialize();return 'started';
  }
  if(!fetchImpl)throw new Error('Cannot verify lifecycle capabilities.');
  const requestOptions={credentials:'same-origin',cache:'no-store'};
  const marker=isClipResponseStudioPath(pathname)?'clipresponse:studio-offline-account':'clipresponse:library-offline-account';
  const signIn=()=>{
    try{window.localStorage.removeItem(marker);}catch{ /* Offline storage may be unavailable. */ }
    const destination=(window?.location?.pathname||pathname)+(window?.location?.search||'')+(window?.location?.hash||'');
    window.location.replace('/login?next='+encodeURIComponent(destination));
    return 'sign-in';
  };
  // Capabilities are authenticated. A D1 reset or expired cookie must send
  // the visitor to the unguarded login shell before any app controllers boot.
  let identity=null,confirmed=false;
  try{
    if(offlineUser?.id&&window?.localStorage?.getItem(marker)===String(offlineUser.id))identity=offlineUser;
  }catch{ /* Offline storage may be unavailable. */ }
  if(!identity||!connectivity.isOffline()){
    const startupSignal=identity&&Number.isFinite(startupAuthTimeoutMs)&&startupAuthTimeoutMs>0
      ?AbortSignal.timeout(startupAuthTimeoutMs):null;
    const fetchStartup=path=>startupSignal
      ?boundedFetch(fetchImpl,path,{...requestOptions,signal:startupSignal},startupAuthTimeoutMs)
      :fetchImpl(path,requestOptions);
    try{
      const authResponse=await fetchStartup('/api/auth/status');
      if(authResponse.status===401)return signIn();
      if(!authResponse.ok){
        const body=await authResponse.json().catch(()=>null);
        const message=body?.error?.message||body?.error;
        throw new Error('Authentication state could not be verified (HTTP '+authResponse.status+').'+(typeof message==='string'?' '+message:''));
      }
      const user=(await authResponse.json()).user;
      if(!user?.id)return signIn();
      if(identity?.id!==user.id)identity=null;
      const response=await fetchStartup('/api/lifecycle/capabilities');
      if(response.status===401)return signIn();
      if(!response.ok)throw new Error('Cannot verify server lifecycle policy.');
      const caps=await response.json();
      assertContentLifecycleCapabilities(caps);
      if(caps.protocol_version!==2||!caps.required_capabilities?.manifest_sha256||
          !caps.required_capabilities?.persistent_uploads||!caps.required_capabilities?.single_active_tab)
        throw new Error('This client does not support the server lifecycle contract.');
      if(!caps.writes_available){
        onMaintenance({document,window});return 'maintenance';
      }
      identity=user;
      confirmed=true;
    }catch(error){
      const transportFailure=isConnectivityError(error,window?.navigator??globalThis.navigator);
      if(transportFailure)connectivity.reportFailure(error);
      if(!identity||!transportFailure)throw error;
    }
  }
  if(confirmed){
    try{
      for(const surface of ['classes','library','studio']){
        const key='clipresponse:'+surface+'-offline-account';
        if(window?.localStorage?.getItem(key)!==String(identity.id))window?.localStorage?.removeItem(key);
      }
      window?.localStorage?.setItem(marker,String(identity.id));
    }catch{ /* Offline storage may be unavailable. */ }
  }
  const unwatch=connectivity.watchAccount(identity.id);
  const expired=()=>{
    try{window.localStorage.removeItem(marker);}catch{ /* Offline storage may be unavailable. */ }
    window?.dispatchEvent?.(new Event('still-account-ended'));
    window.location.reload();
  };
  window?.addEventListener?.('pagehide',()=>{
    if(isClipResponseStudioPath(pathname))close();
    unwatch();
    window?.removeEventListener?.('still-sign-in-required',expired);
  },{once:true});
  window?.addEventListener?.('still-sign-in-required',expired,{once:true});
  if(!isClipResponseStudioPath(pathname)){
    await initialize({user:identity,accountId:identity.id});return 'started';
  }
  let started=false,closed=false;
  const session=createSession({locks,onChange:snapshot=>{
    if(started&&!closed&&snapshot.state==='lost'){
      releaseStudioWindowName(window);
      window?.location?.reload?.();
    }
  }});
  const close=()=>{closed=true;releaseStudioWindowName(window);session.release();};
  window?.addEventListener?.('pageshow',event=>{if(event.persisted)window.location.reload();});
  window?.addEventListener?.('storage',event=>{
    if(!closed&&(event.key===marker||event.key===null)&&event.newValue!==String(identity.id)){
      close();window?.dispatchEvent?.(new Event('still-account-ended'));window.location.reload();
    }
  });
  const begin=async()=>{
    if(started||closed)return;
    started=true;
    try{await initialize({user:identity,accountId:identity.id,session,release:close});}
    catch(error){close();throw error;}
  };
  if(await session.acquire(identity.id)){await begin();return 'started';}
  releaseStudioWindowName(window);
  onBlocked({session,accountId:identity.id,onReady:begin,document,window,surface:'Studio'});
  return 'blocked';
}
