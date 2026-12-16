import {mountBackgroundActivity} from './background-activity-ui.js';
import {syncLibraryClasses} from './classes-data/library-background-sync.js';
import {libraryLockPrefix} from './classes-data/library-workspace.js';
import {createIndexedClassStorage,teacherClassNamespace} from './classes-data/workspace-store.js';
import {computeDeletionImpact} from '../shared/classes-data/library-model.js';
import {createActiveAppSession,mountActiveAppNotice} from './active-app-session.js';
import {registerLibraryOffline} from './classes-data/offline-shell.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {assertContentLifecycleCapabilities} from './lifecycle-contracts.js';
import {mountClassLibrary} from './class-library-ui.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-extra-options';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl} from './library-route.js';
import {createStandaloneResponseRequest} from './response-library-adapter.js';
import {bindStudioLink,canNavigateExistingStudioTab,openStudioTab} from './studio-tab.js';

const type=libraryType(location.search);
const storage=new CloudflareStorage();
storage.view='teaching';
const $=id=>document.getElementById(id);
let workspace,session,identity,catalog;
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
  mountBackgroundActivity(document.getElementById('background-activity'),{accountId:identity.id});
  storage.setUser(identity);
  account.setUser(identity,{teacher:true});
  if(type!=='response'){
    session=createActiveAppSession({prefix:libraryLockPrefix(blobType),onChange:s=>{if(s.state==='lost')location.reload();}});
    const start=async(readOnly=false)=>{
      catalog=createLibraryCatalog({accountId:identity.id,authorize,readOnly,onSaved:()=>syncLibraryClasses(identity.id),canWrite:()=>session.snapshot().active&&(navigator.onLine!==false||lastOfflineAccount()===String(identity.id))});
      workspace=catalog.workspace(blobType);
      const resume=()=>void syncLibraryClasses(identity.id).catch(console.warn);
      if(!readOnly){resume();window.addEventListener('online',resume);}
      if(!offline){try{localStorage.setItem(marker,String(identity.id));}catch{}void registerLibraryOffline();}
      window.addEventListener('storage',event=>{
        if(event.key===marker&&event.newValue!==String(identity.id))location.reload();
      });
      window.addEventListener('pagehide',()=>{catalog.close();session.release();},{once:true});
      window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
      await mount({readOnly});
    };
    if(await session.acquire(identity.id))return start();
    if(session.snapshot().blocked)return start(true);
    const notice=document.createElement('div');$('teaching-library-host').append(notice);
    void mountActiveAppNotice({host:notice,session,accountId:identity.id,surface:blobType+' Library',onReady:async()=>{notice.remove();await start();}}).start();
    return;
  }
  await mount();
}
async function cachedDeletionImpact(targetLibraryId){
  const classes=createIndexedClassStorage(teacherClassNamespace({accountId:identity.id}));
  try{
    const cached=await classes.readAll();
    const activeClasses=Object.values(cached.classes).filter(record=>record.active!==0&&record.saved).map(record=>record.saved);
    return computeDeletionImpact({activeClasses,targetLibraryId});
  }finally{classes.close();}
}
async function openLibraryItemInStudio(url){
  if(!session?.snapshot().active)return false;
  const accountId=identity?.id||null;
  if(!await canNavigateExistingStudioTab(url,{accountId,onStatus:reportStudioStatus}))return false;
  catalog?.close();
  session?.release();
  const host=$('teaching-library-host');
  const notice=document.createElement('section');
  notice.className='clipresponse-single-tab-notice';
  notice.setAttribute('role','status');
  const message=document.createElement('p');
  message.textContent='Editing this item in Studio. Resume this Library after you finish editing in Studio.';
  const resume=document.createElement('button');
  resume.type='button';
  resume.textContent='Resume Library';
  resume.onclick=()=>location.reload();
  notice.append(message,resume);
  host.replaceChildren(notice);
  await openStudioTab(url,{accountId,allowSameTabFallback:true,onStatus:reportStudioStatus});
  return true;
}
async function mount({readOnly=false}={}){
  if(type!=='response'){
    document.title=blobType[0].toUpperCase()+blobType.slice(1)+' Library · ClipResponse';
    const host=$('teaching-library-host');
    const browser=mountClassLibrary(host,{workspace,catalog,type:blobType,readOnly,selectedEntryId:new URLSearchParams(location.search).get('entry'),accountId:identity.id,deletionImpact:cachedDeletionImpact,onOpenStudio:openLibraryItemInStudio,onClose:()=>location.assign('/classes')});
    window.addEventListener('online',()=>void refreshWithReleaseCheck(browser.refresh));
    window.addEventListener('focus',()=>void refreshWithReleaseCheck(browser.refresh));
    const toolbar=host.querySelector('.teaching-library-toolbar');
    toolbar.prepend($('account-menu-host'));
    for(const [kind,label] of [['class','Class Library'],['composition','Unit Library'],['unit','Lesson Library'],['assignment','Assignment Library'],['response','Teacher Response Library']]){
      if(kind===type)continue;
      const link=document.createElement('a');link.className='button secondary';link.href=libraryUrl(kind);link.textContent=label;toolbar.append(link);
    }
    notify('');return;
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
