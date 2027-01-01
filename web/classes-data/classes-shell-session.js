import {boundedFetch,isConnectivityError,STARTUP_AUTH_TIMEOUT_MS,studioConnectivity} from '../studio-connectivity.js';

export const CLASSES_OFFLINE_ACCOUNT_MARKER='clipresponse:classes-offline-account';

function hasVerifiedOfflineAccount(storage,marker,account){
  if(!account)return false;
  let verified=null;
  try{verified=storage?.getItem?.(marker)??null;}catch{ /* Require an online identity check. */ }
  return Boolean(verified&&verified===String(account));
}

function removeOfflineMarker(storage,marker){
  try{storage?.removeItem?.(marker);}catch{ /* Offline storage may be unavailable. */ }
}

/**
 * Resolves the Classes shell identity for both teacher and student views.
 * Reuses shared connectivity state and allows authorized offline fallback for
 * a previously verified matching account when the server is unreachable or
 * stalled, while never falling back after 401/403, HTTP errors, or mismatches.
 */
async function fetchShellStatus({
  verifiedOffline,
  startupAuthTimeoutMs,
  readStatus,
  cachedShell,
  storage,
  marker,
  navigator,
  connectivity
}){
  try{
    const status=verifiedOffline&&Number.isFinite(startupAuthTimeoutMs)&&startupAuthTimeoutMs>0
      ?await boundedFetch((_,opts)=>readStatus(opts),'/status',{timeout:startupAuthTimeoutMs},startupAuthTimeoutMs)
      :await readStatus({});
    return {status,offlineFallback:false};
  }catch(error){
    const transportFailure=isConnectivityError(error,navigator);
    if(transportFailure)connectivity?.reportFailure?.(error);
    if(transportFailure&&cachedShell&&verifiedOffline)return {status:null,offlineFallback:true};
    if(error?.status===401)removeOfflineMarker(storage,marker);
    throw error;
  }
}

function isSessionOffline(connectivity,navigator){
  const connOffline=connectivity&&connectivity.isOffline?connectivity.isOffline():false;
  const navOffline=navigator?navigator.onLine===false:false;
  return Boolean(connOffline||navOffline);
}

function persistOnlineShellAccount(storage,marker,resolvedAccount,navigator,connectivity){
  if(isSessionOffline(connectivity,navigator)||!resolvedAccount)return true;
  try{
    storage.setItem(marker,String(resolvedAccount));
    return true;
  }catch{
    return false;
  }
}

async function resolveOnlineOrCachedStatus({
  resolvedAccount,
  parsedUser,
  cachedShell,
  offline,
  verifiedOffline,
  startupAuthTimeoutMs,
  readStatus,
  storage,
  marker,
  navigator,
  connectivity,
  onNotice,
  onApplyOnlineStatus
}){
  if(resolvedAccount&&(!cachedShell||offline)){
    return {
      outcome:'ok',
      account:resolvedAccount,
      parsedUser,
      initialStatus:null,
      shellAccountMatches:true,
      offlineFallback:Boolean(cachedShell&&offline&&verifiedOffline)
    };
  }
  if(offline){
    onNotice('Open Classes online once before using this workspace offline.');
    return {outcome:'blocked'};
  }
  const result=await fetchShellStatus({
    verifiedOffline,
    startupAuthTimeoutMs,
    readStatus,
    cachedShell,
    storage,
    marker,
    navigator,
    connectivity
  });
  if(result.offlineFallback){
    return {
      outcome:'ok',
      account:resolvedAccount,
      parsedUser,
      initialStatus:null,
      shellAccountMatches:true,
      offlineFallback:true
    };
  }
  if(!result.status){
    removeOfflineMarker(storage,marker);
    return {outcome:'blocked'};
  }
  const nextAccount=result.status.account_id;
  return {
    outcome:'ok',
    account:nextAccount,
    parsedUser:onApplyOnlineStatus(result.status,cachedShell),
    initialStatus:result.status,
    shellAccountMatches:!cachedShell||resolvedAccount===nextAccount,
    offlineFallback:false
  };
}

export async function resolveClassesShellSession({
  account='',
  parsedUser=null,
  cachedShell=false,
  marker=CLASSES_OFFLINE_ACCOUNT_MARKER,
  storage=globalThis.localStorage,
  navigator=globalThis.navigator,
  connectivity=studioConnectivity,
  readStatus=null,
  startupAuthTimeoutMs=STARTUP_AUTH_TIMEOUT_MS,
  onNotice=(message='')=>{void message;},
  onApplyOnlineStatus=(status=null,isCached=false)=>{void status;void isCached;return parsedUser;}
}={}){
  const verifiedOffline=hasVerifiedOfflineAccount(storage,marker,account);
  const offline=isSessionOffline(connectivity,navigator);
  if(cachedShell&&offline&&!verifiedOffline){
    onNotice('Open Classes online with your account before using this workspace offline.');
    return null;
  }
  const resolved=await resolveOnlineOrCachedStatus({
    resolvedAccount:account,
    parsedUser,
    cachedShell,
    offline,
    verifiedOffline,
    startupAuthTimeoutMs,
    readStatus,
    storage,
    marker,
    navigator,
    connectivity,
    onNotice,
    onApplyOnlineStatus
  });
  if(resolved.outcome!=='ok')return null;
  let shellAccountMatches=resolved.shellAccountMatches;
  if(!resolved.offlineFallback&&!persistOnlineShellAccount(storage,marker,resolved.account,navigator,connectivity)){
    shellAccountMatches=false;
  }
  return {
    account:resolved.account,
    parsedUser:resolved.parsedUser,
    initialStatus:resolved.initialStatus,
    shellAccountMatches,
    offlineFallback:resolved.offlineFallback
  };
}
