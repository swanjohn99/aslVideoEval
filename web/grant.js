import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {grantPlans} from './grant-plans.js';
const form=document.querySelector('#grant-form'),grid=document.querySelector('#plan-grid'),error=document.querySelector('#error'),submit=document.querySelector('#submit');
for(const p of grantPlans){
 const label=document.createElement('label');label.className='plan';
 label.innerHTML='<input type="radio" name="plan_id" required><b></b><strong></strong><span></span><span></span><span></span>';
 const [radio,name,price,students,storage,retention]=label.children;
 radio.value=p.id;name.textContent=p.name;price.textContent='$'+p.price+'/mo';students.textContent='Up to '+p.students+' active students';storage.textContent=p.gb+' GB shared storage';retention.textContent=p.days+' days video retention';grid.append(label);
}
function show(application){
 document.querySelector('#application').hidden=true;
 document.querySelector('#confirmation').hidden=false;
 document.querySelector('#status-title').textContent=application.status==='pending'?'Application received':'Application status: '+application.status;
 document.querySelector('#status-message').textContent=application.status==='pending'?'Your grant is being considered. Once approved and your subscription is active, students will get access to covered classes for free; only the teacher pays.':'Your application status is '+application.status+'.';
}
const account=mountAccountMenu(document.querySelector('#account-menu-host'));
const signIn=()=>location.replace('/login?next='+encodeURIComponent('/grant'+location.search+location.hash));
async function load(){
 try{const {user}=await getAccountStatus();if(!user){signIn();return;}if(user.onboarding_pending){location.replace('/welcome');return;}const teacher=user.studio_view==='teaching';account.setUser(user,{teacher});document.querySelector('#grant-classes').hidden=!teacher;const r=await fetch('/api/grant',{credentials:'same-origin',cache:'no-store'});if(r.status===401){signIn();return;}if(!r.ok)throw Error('Unable to load application. Please refresh.');const data=await r.json();if(data.application)show(data.application);else submit.disabled=false;}catch(e){error.textContent=e.message;}
}
form.addEventListener('submit',async e=>{
 e.preventDefault();error.textContent='';submit.disabled=true;
 const data=Object.fromEntries(new FormData(form));data.agree=form.elements.agree.checked;
 try{const r=await fetch('/api/grant',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(r.status===401){signIn();return;}const result=await r.json();if(!r.ok)throw Error(typeof result.error==='string'?result.error:'Unable to submit. Please try again.');show(result.application);}catch(e){error.textContent=e.message;submit.disabled=false;}
});load();
