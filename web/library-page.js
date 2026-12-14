import {createLibraryWorkspace,libraryLockPrefix} from './classes-data/library-workspace.js';
import {createActiveAppSession,mountActiveAppNotice} from './active-app-session.js';
import {registerLibraryOffline} from './classes-data/offline-shell.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {assertContentLifecycleCapabilities} from './lifecycle-contracts.js';
import {mountClassLibrary} from './class-library-ui.js';
import {createUnitLibrary} from './unit-library.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-extra-options';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl} from './library-route.js';
import {createStandaloneResponseRequest} from './response-library-adapter.js';
import {bindStudioLink,openStudioTab} from './studio-tab.js';

const type=libraryType(location.search);
const storage=new CloudflareStorage();
storage.view='teaching';
const $=id=>document.getElementById(id);
let workspace,session,identity;
function notify(message,error=false){
  const status=$('message');status.textContent=message;status.classList.toggle('error',error);
  status.hidden=!message;
}
const reportStudioStatus=(message,info)=>notify(message,Boolean(info?.isError));
const account=mountAccountMenu($('account-menu-host'),{onStatus:reportStudioStatus,getAccountId:()=>identity?.id||null});
const request=async (path,options={})=>storage.request(path,{
  ...options,headers:{'Content-Type':'application/json',...(options.headers||{})}
});
const blobType=type==='unit'?'lesson':type==='composition'?'unit':type;
const marker='clipresponse:library-offline-account';
function lastOfflineAccount(){try{return localStorage.getItem(marker);}catch{return null;}}
function embeddedUser(){try{return JSON.parse(document.querySelector('meta[name="library-user"]')?.content||'null');}catch{return null;}}
function showOfflineCatalog(){
  const host=$('teaching-library-host');
  const panel=document.createElement('section'),heading=document.createElement('h1'),list=document.createElement('ul');
  heading.textContent=blobType[0].toUpperCase()+blobType.slice(1)+' Library · cached entries';
  const note=document.createElement('p');note.textContent='Offline browsing only for this Library. Reconnect to use the existing editor.';
  panel.append(heading,note,list);host.append(panel);
  return workspace.list().then(entries=>{for(const entry of entries){const li=document.createElement('li');li.textContent=entry.title;list.append(li);}if(!entries.length)note.textContent+=' No entries cached yet.';});
}
async function authorize(){
  if(navigator.onLine===false)return false;
  let allowed=false;
  await refreshWithReleaseCheck(async()=>{
    const status=await getAccountStatus();
    if(status.user?.id!==identity.id){location.reload();return;}
    const response=await fetch('/api/lifecycle/capabilities',{credentials:'same-origin',cache:'no-store'});
    if(!response.ok)return;
    const caps=await response.json();assertContentLifecycleCapabilities(caps);
    allowed=caps.writes_available===true;
  });
  return allowed;
}
async function boot(user=null){
  const offline=navigator.onLine===false;
  const status=user?{user}:await getAccountStatus();
  if(!status.user){location.replace('/login?next='+encodeURIComponent(libraryUrl(type)));return;}
  identity=status.user;
  storage.setUser(identity);
  account.setUser(identity,{teacher:true});
  if(type!=='response'){
    session=createActiveAppSession({prefix:libraryLockPrefix(blobType),onChange:s=>{if(s.state==='lost')location.reload();}});
    const start=async()=>{
      workspace=createLibraryWorkspace({accountId:identity.id,type:blobType,authorize,canWrite:()=>session.snapshot().active&&(navigator.onLine!==false||lastOfflineAccount()===String(identity.id))});
      if(!offline){try{localStorage.setItem(marker,String(identity.id));}catch{}void registerLibraryOffline();}
      window.addEventListener('storage',event=>{
        if(event.key===marker&&event.newValue!==String(identity.id))location.reload();
      });
      window.addEventListener('pagehide',()=>{workspace.close();session.release();},{once:true});
      window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
      if(offline&&type!=='class'){
        await showOfflineCatalog();window.addEventListener('online',()=>location.reload(),{once:true});return;
      }
      await mount();
    };
    if(await session.acquire(identity.id))return start();
    const notice=document.createElement('div');$('teaching-library-host').append(notice);
    void mountActiveAppNotice({host:notice,session,accountId:identity.id,surface:blobType+' Library',onReady:async()=>{notice.remove();await start();}}).start();
    return;
  }
  await mount();
}
async function mount(){
  if(type==='class'){
    document.title='Class Library · ClipResponse';
    const host=$('teaching-library-host');
    const browser=mountClassLibrary(host,{workspace,onClose:()=>location.assign('/classes')});
    window.addEventListener('online',()=>void refreshWithReleaseCheck(browser.refresh));
    window.addEventListener('focus',()=>void refreshWithReleaseCheck(browser.refresh));
    host.querySelector('.teaching-library-toolbar').prepend($('account-menu-host'));
    notify('');return;
  }
  if(workspace)void workspace.refresh().catch(error=>notify('Library cache not updated: '+error.message,true));
  if(type==='composition'){
    document.title='Unit Library · ClipResponse';
    const unitLibrary=createUnitLibrary({request,notify,onClose:()=>location.assign('/classes')});
    await unitLibrary.open({});notify('');return;
  }
  const response=type==='response';
  const library=createTeachingLibrary({
    storage,request:response?createStandaloneResponseRequest({request,onWorkspace:data=>{
      for(const asset of data.assets||[])storage.records.set(asset.id,asset);
    }}):request,
    pendingNamespace:response?'response':'teaching',
    notify,
    onClose:({selectingEntry})=>{
      if(selectingEntry)return;
      if(response){
        void openStudioTab('/studio?view=teaching',{accountId:identity?.id||null,preserveTarget:true,allowSameTabFallback:false,onStatus:reportStudioStatus});
        return;
      }
      location.assign('/classes');
    }
  });
  library.setUser();
  library.open(type,{navigate:false});
  bindStudioLink(document.querySelector('#teaching-library-page .library-brand'),{
    url:'/studio?view=teaching',
    preserveTarget:true,
    allowSameTabFallback:false,
    getAccountId:()=>identity?.id||null,
    onStatus:reportStudioStatus
  });
  document.title=$('teaching-library-heading').textContent+' · ClipResponse';
  // Provide normal links so any of the libraries can be opened in a new tab.
  const menu=$('teaching-library-import').parentElement;
  for(const [kind,label] of [['class','Class Library'],['unit','Lesson Library'],['assignment','Assignment Library'],['response','Teacher Response Library'],['composition','Unit Library']]){
    if(kind===type)continue;
    const link=document.createElement('a');link.href=libraryUrl(kind);link.textContent=label;
    link.className='button secondary';
    link.addEventListener('click',event=>{
      if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
      event.preventDefault();
      if(library.close({selectingEntry:true}))location.assign(link.href);
    });
    menu.prepend(link);
  }
  window.addEventListener('focus',()=>void library.refresh());
  notify('');
}
async function start(){
  if(navigator.onLine===false){
    const user=embeddedUser();
    if(type==='response'||!user?.id||String(user.id)!==lastOfflineAccount())throw Error('Open this Library online with your account before using it offline.');
    return boot(user);
  }
  return refreshWithReleaseCheck(()=>runGuardedLifecycleApp({initialize:()=>boot(),pathname:'/library'}));
}
void start()
  .catch(error=>notify('Unable to open Library: '+error.message,true));
