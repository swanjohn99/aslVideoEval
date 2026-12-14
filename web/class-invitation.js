import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {bindStudioLink,openStudioTab} from './studio-tab.js';
const $=id=>document.getElementById(id);
const code=new URLSearchParams(location.search).get('code')||'';
const invitation='/invite?'+new URLSearchParams({code});
const endpoint='/api/class-invitations/'+encodeURIComponent(code);
const form=$('coupon-form'),button=$('join'),message=$('message'),card=$('card-option');
let accountId=null;
function status(text){message.textContent=text;}
const menu=mountAccountMenu($('account-menu-host'),{onStatus:text=>status(text),getAccountId:()=>accountId});
const destination=id=>'/studio?'+new URLSearchParams({view:'participating',class:id,tab:'assignments'});
bindStudioLink($('open-class'),{allowSameTabFallback:true,getAccountId:()=>accountId,onStatus:text=>status(text)});
bindStudioLink(document.querySelector('.invite-back'),{preserveTarget:true,allowSameTabFallback:true,getAccountId:()=>accountId,onStatus:text=>status(text)});
function show(result,{joined=false}={}){
  $('class-name').textContent=result.class_name||'Class invitation';
  form.hidden=card.hidden=true;
  $('open-class').hidden=true;
  if(result.state==='member'){
    $('open-class').href=destination(result.class_id);
    $('open-class').hidden=false;
    if(joined){status('You joined '+result.class_name+'.');$('open-class').focus();}
    else void openStudioTab(destination(result.class_id),{accountId,allowSameTabFallback:true,onStatus:text=>status(text)});
  }else if(result.state==='enroll'){
    status('Use your coupon to join this class.');
    form.hidden=card.hidden=false;
  }else if(result.state==='draft')status('This class is not open yet. Try this same invitation after your teacher publishes it.');
  else if(result.state==='removed')status('You cannot rejoin this class with this invitation. Contact your teacher.');
  else if(result.state==='owner')status('You are the creator of this class. Open it in Teacher mode.');
  else status('This class invitation is unavailable.');
}
async function request(body){
  const response=await fetch(endpoint,{credentials:'same-origin',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  if(response.status===401){location.replace('/login?'+new URLSearchParams({next:invitation}));return null;}
  const result=await response.json();
  if(!response.ok)throw new Error(result.error?.message||result.error||'Class enrollment is unavailable.');
  return result;
}
form.addEventListener('submit',async event=>{
  event.preventDefault();if(button.disabled)return;
  button.disabled=true;status('');
  try{const result=await request({coupon:$('coupon').value.trim()});if(result)show(result,{joined:true});}
  catch(error){status(error.message);}
  finally{button.disabled=false;}
});
try{
  const {user}=await getAccountStatus();
  if(!user)location.replace('/login?'+new URLSearchParams({next:invitation}));
  else if(user.onboarding_pending)location.replace('/welcome?'+new URLSearchParams({next:invitation}));
  else{
    accountId=user.id||null;
    menu.setUser(user,{teacher:user.studio_view==='teaching',allowModeSwitch:false});
    if(!/^[0-9a-f]{32}$/.test(code))status('This class invitation is unavailable.');
    else{const result=await request();if(result)show(result);}
  }
}catch(error){status(error.message||'Class enrollment is unavailable.');}
