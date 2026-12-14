import {el,cloneHtmlTemplate} from './controls.js';
export function createClassSettingsSection(item,options={}){
  const root=cloneHtmlTemplate('classes-class-settings-template'),$=selector=>root.querySelector(selector);
  const deadline=$('[data-deadline]'),zone=$('[data-zone]');
  deadline.value=item.deadline_time;
  if(!Array.from(zone.options).some(option=>option.value===item.timezone)){
    const option=el('option','',item.timezone);option.value=item.timezone;zone.append(option);
  }
  zone.value=item.timezone;
  const videoComments=$('[data-video-comments]'),textComments=$('[data-text-comments]');
  videoComments.checked=item.allow_video_comments!==false;
  textComments.checked=item.allow_text_comments!==false;
  const contentExport=$('[data-content-export]'),exportAck=$('[data-export-ack]');
  contentExport.checked=item.allow_content_export===true;
  const acknowledgment=exportAck.closest('label');
  const syncExportAck=()=>{acknowledgment.hidden=!contentExport.checked||item.allow_content_export===true;if(!contentExport.checked)exportAck.checked=false;};
  contentExport.addEventListener('change',syncExportAck);syncExportAck();
  const retention=$('[data-retention]');retention.value=String(item.video_retention_days??60);
  const rosterHeading=$('[data-roster-heading]'),rosterCount=$('.class-settings-roster-head strong'),rosterList=$('.class-settings-roster-list');
  const initialCount=Number.isSafeInteger(options.memberCount)?options.memberCount:0;
  rosterCount.textContent=`${initialCount} student${initialCount===1?'':'s'} have access`;
  const removeIds=new Set();
  function renderRoster(members){
    rosterList.replaceChildren();
    rosterCount.textContent=`${members.length} student${members.length===1?'':'s'} have access`;
    if(!members.length){rosterList.append(el('p','empty-card','No students have access yet.'));return;}
    for(const member of members){
      const row=cloneHtmlTemplate('classes-roster-member-template');
      const toggle=row.querySelector('button');toggle.onclick=()=>{
        if(removeIds.has(member.id))removeIds.delete(member.id);
        else removeIds.add(member.id);
        updateRemoval();
      };
      function updateRemoval(){
        const selected=removeIds.has(member.id);
        row.classList.toggle('selected-for-removal',selected);
        toggle.textContent=selected?'Undo':'Remove';
        toggle.setAttribute('aria-label',(selected?'Keep access for ':'Remove access for ')+member.email);
      }
      row.querySelector('strong').textContent=member.email;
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
