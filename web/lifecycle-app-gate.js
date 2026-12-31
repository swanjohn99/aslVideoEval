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
function removeMarker(window,marker){
  try{window.localStorage.removeItem(marker);}catch{ /* Offline storage may be unavailable. */ }
}

function readOfflineIdentity(window,marker,offlineUser){
  try{
    if(offlineUser?.id&&window?.localStorage?.getItem(marker)===String(offlineUser.id))return offlineUser;
  }catch{ /* Offline storage may be unavailable. */ }
  return null;
}

function persistConfirmedMarkers({confirmed,identity,window,marker}){
  if(!confirmed)return;
  try{
    const id=String(identity.id);
    for(const surface of ['classes','library','studio']){
      const key='clipresponse:'+surface+'-offline-account';
      if(window?.localStorage?.getItem(key)!==id)window?.localStorage?.removeItem(key);
    }
    window?.localStorage?.setItem(marker,id);
  }catch{ /* Offline storage may be unavailable. */ }
}

async function verifyAuthIdentity(fetchStartup,identity,signIn){
  const authResponse=await fetchStartup('/api/auth/status');
  if(authResponse.status===401)return {outcome:signIn(),identity};
  if(!authResponse.ok){
    const body=await authResponse.json().catch(()=>null);
    const message=body&&(body.error&&body.error.message||body.error);
    const detail=typeof message==='string'?' '+message:'';
    throw new Error('Authentication state could not be verified (HTTP '+authResponse.status+').'+detail);
  }
  const user=(await authResponse.json()).user;
  if(!user||!user.id)return {outcome:signIn(),identity};
  const matchedIdentity=identity&&identity.id===user.id?identity:null;
  return {outcome:null,user,identity:matchedIdentity};
}

function hasSupportedLifecycleContract(caps){
  const req=caps.required_capabilities;
  return caps.protocol_version===2&&Boolean(req&&req.manifest_sha256&&req.persistent_uploads&&req.single_active_tab);
}

async function verifyLifecycleCapabilities({fetchStartup,identity,user,window,document,onMaintenance,signIn}){
  const response=await fetchStartup('/api/lifecycle/capabilities');
  if(response.status===401)return {outcome:signIn(),identity,confirmed:false};
  if(!response.ok)throw new Error('Cannot verify server lifecycle policy.');
  const caps=await response.json();
  assertContentLifecycleCapabilities(caps);
  if(!hasSupportedLifecycleContract(caps)){
    throw new Error('This client does not support the server lifecycle contract.');
  }
  if(!caps.writes_available){
    onMaintenance({document,window});
    return {outcome:'maintenance',identity,confirmed:false};
  }
  return {outcome:null,identity:user,confirmed:true};
}

async function fetchVerifiedLifecycleSession({
  fetchImpl,
  requestOptions,
  startupAuthTimeoutMs,
  identity,
  connectivity,
  window,
  document,
  onMaintenance,
  signIn
}){
  const hasTimeout=identity&&Number.isFinite(startupAuthTimeoutMs)&&startupAuthTimeoutMs>0;
  const startupSignal=hasTimeout?AbortSignal.timeout(startupAuthTimeoutMs):null;
  const fetchStartup=path=>startupSignal
    ?boundedFetch(fetchImpl,path,{...requestOptions,signal:startupSignal},startupAuthTimeoutMs)
    :fetchImpl(path,requestOptions);
  try{
    const auth=await verifyAuthIdentity(fetchStartup,identity,signIn);
    if(auth.outcome)return {outcome:auth.outcome,identity:auth.identity,confirmed:false};
    return await verifyLifecycleCapabilities({
      fetchStartup,identity:auth.identity,user:auth.user,window,document,onMaintenance,signIn
    });
  }catch(error){
    const nav=window&&window.navigator?window.navigator:globalThis.navigator;
    const transportFailure=isConnectivityError(error,nav);
    if(transportFailure)connectivity.reportFailure(error);
    if(!identity||!transportFailure)throw error;
    return {outcome:null,identity,confirmed:false};
  }
}

function bindLifecycleWindowListeners({window,marker,pathname,close,unwatch}){
  const expired=()=>{
    removeMarker(window,marker);
    window?.dispatchEvent?.(new Event('still-account-ended'));
    window.location.reload();
  };
  window?.addEventListener?.('pagehide',()=>{
    if(isClipResponseStudioPath(pathname))close();
    unwatch();
    window?.removeEventListener?.('still-sign-in-required',expired);
  },{once:true});
  window?.addEventListener?.('still-sign-in-required',expired,{once:true});
}

