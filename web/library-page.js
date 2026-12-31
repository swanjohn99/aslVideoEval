import {mountBackgroundActivity} from './background-activity-ui.js';
import {libraryWritesAvailable} from './background-activity.js';
import {syncLibraryClasses,recoverLibraryInstructions} from './classes-data/library-background-sync.js';
import * as libraryWorkspaceModule from './classes-data/library-workspace.js';
const {libraryLockPrefix}=libraryWorkspaceModule;
import {createActiveAppSession,mountActiveAppNotice} from './active-app-session.js';
import {studioConnectivity} from './studio-connectivity.js';
import {createRecovery} from './studio-startup.js';
import {registerLibraryOffline} from './classes-data/offline-shell.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {mountClassLibrary} from './class-library-ui.js';
import {mountLibraryClassesView} from './classes-data/library-classes-controller.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl,isLibrary2Page,library2Url} from './library-route.js';
import {mountAuthoring} from './studio-authoring.js';
import {scheduleAuthoringPreload} from './studio-authoring-preload.js';
import {loadLibraryAuthoringTarget,saveLibraryAuthoringPatch} from './classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from './classes-data/library-pending-media.js';

const second=isLibrary2Page();
const type=second?'response':libraryType(location.search);
const libraryTiming=(stage,start,count=1)=>libraryWorkspaceModule.libraryTiming?.(stage,start,count);
const sessionSnapshot=()=>typeof session?.snapshot==='function'?session.snapshot():null;
const sessionActive=()=>session?(typeof session.snapshot==='function'?Boolean(session.snapshot()?.active):true):false;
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
const blobType=type==='unit'?'lesson':type==='composition'?'unit':type;
const marker='clipresponse:library-offline-account';
function lastOfflineAccount(){try{return localStorage.getItem(marker);}catch{return null;}}
function embeddedUser(){try{return JSON.parse(document.querySelector('meta[name="library-user"]')?.content||'null');}catch{return null;}}
async function authorize(write=true){
  if(studioConnectivity.isOffline())return false;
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
  const offline=studioConnectivity.isOffline();
  const startAccount=performance.now();
  const status=user?{user}:await getAccountStatus();
  libraryTiming('account',startAccount);
  if(!status.user){location.replace('/login?next='+encodeURIComponent(second?library2Url:libraryUrl(type)));return;}
  identity=status.user;
  storage.setUser(identity);
  const disposeActivity=mountBackgroundActivity(document.getElementById('background-activity'),{session:storage.mediaSession,accountId:identity.id});
  window.addEventListener('still-account-ended',()=>{closeEmbeddedAuthoring();storage.setUser(null);},{once:true});
  account.setUser(identity,{teacher:true});
  const isResponse=blobType==='response';
  session=createActiveAppSession({prefix:libraryLockPrefix(blobType),onChange:s=>{if(s.state==='lost'){closeEmbeddedAuthoring();location.reload();}}});
  const start=async acquired=>{
    const owns=()=>acquired&&sessionActive()&&(navigator.onLine!==false||lastOfflineAccount()===String(identity.id));
    catalog=createLibraryCatalog({accountId:identity.id,authorize,onSaved:isResponse&&!second?undefined:()=>syncLibraryClasses(identity.id),
      canWrite:kind=>kind===blobType&&owns(),canExport:owns,resolveMedia:createLibraryMediaResolver({storage}),mediaStorage:storage});
    workspace=catalog.workspace(blobType);
    async function resume(){
      if(!owns()||(isResponse&&!second))return;
      const start=performance.now();
      try{await syncLibraryClasses(identity.id);}catch(error){console.warn(error);}
      finally{libraryTiming('class-sync',start);}
    }
    if(acquired&&(!isResponse||second))void resume();
    const reconnect=()=>{if(!isResponse||second)void resume();};
    window.addEventListener('still-studio-online',reconnect);
    if(!offline){try{localStorage.setItem(marker,String(identity.id));}catch{}void registerLibraryOffline();}
    window.addEventListener('storage',event=>{
      if(event.key===marker&&event.newValue!==String(identity.id)){closeEmbeddedAuthoring();location.reload();}
    });
    window.addEventListener('pagehide',()=>{authoring.cancelPreload?.();closeEmbeddedAuthoring();window.removeEventListener('still-studio-online',reconnect);catalog.close();disposeActivity();storage.setUser(null);session.release();},{once:true});
    window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
    await mount();
    if(owns())void recoverLibraryInstructions(storage,workspace,blobType).catch(console.warn);
    authoring.cancelPreload?.();
    if(!isResponse)authoring.cancelPreload=scheduleAuthoringPreload({enabled:owns(),win:window});
  };
  const startLock=performance.now();
  const acquired=await session.acquire(identity.id);
  libraryTiming('ownership',startLock);
  if(acquired||sessionSnapshot()?.state==='blocked')return start(acquired);
  const notice=document.createElement('div');$('teaching-library-host').append(notice);
  const surface=isResponse?(second?'Library2':'Teacher Response Library'):blobType+' Library';
  void mountActiveAppNotice({host:notice,session,accountId:identity.id,surface,onReady:async()=>{notice.remove();await start(true);}}).start();
}
async function openLibraryAuthoring(target){
  const canEdit=()=>Boolean(sessionActive()&&!workspace?.isReadOnly?.());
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
  const parentRegions=[document.querySelector('.portal-topbar'),document.querySelector('main.cloud-main')].filter(Boolean);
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
        isActive:active,
        backgroundCommit:true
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
    viewerMedia:()=>storage,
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
  const isResponse=blobType==='response';
  document.title=(isResponse?(second?'Library2':'Teacher Response Library'):blobType[0].toUpperCase()+blobType.slice(1)+' Library')+' · ClipResponse';
  const main=document.querySelector?.('main.cloud-main');
  const selectedEntryId=new URLSearchParams(location.search).get('entry');
  const organizerTpl=/** @type {HTMLTemplateElement|null} */(document.getElementById('organizer-status-toolbar-template'))?.content?.firstElementChild;
  let browser;
  if(main&&organizerTpl?.querySelector?.('.organizer-tabs')&&document.getElementById('hierarchy-class-card-template')){
    browser=mountLibraryClassesView({
      main,
      accountHost:$('account-menu-host'),
      activityHost:$('background-activity'),
      workspace,
      catalog,
      storage,
      type:blobType,
      routeType:type,
      selectedEntryId,
      accountId:identity.id,
      deletionImpact:isResponse?null:catalog.cachedDeletionImpact,
      onOpenStudio:isResponse?null:openLibraryAuthoring
    });
    window.addEventListener('pagehide',()=>browser.dispose(),{once:true});
  }else{
    const host=$('teaching-library-host');
    browser=mountClassLibrary(host,{workspace,catalog,storage,type:blobType,selectedEntryId,accountId:identity.id,deletionImpact:isResponse?null:catalog.cachedDeletionImpact,onOpenStudio:isResponse?null:openLibraryAuthoring,onClose:()=>location.assign('/classes')});
    const toolbar=host.querySelector('.teaching-library-toolbar');
    toolbar?.prepend($('account-menu-host'));
    notify('');
  }
  libraryBrowser=browser;
  const refresh=createRecovery(async()=>{
    if(!authoring.session&&!studioConnectivity.isOffline())await refreshWithReleaseCheck(browser.refresh);
  });
  const wake=()=>void refresh().catch(error=>notify(error.message,true));
  window.addEventListener('still-studio-online',wake);
  window.addEventListener('focus',wake);
  window.addEventListener('pagehide',()=>{
    window.removeEventListener('still-studio-online',wake);
    window.removeEventListener('focus',wake);
  },{once:true});
}
async function start(){
  // The release guard already checks on page load. Local hydration does not
  // depend on its response. Server commits still call authorize().
  return runGuardedLifecycleApp({initialize:gate=>boot(gate.user?.submission_defaults_pending?null:gate.user),
    offlineUser:embeddedUser(),pathname:'/library'});
}
void start()
  .catch(error=>notify('Unable to open Library: '+error.message,true));
