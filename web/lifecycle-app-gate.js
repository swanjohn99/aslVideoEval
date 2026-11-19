// App startup must acquire the account's origin-local Web Lock BEFORE
// CloudflareStorage.setUser() or any upload scheduler / media recovery starts.
// The D1 capability endpoint, not a browser feature flag, decides activation.
import {createActiveAppSession,isClipResponseAppPath,mountActiveAppNotice} from './active-app-session.js';
export let activeLifecycleProtocol = 1;

function showBlockedNotice({session,accountId,onReady,document,window}){
  if(!document?.body) throw new Error('A document is needed for the tab ownership notice.');
  const host=document.createElement('div');
  host.className='clipresponse-ownership-screen';
  host.style.cssText='position:fixed;inset:0;z-index:2147483600;background:Canvas;color:CanvasText;display:grid;place-items:center;padding:24px';
  document.body.append(host);
  const notice=mountActiveAppNotice({host,session,accountId,onReady:async()=>{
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
  content.textContent='ClipResponse is temporarily read-only while media recovery is being updated.';
  retry.textContent='Retry';retry.type='button';retry.onclick=()=>window.location.reload();
  panel.append(content,retry);document.body.append(panel);
  retry.focus?.();
}
/**
 * Starts the supplied application exactly once. Authentication and capabilities
 * are fetched before the existing controller boots. A duplicate tab never
 * constructs a media session; blocked Retry acquires the exact same account.
 *
 * @returns {Promise<'started'|'blocked'|'maintenance'>}
 */
export async function runGuardedLifecycleApp({
  initialize,
  pathname=globalThis.location?.pathname||'',
  fetchImpl=globalThis.fetch?.bind(globalThis),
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
  const response=await fetchImpl('/api/lifecycle/capabilities',{credentials:'same-origin',cache:'no-store'});
  if(response.status===404){
    // Compatible older protocol-1 deploys predate the capabilities route.
    await initialize();return 'started';
  }
  if(!response.ok)throw new Error('Cannot verify server lifecycle policy.');
  const caps=await response.json();
  activeLifecycleProtocol=caps.protocol_version;
  if(caps.protocol_version===1){
    await initialize();return 'started';
  }
  if(caps.protocol_version!==2||!caps.required_capabilities?.manifest_sha256||
      !caps.required_capabilities?.persistent_uploads||!caps.required_capabilities?.single_active_tab)
    throw new Error('This client does not support the server lifecycle contract.');
  if(!caps.writes_available){
    onMaintenance({document,window});return 'maintenance';
  }
  const authResponse=await fetchImpl('/api/auth/status',{credentials:'same-origin',cache:'no-store'});
  if(!authResponse.ok)throw new Error('Authentication state could not be verified.');
  const identity=(await authResponse.json()).user;
  if(!identity?.id){await initialize();return 'started';} // Auth pages own login state.
  let started=false,closed=false;
  const session=createSession({locks,onChange:snapshot=>{
    if(started&&!closed&&snapshot.state==='lost') window?.location?.reload?.();
  }});
  const close=()=>{closed=true;session.release();};
  window?.addEventListener?.('pagehide',close,{once:true});
  window?.addEventListener?.('pageshow',event=>{if(event.persisted)window.location.reload();});
  const begin=async()=>{
    if(started)return;
    started=true;
    try{await initialize();}
    catch(error){close();throw error;}
  };
  if(await session.acquire(identity.id)){await begin();return 'started';}
  onBlocked({session,accountId:identity.id,onReady:begin,document,window});
  return 'blocked';
}
