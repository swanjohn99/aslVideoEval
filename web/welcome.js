import {getAccountStatus} from './submission-settings.js';
import {accountIdentity,mountAccountMenu,persistAccountMode} from './account-menu.js';
const form=document.querySelector('#welcome-form'),button=document.querySelector('#continue'),error=document.querySelector('#error');
const menu=mountAccountMenu(document.querySelector('#account-menu-host'));
let ready=false;
// Reconstruct only the invitation destination, never an arbitrary redirect.
let destination='/studio';
try{const next=new URL(new URLSearchParams(location.search).get('next')||'/studio',location.origin);if(next.origin===location.origin&&next.pathname==='/invite')destination='/invite?'+new URLSearchParams({code:next.searchParams.get('code')||''});}catch{}
form.addEventListener('change',()=>{
  const view=new FormData(form).get('view');
  button.disabled=!ready||!view;
  button.textContent=view==='teaching'?'Continue as teacher':view==='participating'?'Continue as student':'Select a role to continue';
  document.querySelector('#example-action').textContent=view==='teaching'?'Switch to Student mode':'Switch to Teacher mode';
});
form.addEventListener('submit',async event=>{
  event.preventDefault();if(button.disabled)return;
  button.disabled=true;error.textContent='';
  try{await persistAccountMode(new FormData(form).get('view'),{destination});}
  catch(e){error.textContent=e.message;button.disabled=false;}
});
try{
  const {user}=await getAccountStatus();
  if(!user)location.replace(destination==='/studio'?'/login':'/login?'+new URLSearchParams({next:destination}));
  else if(!user.onboarding_pending)location.replace(destination);
  else{ready=true;document.querySelector('#example-initials').textContent=accountIdentity(user).initials;menu.setUser(user,{teacher:false,allowModeSwitch:false});form.dispatchEvent(new Event('change'));}
}catch(e){error.textContent=e.message;}
