import {mountClassLibrary} from './class-library-ui.js';
import {createUnitLibrary} from './unit-library.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-extra-options';
import {CloudflareStorage} from './cloudflare-storage.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {libraryType,libraryUrl} from './library-route.js';
import {createStandaloneResponseRequest} from './response-library-adapter.js';

const type=libraryType(location.search);
const storage=new CloudflareStorage();
storage.view='teaching';
const $=id=>document.getElementById(id);
const account=mountAccountMenu($('account-menu-host'));
function notify(message,error=false){
  const status=$('message');status.textContent=message;status.classList.toggle('error',error);
  status.hidden=!message;
}
const request=async (path,options={})=>storage.request(path,{
  ...options,headers:{'Content-Type':'application/json',...(options.headers||{})}
});
async function boot(){
  const status=await getAccountStatus();
  if(!status.user){location.replace('/login?next='+encodeURIComponent(libraryUrl(type)));return;}
  storage.setUser(status.user);
  account.setUser(status.user,{teacher:true});
  if(type==='class'){
    document.title='Class Library · ClipResponse';
    const host=$('teaching-library-host');
    mountClassLibrary(host,{onClose:()=>location.assign('/classes')});
    host.querySelector('.teaching-library-toolbar').prepend($('account-menu-host'));
    notify('');return;
  }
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
    onClose:({selectingEntry})=>{if(!selectingEntry)location.assign(response?'/studio?view=teaching':'/classes');}
  });
  library.setUser();
  library.open(type,{navigate:false});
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
void runGuardedLifecycleApp({initialize:boot,pathname:'/library'})
  .catch(error=>notify('Unable to open Library: '+error.message,true));
