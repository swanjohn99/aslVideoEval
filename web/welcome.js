import {getAccountStatus} from './submission-settings.js';
import {accountIdentity,mountAccountMenu,persistAccountMode} from './account-menu.js';
const form=document.querySelector('#welcome-form'),button=document.querySelector('#continue'),error=document.querySelector('#error');
const menu=mountAccountMenu(document.querySelector('#account-menu-host'));
let ready=false;
form.addEventListener('change',()=>{
  const view=new FormData(form).get('view');
  button.disabled=!ready||!view;
  button.textContent=view==='teaching'?'Continue as teacher':'Continue as student';
  document.querySelector('#example-action').textContent=view==='teaching'?'Switch to Student mode':'Switch to Teacher mode';
});
form.addEventListener('submit',async event=>{
  event.preventDefault();if(button.disabled)return;
  button.disabled=true;error.textContent='';
  try{await persistAccountMode(new FormData(form).get('view'));}
  catch(e){error.textContent=e.message;button.disabled=false;}
});
try{
  const {user}=await getAccountStatus();
  if(!user)location.replace('/login');
  else if(!user.onboarding_pending)location.replace('/studio');
  else{ready=true;document.querySelector('#example-initials').textContent=accountIdentity(user).initials;menu.setUser(user,{teacher:false,allowModeSwitch:false});form.dispatchEvent(new Event('change'));}
}catch(e){error.textContent=e.message;}
