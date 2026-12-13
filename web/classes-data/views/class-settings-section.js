import {el,field,button,section} from './controls.js';
const zones=[['America/New_York','Eastern Time'],['America/Chicago','Central Time'],['America/Denver','Mountain Time'],['America/Los_Angeles','Pacific Time'],['Europe/London','United Kingdom'],['Asia/Kolkata','India Standard Time'],['UTC','UTC']];
export function createClassSettingsSection(item,options={}){
  const root=section('class-settings','Class settings'),pair=el('div','class-settings-pair class-submission-inline');
  const deadline=el('input');deadline.type='time';deadline.required=true;deadline.value=item.deadline_time;
  const zone=el('select');zone.required=true;
  for(const [value,label] of [...zones,...(zones.some(([value])=>value===item.timezone)?[]:[[item.timezone,item.timezone]])]){
    const option=el('option','',label);option.value=value;zone.append(option);
  }
  zone.value=item.timezone;
  pair.append(field('Submission at',deadline),field('Timezone',zone));root.append(pair);
  root.append(el('p','form-note','The class timezone and deadline apply to students regardless of their location. Existing dates are reconciled by the workspace when saved.'));
  const videoComments=el('input');videoComments.type='checkbox';videoComments.checked=item.allow_video_comments!==false;
  const textComments=el('input');textComments.type='checkbox';textComments.checked=item.allow_text_comments!==false;
  const commentOption=(input,title)=>{const label=el('label','class-settings-comment-option');label.style.cssText='display:flex;align-items:center;gap:8px';input.style.width='auto';label.append(input,el('span','',title));return label;};
  root.append(el('h3','','Student comments'),commentOption(videoComments,'Allow video comments'),commentOption(textComments,'Allow text comments'),el('p','form-note','Applies to discussion comments, not assignment submissions or teacher feedback.'));
  const contentExport=el('input');contentExport.type='checkbox';contentExport.checked=item.allow_content_export===true;
  const exportAck=el('input');exportAck.type='checkbox';
  const acknowledgment=commentOption(exportAck,'I confirm I have the rights, permissions and institutional authorization to allow permanent copies.');
  const exportNotice=el('p','form-note','Students may retain authorized instructional copies after leaving the class. Turning this off prevents new exports but cannot recall completed copies. Student-owned work and returned personal feedback are separate. Instructional content export also requires service-side enablement.');
  const syncExportAck=()=>{acknowledgment.hidden=!contentExport.checked||item.allow_content_export===true;if(!contentExport.checked)exportAck.checked=false;};
  contentExport.addEventListener('change',syncExportAck);syncExportAck();
  const retention=el('select');
  for(const days of [60,90,180,365,730]){const option=el('option','',`${days} days`);option.value=String(days);retention.append(option);}
  retention.value=String(item.video_retention_days??60);
  const rosterHeading=el('h3','','Student access');rosterHeading.tabIndex=-1;
  const rosterNote=el('p','form-note','Students join using the invitation link in the class menu. Removing a student blocks rejoining with that link and preserves past submissions.');
  const rosterHead=el('div','class-settings-roster-head');
  const initialCount=Number.isSafeInteger(options.memberCount)?options.memberCount:0;
  const rosterCount=el('strong','',`${initialCount} student${initialCount===1?'':'s'} have access`);
  rosterHead.append(rosterCount,el('span','','Select students to remove when you save.'));
  const rosterList=el('div','class-settings-roster-list');
  const removeIds=new Set();
  function renderRoster(members){
    rosterList.replaceChildren();
    rosterCount.textContent=`${members.length} student${members.length===1?'':'s'} have access`;
    if(!members.length){rosterList.append(el('p','empty-card','No students have access yet.'));return;}
    for(const member of members){
      const row=el('div','class-settings-member');
      const toggle=button('Remove',()=>{
        if(removeIds.has(member.id))removeIds.delete(member.id);
        else removeIds.add(member.id);
        updateRemoval();
      },'quiet');
      function updateRemoval(){
        const selected=removeIds.has(member.id);
        row.classList.toggle('selected-for-removal',selected);
        toggle.textContent=selected?'Undo':'Remove';
        toggle.setAttribute('aria-label',(selected?'Keep access for ':'Remove access for ')+member.email);
      }
      const identity=el('span','class-settings-member-identity');
      identity.append(el('strong','',member.email),el('small','','Accepted invitation'));
      row.append(identity,toggle);
      updateRemoval();
      rosterList.append(row);
    }
  }
  if(options.loadMembers){
    if(options.saved===false){
      rosterList.append(el('p','empty-card','Save this class before managing student access.'));
    }else if(globalThis.navigator?.onLine===false){
      rosterList.append(el('p','empty-card','Go online to view and manage student access.'));
    }else{
      rosterList.append(el('p','form-note','Loading students…'));
      Promise.resolve().then(()=>options.loadMembers()).then(
        members=>renderRoster(Array.isArray(members)?members:[]),
        err=>{rosterList.replaceChildren(el('p','form-note',err?.message||'Could not load students.'));}
      );
    }
  }else{
    renderRoster(Array.isArray(item.members)?item.members:[]);
  }
  root.append(rosterHeading,rosterNote,rosterHead,rosterList);
  root.append(el('hr','class-settings-policy-divider'),el('h3','','Content downloads'),commentOption(contentExport,'Allow students to save instructional content'),exportNotice,acknowledgment);
  root.append(el('hr','class-settings-policy-divider'),field('Student video retention',retention));
  return {
    element:root,
    rosterHeading,
    getTimezone:()=>zone.value,
    getDeadline:()=>deadline.value,
    selectedRemovalIds:()=>[...removeIds],
    changedPatch(){
      const patch={};
      if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(deadline.value))throw Error('Choose a valid submission time.');
      new Intl.DateTimeFormat('en-US',{timeZone:zone.value});
      if(zone.value!==item.timezone)patch.timezone=zone.value;
      if(deadline.value!==item.deadline_time)patch.deadline_time=deadline.value;
      if(videoComments.checked!==(item.allow_video_comments!==false))patch.allow_video_comments=videoComments.checked;
      if(textComments.checked!==(item.allow_text_comments!==false))patch.allow_text_comments=textComments.checked;
      if(Number(retention.value)!==(item.video_retention_days??60))patch.video_retention_days=Number(retention.value);
      if(contentExport.checked!==(item.allow_content_export===true)){
        if(contentExport.checked&&!exportAck.checked)throw Error('Confirm your rights and authorization before allowing permanent instructional copies.');
        patch.allow_content_export=contentExport.checked;
      }
      return patch;
    }
  };
}
