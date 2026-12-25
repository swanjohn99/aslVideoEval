import {mountBackgroundActivity} from './background-activity-ui.js';
import {libraryWritesAvailable} from './background-activity.js';
import {syncLibraryClasses} from './classes-data/library-background-sync.js';
import {libraryLockPrefix} from './classes-data/library-workspace.js';
import {createActiveAppSession,mountActiveAppNotice} from './active-app-session.js';
import {registerLibraryOffline} from './classes-data/offline-shell.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {mountClassLibrary} from './class-library-ui.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-extra-options';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl} from './library-route.js';
import {createStandaloneResponseRequest} from './response-library-adapter.js';
import {bindStudioLink,openStudioTab} from './studio-tab.js';
import {mountAuthoring} from './studio-authoring.js';
import {scheduleAuthoringPreload} from './studio-authoring-preload.js';
import {loadLibraryAuthoringTarget,saveLibraryAuthoringPatch} from './classes-data/library-authoring-source.js';

const type=libraryType(location.search);
const storage=new CloudflareStorage();
storage.view='teaching';
const $=id=>document.getElementById(id);
let workspace,session,identity,catalog,libraryBrowser=null;
const authoring={session:null,controller:null,cancelPreload:null};
function closeEmbeddedAuthoring(){
  const controller=authoring.controller;
  const activeSession=authoring.session;
  authoring.controller=null;
  authoring.session=null;
  controller?.abort();
  activeSession?.dispose();
}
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
async function authorize(write=true){
  if(navigator.onLine===false)return false;
  let allowed=false;
  await refreshWithReleaseCheck(async()=>{
    const status=await getAccountStatus();
    if(status.user?.id!==identity.id){closeEmbeddedAuthoring();location.reload();return;}
    if(!write){allowed=true;return;}
    allowed=await libraryWritesAvailable();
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
    session=createActiveAppSession({prefix:libraryLockPrefix(blobType),onChange:s=>{if(s.state==='lost'){closeEmbeddedAuthoring();location.reload();}}});
    const start=async acquired=>{
      const owns=()=>acquired&&session.snapshot().active&&(navigator.onLine!==false||lastOfflineAccount()===String(identity.id));
      catalog=createLibraryCatalog({accountId:identity.id,authorize,onSaved:()=>syncLibraryClasses(identity.id),
        canWrite:kind=>kind===blobType&&owns(),canExport:owns});
      workspace=catalog.workspace(blobType);
      const resume=()=>{if(owns())void syncLibraryClasses(identity.id).catch(console.warn);};
      if(acquired)void syncLibraryClasses(identity.id).catch(console.warn);
      window.addEventListener('online',resume);
      if(!offline){try{localStorage.setItem(marker,String(identity.id));}catch{}void registerLibraryOffline();}
      window.addEventListener('storage',event=>{
        if(event.key===marker&&event.newValue!==String(identity.id)){closeEmbeddedAuthoring();location.reload();}
      });
      window.addEventListener('pagehide',()=>{authoring.cancelPreload?.();closeEmbeddedAuthoring();catalog.close();session.release();},{once:true});
      window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
      await mount();
      authoring.cancelPreload?.();
      authoring.cancelPreload=scheduleAuthoringPreload({enabled:owns(),win:window});
    };
    const acquired=await session.acquire(identity.id);
    if(acquired||session.snapshot().state==='blocked')return start(acquired);
    const notice=document.createElement('div');$('teaching-library-host').append(notice);
    void mountActiveAppNotice({host:notice,session,accountId:identity.id,surface:blobType+' Library',onReady:async()=>{notice.remove();await start(true);}}).start();
    return;
  }
  await mount();
}
async function openLibraryAuthoring(target){
  const canEdit=()=>Boolean(session?.snapshot().active&&!workspace?.isReadOnly?.());
  const readOnly=!canEdit();
  const entryId=target?.entry?.id;
  const node=target?.node;
  const nodeId=node?.id||entryId;
  const resolved=await loadLibraryAuthoringTarget({accountId:identity.id,workspace,entryId,nodeId,readOnly,canEdit});
  const root=document.querySelector('[data-authoring]');
  if(!root)throw Error('Embedded authoring view is unavailable.');
  closeEmbeddedAuthoring();
  const parentController=new AbortController();
  authoring.controller=parentController;
  const parentRegions=[document.querySelector('main.cloud-main')].filter(Boolean);
  let currentItem=resolved.node;
  const editor={
    getItem:()=>currentItem,
    savePatch:async(patch,{active})=>{
      const result=await saveLibraryAuthoringPatch({
        accountId:identity.id,
        workspace,
        entryId:resolved.source.documentId,
        nodeId:resolved.source.nodeId,
        patch,
        isActive:active
      });
      currentItem=result.item;
      void libraryBrowser?.syncLocal?.();
      return result.item;
    },
    media:readOnly?null:storage,
    canDelete:canEdit
  };
  const mounted=await mountAuthoring(root,{
    source:resolved.source,
    item:resolved.node,
    readOnly,
    canEdit,
    parentSignal:parentController.signal,
    parentRegions,
    returnFocus:target?.returnFocus||null,
    historyWindow:window,
    backLabel:'← Back to '+blobType[0].toUpperCase()+blobType.slice(1)+' Library',
    breadcrumb:resolved.breadcrumb,
    editor:readOnly?null:editor,
    actions:{
      addToLibrary:!readOnly&&entryId!==nodeId?()=>catalog.addCopy(currentItem,resolved.kind):null,
      back:()=>closeEmbeddedAuthoring()
    }
  });
  if(!mounted){
    if(authoring.controller===parentController)authoring.controller=null;
    throw Error('This item is already open for authoring in another tab.');
  }
  authoring.session=mounted;
  return mounted;
}
async function mount(){
  if(type!=='response'){
    document.body?.classList?.add('instructional-library-route');
    document.title=blobType[0].toUpperCase()+blobType.slice(1)+' Library · ClipResponse';
    const host=$('teaching-library-host');
    const browser=mountClassLibrary(host,{workspace,catalog,storage,type:blobType,selectedEntryId:new URLSearchParams(location.search).get('entry'),accountId:identity.id,deletionImpact:catalog.cachedDeletionImpact,onOpenStudio:openLibraryAuthoring,onClose:()=>location.assign('/classes')});
    libraryBrowser=browser;
    window.addEventListener('online',()=>{if(!authoring.session)void refreshWithReleaseCheck(browser.refresh);});
    window.addEventListener('focus',()=>{if(!authoring.session)void refreshWithReleaseCheck(browser.refresh);});
    const accountSlot=host.querySelector('[data-account-slot]');
    const activity=$('background-activity');
    const accountHost=$('account-menu-host');
    if(accountSlot){
      if(activity)accountSlot.append(activity);
      if(accountHost)accountSlot.append(accountHost);
    }else{
      const toolbar=host.querySelector('.teaching-library-toolbar');
      toolbar?.prepend(accountHost);
    }
    const tabsHost=host.querySelector('[data-library-tabs]');
    const instructionalTabs=[['class','Class Library'],['composition','Unit Library'],['unit','Lesson Library'],['assignment','Assignment Library']];
    if(tabsHost){
      tabsHost.removeAttribute('hidden');
      for(const [kind,label] of instructionalTabs){
        const link=document.createElement('a');
        link.className='class-library-tab'+(kind===type?' is-active':'');
        link.href=libraryUrl(kind);
        link.textContent=label;
        if(kind===type)link.setAttribute('aria-current','page');
        tabsHost.append(link);
      }
    }
    const navHost=host.querySelector('[data-library-nav]');
    const moreLinks=[['/classes','Classes'],['/slide-recorder/','Slide Recorder'],[libraryUrl('response'),'Teacher Response Library']];
    if(navHost){
      for(const [href,label] of moreLinks){
        const link=document.createElement('a');link.href=href;link.textContent=label;navHost.append(link);
      }
    }else{
      const toolbar=host.querySelector('.teaching-library-toolbar');
      for(const [kind,label] of [...instructionalTabs,['response','Teacher Response Library']]){
        if(kind===type)continue;
        const link=document.createElement('a');link.className='button secondary';link.href=libraryUrl(kind);link.textContent=label;toolbar?.append(link);
      }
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
