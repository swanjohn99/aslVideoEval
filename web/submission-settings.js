import {submissionDeadlineLabel} from './schedule-dates.js';
async function jsonRequest(path,options={}){
  const response=await fetch(path,{credentials:'same-origin',cache:'no-store',...options,headers:{'Content-Type':'application/json',...options.headers}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'Could not load submission settings.');
  return data;
}
// Only newly created accounts can initialize from a device.
export async function getAccountStatus(){
  const status=await jsonRequest('/api/auth/status');
  if(status.user?.submission_defaults_pending){
    try{
      const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      const result=await jsonRequest('/api/auth/submission-defaults',{method:'POST',body:JSON.stringify({schedule_timezone:timezone})});
      status.user={...status.user,...result};
    }catch(error){console.warn('Initial submission defaults could not be saved:',error.message);}
  }
  return status;
}
// Read the account defaults at each class creation, not from a cached workspace.
export async function getNewClassSubmissionDefaults(){
  const {user}=await getAccountStatus();
  // Classes is also a public synthetic test workspace. Anonymous visitors
  // have no account defaults; retain the model's synthetic defaults for them.
  if(!user)return {};
  if(!user.default_schedule_timezone||!user.default_submission_deadline_time)
    throw new Error('Set your default submission timezone and deadline in Account options before creating a class.');
  return {timezone:user.default_schedule_timezone,deadline_time:user.default_submission_deadline_time};
}
export function defaultSubmissionLabel(user){
  return user?.default_schedule_timezone&&user?.default_submission_deadline_time
    ? submissionDeadlineLabel(user.default_submission_deadline_time,user.default_schedule_timezone)
    : 'Set submission deadline';
}
export async function saveSubmissionDefaults(timezone,deadline){
  return jsonRequest('/api/auth/submission-defaults',{method:'PUT',body:JSON.stringify({schedule_timezone:timezone,submission_deadline_time:deadline})});
}
export function openSubmissionSettingsDialog({timezone='',deadline='',universal=false,onSave}){
  if(document.querySelector('.shared-submission-settings[open]'))return;
  const dialog=document.createElement('dialog');
  dialog.className='shared-submission-settings';
  dialog.setAttribute('aria-label',universal?'Default submission settings':'Submission settings');
  dialog.innerHTML=`<form>
    <h2>${universal?'Default submission settings':'Submission settings'}</h2>
    <label>${universal?'Default class timezone':'Class timezone'}<select required name="timezone"><option value="">Select timezone</option></select></label>
    <label>Submission deadline time<input name="deadline" type="time" step="60" required></label>
    <p class="submission-settings-note">${universal?'Defaults for new classes. Existing class settings and scheduled deadlines do not change.':'Midnight means the end of the selected date. Changing these settings preserves calendar dates and updates availability times.'}</p>
    <p class="submission-settings-error" role="alert"></p>
    <div class="submission-settings-actions"><button type="button">Cancel</button><button type="submit">Save</button></div>
  </form>`;
  const form=dialog.querySelector('form'),zone=form.elements.timezone,time=form.elements.deadline;
  const [cancel,save]=form.querySelectorAll('button'),note=dialog.querySelector('[role=alert]');
  const zones=[...new Set(['UTC','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Phoenix','Pacific/Honolulu','Asia/Kolkata',...(Intl.supportedValuesOf?.('timeZone')||[]),...(timezone?[timezone]:[])])].sort();
  zone.replaceChildren(new Option('Select timezone',''),...zones.map(value=>new Option(value.replaceAll('_',' '),value)));
  zone.value=timezone;time.value=deadline;
  const changed=()=>zone.value!==timezone||time.value!==deadline;
  const beforeUnload=event=>{
    if(!dialog.open||(!save.disabled&&!changed()))return;
    event.preventDefault();
    event.returnValue='';
  };
  const dismiss=()=>{
    if(save.disabled){note.textContent='Saving settings… Please wait before closing.';return;}
    if(changed()&&!confirm('Discard unsaved submission settings?'))return;
    dialog.close();
  };
  cancel.onclick=dismiss;
  // Handle Escape before a native cancel can re-enter the discard prompt.
  dialog.onkeydown=event=>{
    if(event.key!=='Escape'||event.defaultPrevented)return;
    event.preventDefault();
    if(!event.repeat)dismiss();
  };
  dialog.oncancel=event=>{event.preventDefault();dismiss();};
  dialog.addEventListener('close',()=>{
    globalThis.removeEventListener?.('beforeunload',beforeUnload);
    dialog.remove();
  },{once:true});
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled||!zone.value||!time.value)return;
    save.disabled=cancel.disabled=true;zone.disabled=time.disabled=true;note.textContent='Saving settings… Please wait before closing.';
    try{await onSave(zone.value,time.value);dialog.close();}
    catch(error){note.textContent=error.message;}
    finally{save.disabled=cancel.disabled=false;zone.disabled=time.disabled=false;}
  };
  document.body.append(dialog);dialog.showModal();
  globalThis.addEventListener?.('beforeunload',beforeUnload);
}
