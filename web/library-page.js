import {mountBackgroundActivity} from './background-activity-ui.js';
import {libraryWritesAvailable} from './background-activity.js';
import {syncLibraryClasses} from './classes-data/library-background-sync.js';
import {libraryLockPrefix} from './classes-data/library-workspace.js';
import {createActiveAppSession,mountActiveAppNotice} from './active-app-session.js';
import {registerLibraryOffline} from './classes-data/offline-shell.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {mountClassLibrary} from './class-library-ui.js';
import {mountLibraryClassesView} from './classes-data/library-classes-controller.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-extra-options';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl} from './library-route.js';
import {createStandaloneResponseRequest} from './response-library-adapter.js';
import {mountAuthoring} from './studio-authoring.js';
import {scheduleAuthoringPreload} from './studio-authoring-preload.js';
import {loadLibraryAuthoringTarget,saveLibraryAuthoringPatch} from './classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from './classes-data/library-pending-media.js';

const type=libraryType(location.search);
function libraryTiming(stage,start,count=1){
  if(!globalThis.performance?.measure)return;
  const name='library.'+stage;
  performance.measure(name,{start,detail:count});
  performance.clearMeasures(name);
}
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
  const startAccount=performance.now();
  const status=user?{user}:await getAccountStatus();
  libraryTiming('account',startAccount);
  if(!status.user){location.replace('/login?next='+encodeURIComponent(libraryUrl(type)));return;}
  identity=status.user;
  mountBackgroundActivity(document.getElementById('background-activity'),{accountId:identity.id});
  storage.setUser(identity);
  account.setUser(identity,{teacher:true});
  if(type!=='response'){
    session=createActiveAppSession({prefix:libraryLockPrefix(blobType),onChange:s=>{if(s.state==='lost'){closeEmbeddedAuthoring();location.reload();}}});
    const start=async acquired=>{
      const owns=()=>acquired&&sessionActive()&&(navigator.onLine!==false||lastOfflineAccount()===String(identity.id));
      catalog=createLibraryCatalog({accountId:identity.id,authorize,onSaved:()=>syncLibraryClasses(identity.id),
        canWrite:kind=>kind===blobType&&owns(),canExport:owns,resolveMedia:createLibraryMediaResolver({storage})});
      workspace=catalog.workspace(blobType);
      async function resume(){
        if(!owns())return;
        const start=performance.now();
        try{await syncLibraryClasses(identity.id);}catch(error){console.warn(error);}
        finally{libraryTiming('class-sync',start);}
      }
      if(acquired)void resume();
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
    const startLock=performance.now();
    const acquired=await session.acquire(identity.id);
    libraryTiming('ownership',startLock);
    if(acquired||sessionSnapshot()?.state==='blocked')return start(acquired);
    const notice=document.createElement('div');$('teaching-library-host').append(notice);
    void mountActiveAppNotice({host:notice,session,accountId:identity.id,surface:blobType+' Library',onReady:async()=>{notice.remove();await start(true);}}).start();
    return;
  }
  await mount();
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
function decorateResponseLibraryHeader(library){
  const header=document.querySelector('#teaching-library-page .teaching-library-header');
  const accountSlot=header?.querySelector('.library-account-slot');
  const activity=$('background-activity');
  if(accountSlot&&activity)accountSlot.prepend(activity);
  const brand=header?.querySelector('.library-brand');
  if(brand&&!brand.querySelector('.brand-caption')){
    const label=document.createElement('span');
    label.textContent='VisiblyEd ';
    const caption=document.createElement('span');
    caption.className='brand-caption';
    caption.textContent='CLIPRESPONSE';
    label.append(caption);
    const mark=brand.querySelector('.library-brand-mark');
    brand.replaceChildren(...(mark?[mark,label]:[label]));
  }
  const closeBtn=$('teaching-library-close');
  if(closeBtn){
    closeBtn.setAttribute('aria-label','Close '+$('teaching-library-heading').textContent+' and return to Classes');
    closeBtn.title='Return to Classes';
  }
  const moreSummary=header?.querySelector('.library-extra-menu > summary');
  if(moreSummary)moreSummary.textContent='More..';
  document.title=$('teaching-library-heading').textContent+' · ClipResponse';
  // Provide normal links so any of the libraries can be opened in a new tab.
  const menu=$('teaching-library-import').parentElement;
  const navEntries=[
    ['/classes','Classes'],
    ['/slide-recorder/','Slide Recorder'],
    ['class','Class Library'],
    ['composition','Unit Library'],
    ['unit','Lesson Library'],
    ['assignment','Assignment Library'],
    ['response','Teacher Response Library']
  ];
  const importBtn=$('teaching-library-import');
  for(const [target,label] of navEntries){
    if(target===type)continue;
    const link=document.createElement('a');
    link.href=target.startsWith('/')?target:libraryUrl(target);
    link.textContent=label;
    link.addEventListener('click',event=>{
      if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
      event.preventDefault();
      if(library.close({selectingEntry:true}))location.assign(link.href);
    });
    menu.insertBefore(link,importBtn);
  }
  const refreshBtn=document.createElement('button');
  refreshBtn.type='button';refreshBtn.className='secondary';refreshBtn.textContent='Refresh workspace';
  refreshBtn.onclick=()=>{
    const details=menu.closest('details');if(details)details.open=false;
    void refreshWithReleaseCheck(()=>library.refresh());
  };
  const note=menu.querySelector('.form-note');
  if(note)menu.insertBefore(refreshBtn,note);else menu.append(refreshBtn);
}
async function mountResponseLibrary(){
  const response=type==='response';
  const library=createTeachingLibrary({
    storage,request:response?createStandaloneResponseRequest({request,onWorkspace:data=>{
      for(const asset of data.assets||[])storage.records.set(asset.id,asset);
    }}):request,
    pendingNamespace:response?'response':'teaching',
    notify,
    onClose:({selectingEntry})=>{
      if(selectingEntry)return;
      location.assign('/classes');
    }
  });
  library.setUser();
  library.open(type,{navigate:false});
  decorateResponseLibraryHeader(library);
  window.addEventListener('focus',()=>void library.refresh());
  notify('');
}
async function mount(){
  if(type!=='response'){
    document.title=blobType[0].toUpperCase()+blobType.slice(1)+' Library · ClipResponse';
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
        deletionImpact:catalog.cachedDeletionImpact,
        onOpenStudio:openLibraryAuthoring
      });
      window.addEventListener('pagehide',()=>browser.dispose(),{once:true});
    }else{
      const host=$('teaching-library-host');
      browser=mountClassLibrary(host,{workspace,catalog,storage,type:blobType,selectedEntryId,accountId:identity.id,deletionImpact:catalog.cachedDeletionImpact,onOpenStudio:openLibraryAuthoring,onClose:()=>location.assign('/classes')});
      const toolbar=host.querySelector('.teaching-library-toolbar');
      toolbar?.prepend($('account-menu-host'));
      notify('');
    }
    libraryBrowser=browser;
    window.addEventListener('online',()=>{if(!authoring.session)void refreshWithReleaseCheck(browser.refresh);});
    window.addEventListener('focus',()=>{if(!authoring.session)void refreshWithReleaseCheck(browser.refresh);});
    return;
  }
  // Provide normal links so any of the libraries can be opened in a new tab.
  await mountResponseLibrary();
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
