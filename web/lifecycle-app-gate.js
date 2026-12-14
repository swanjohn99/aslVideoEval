// Studio startup must acquire the account's origin-local Web Lock before
// its controllers or media recovery start. Other app routes still check server policy.
// The D1 capability endpoint, not a browser feature flag, decides activation.
import {createActiveAppSession,isClipResponseAppPath,isClipResponseStudioPath,mountActiveAppNotice} from './active-app-session.js';
import {assertContentLifecycleCapabilities} from './lifecycle-contracts.js';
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
  const requestOptions={credentials:'same-origin',cache:'no-store'};
  const signIn=()=>{
    const destination=(window?.location?.pathname||pathname)+(window?.location?.search||'')+(window?.location?.hash||'');
    window.location.replace('/login?next='+encodeURIComponent(destination));
    return 'sign-in';
  };
  // Capabilities are authenticated. A D1 reset or expired cookie must send
  // the visitor to the unguarded login shell before any app controllers boot.
  const authResponse=await fetchImpl('/api/auth/status',requestOptions);
  if(authResponse.status===401)return signIn();
  if(!authResponse.ok){
    const body=await authResponse.json().catch(()=>null);
    const message=body?.error?.message||body?.error;
    throw new Error('Authentication state could not be verified (HTTP '+authResponse.status+').'+(typeof message==='string'?' '+message:''));
  }
  const identity=(await authResponse.json()).user;
  if(!identity?.id)return signIn();
  const response=await fetchImpl('/api/lifecycle/capabilities',requestOptions);
  // A session may expire or be revoked between the two requests.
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
  if(!isClipResponseStudioPath(pathname)){
    await initialize({accountId:identity.id});return 'started';
  }
  let started=false,closed=false;
  const session=createSession({locks,onChange:snapshot=>{
    if(started&&!closed&&snapshot.state==='lost'){
      releaseStudioWindowName(window);
      window?.location?.reload?.();
    }
  }});
  const close=()=>{closed=true;releaseStudioWindowName(window);session.release();};
  window?.addEventListener?.('pagehide',close,{once:true});
  window?.addEventListener?.('pageshow',event=>{if(event.persisted)window.location.reload();});
  const begin=async()=>{
    if(started)return;
    started=true;
    try{await initialize({accountId:identity.id,session,release:close});}
    catch(error){close();throw error;}
  };
  if(await session.acquire(identity.id)){await begin();return 'started';}
  releaseStudioWindowName(window);
  onBlocked({session,accountId:identity.id,onReady:begin,document,window,surface:'Studio'});
  return 'blocked';
}
