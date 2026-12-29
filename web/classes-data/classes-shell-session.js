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
  const offline=Boolean(connectivity?.isOffline?.()||navigator?.onLine===false);
  let resolvedAccount=account;
  let resolvedUser=parsedUser;
  let initialStatus=null;
  let shellAccountMatches=true;
  let offlineFallback=false;

  if(cachedShell&&offline&&!verifiedOffline){
    onNotice('Open Classes online with your account before using this workspace offline.');
    return null;
  }

  if(!resolvedAccount||(cachedShell&&!offline)){
    if(offline){
      onNotice('Open Classes online once before using this workspace offline.');
      return null;
    }
    try{
      initialStatus=verifiedOffline&&Number.isFinite(startupAuthTimeoutMs)&&startupAuthTimeoutMs>0
        ?await boundedFetch((_,opts)=>readStatus(opts),'/status',{timeout:startupAuthTimeoutMs},startupAuthTimeoutMs)
        :await readStatus({});
    }catch(error){
      const transportFailure=isConnectivityError(error,navigator);
      if(transportFailure)connectivity?.reportFailure?.(error);
      if(transportFailure&&cachedShell&&verifiedOffline){
        offlineFallback=true;
      }else{
        if(error?.status===401)removeOfflineMarker(storage,marker);
        throw error;
      }
    }
    if(!offlineFallback){
      if(!initialStatus){
        removeOfflineMarker(storage,marker);
        return null;
      }
      shellAccountMatches=!cachedShell||resolvedAccount===initialStatus.account_id;
      resolvedAccount=initialStatus.account_id;
      resolvedUser=onApplyOnlineStatus(initialStatus,cachedShell);
    }
  }else if(cachedShell&&offline&&verifiedOffline){
    offlineFallback=true;
  }

  if(!offlineFallback&&navigator?.onLine!==false&&!connectivity?.isOffline?.()&&resolvedAccount){
    try{storage?.setItem?.(marker,String(resolvedAccount));}catch{shellAccountMatches=false;}
  }

  return {
    account:resolvedAccount,
    parsedUser:resolvedUser,
    initialStatus,
    shellAccountMatches,
    offlineFallback
  };
}