async function runStudioOwnershipSession({initialize,identity,window,document,marker,locks,createSession,onBlocked,pathname,unwatch}){
  let started=false,closed=false;
  const session=createSession({locks,onChange:snapshot=>{
    if(started&&!closed&&snapshot.state==='lost'){
      releaseStudioWindowName(window);
      window?.location?.reload?.();
    }
  }});
  const close=()=>{closed=true;releaseStudioWindowName(window);session.release();};
  bindLifecycleWindowListeners({window,marker,pathname,close,unwatch});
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

function createSignInRedirect(window,marker,pathname){
  return ()=>{
    removeMarker(window,marker);
    const loc=window?window.location:null;
    const destination=(loc&&loc.pathname?loc.pathname:pathname)+(loc&&loc.search?loc.search:'')+(loc&&loc.hash?loc.hash:'');
    window.location.replace('/login?next='+encodeURIComponent(destination));
    return 'sign-in';
  };
}

function resolveGateDeps(options){
  const loc=globalThis.location;
  const nav=globalThis.navigator;
  return {
    initialize:options.initialize??null,
    pathname:options.pathname??(loc?loc.pathname:''),
    fetchImpl:options.fetchImpl===undefined?workspaceFetch:options.fetchImpl,
    offlineUser:options.offlineUser??null,
    startupAuthTimeoutMs:options.startupAuthTimeoutMs??STARTUP_AUTH_TIMEOUT_MS,
    connectivity:options.connectivity??studioConnectivity,
    document:options.document===undefined?globalThis.document:options.document,
    window:options.window===undefined?globalThis.window:options.window,
    locks:options.locks===undefined?(nav?nav.locks:undefined):options.locks,
    createSession:options.createSession??(opts=>createActiveAppSession(opts)),
    onBlocked:options.onBlocked??showBlockedNotice,
    onMaintenance:options.onMaintenance??maintenance
  };
}

/**
 * Starts the supplied application exactly once. Authentication and capabilities
 * are fetched before the existing controller boots. A duplicate Studio tab
 * never starts its controllers; blocked Retry acquires the same account.
 *
 * @returns {Promise<'started'|'blocked'|'maintenance'|'sign-in'>}
 */
export async function runGuardedLifecycleApp(options={}){
  const {
    initialize,pathname,fetchImpl,offlineUser,startupAuthTimeoutMs,
    connectivity,document,window,locks,createSession,onBlocked,onMaintenance
  }=resolveGateDeps(options);
  if(typeof initialize!=='function')throw new TypeError('Startup function is required.');
  if(!isClipResponseAppPath(pathname)){
    await initialize();return 'started';
  }
  if(!fetchImpl)throw new Error('Cannot verify lifecycle capabilities.');
  const requestOptions={credentials:'same-origin',cache:'no-store'};
  const marker=isClipResponseStudioPath(pathname)?'clipresponse:studio-offline-account':'clipresponse:library-offline-account';
  const signIn=createSignInRedirect(window,marker,pathname);
  // Capabilities are authenticated. A D1 reset or expired cookie must send
  // the visitor to the unguarded login shell before any app controllers boot.
  let identity=readOfflineIdentity(window,marker,offlineUser),confirmed=false;
  if(!identity||!connectivity.isOffline()){
    const verified=await fetchVerifiedLifecycleSession({
      fetchImpl,requestOptions,startupAuthTimeoutMs,identity,connectivity,window,document,onMaintenance,signIn
    });
    if(verified.outcome)return verified.outcome;
    identity=verified.identity;
    confirmed=verified.confirmed;
  }
  persistConfirmedMarkers({confirmed,identity,window,marker});
  const unwatch=connectivity.watchAccount(identity.id);
  if(!isClipResponseStudioPath(pathname)){
    bindLifecycleWindowListeners({window,marker,pathname,close:()=>{},unwatch});
    await initialize({user:identity,accountId:identity.id});
    return 'started';
  }
  return runStudioOwnershipSession({initialize,identity,window,document,marker,locks,createSession,onBlocked,pathname,unwatch});
}
