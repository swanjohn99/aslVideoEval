import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {grantPlans} from './grant-plans.js';
import {bindStudioLink} from './studio-tab.js';
const form=document.querySelector('#grant-form'),grid=document.querySelector('#plan-grid'),error=document.querySelector('#error');
for(const p of grantPlans){
 const label=document.createElement('label');label.className='plan';
 label.innerHTML='<input type="radio" name="plan_id" required><b></b><strong></strong><span></span><span></span><span></span>';
 const [radio,name,price,students,storage,retention]=label.children;
 radio.value=p.id;name.textContent=p.name;price.textContent='$'+p.price+'/mo';students.textContent='Up to '+p.students+' active students';storage.textContent=p.gb+' GB shared storage';retention.textContent=p.days+' days video retention';grid.append(label);
}
let accountId=null;
let teacherMode=false;
const reportStudioStatus=message=>{if(error)error.textContent=message||'';};
const account=mountAccountMenu(document.querySelector('#account-menu-host'),{onStatus:reportStudioStatus,getAccountId:()=>accountId});
bindStudioLink(document.querySelector('.portal-topbar a[href="/studio"]'),{preserveTarget:true,allowSameTabFallback:false,getAccountId:()=>accountId,onStatus:reportStudioStatus});
bindStudioLink(document.querySelector('.portal-topbar a.brand'),{getUrl:()=>teacherMode?'/studio?view=teaching':'/studio',preserveTarget:true,allowSameTabFallback:false,getAccountId:()=>accountId,onStatus:reportStudioStatus});
const signIn=()=>location.replace('/login?next='+encodeURIComponent('/grant'+location.search+location.hash));
const classId=new URLSearchParams(location.search).get('class_id');
async function load(){
 try{
  const {user}=await getAccountStatus();
  if(!user){signIn();return;}
  if(user.onboarding_pending){location.replace('/welcome');return;}
  accountId=user.id||null;
  const teacher=user.studio_view==='teaching';
  teacherMode=teacher;
  account.setUser(user,{teacher});
  document.querySelector('#grant-classes').hidden=!teacher;
  if(!classId)return;
  const r=await fetch('/api/grant?'+new URLSearchParams({class_id:classId}),{credentials:'same-origin',cache:'no-store'});
  if(r.status===401){signIn();return;}
  const data=await r.json();
  if(!r.ok)throw Error(data.error||'Unable to load class.');
  if(!data.class_id||data.class_id!==classId)throw Error('Unable to verify the selected class.');
  document.querySelector('#grant-class-name').textContent=data.class_name;
  const classIdDisplay=document.querySelector('#grant-class-id');
  classIdDisplay.textContent='Class ID: '+data.class_id;classIdDisplay.hidden=false;
  // Future approval submission reads this verified class ID from FormData(form).
  // The eventual server-side mutation must recheck ownership and publication.
  const applicationClass=form.elements.class_id;
  applicationClass.value=data.class_id;applicationClass.disabled=false;
  document.querySelector('#grant-context-note').textContent='This grant application is for this class only.';
  document.querySelector('#application').hidden=false;
 }catch(e){error.textContent=e.message;}
}
// Submission will be wired to the CRM workflow later. Never send an account-only application.
form.addEventListener('submit',event=>event.preventDefault());
load();
