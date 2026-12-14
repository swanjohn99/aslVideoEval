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
  const rosterHeading=$('[data-roster-heading]');
  const accessSummary=$('[data-access-summary]');
  const manageBtn=$('[data-manage-access]');
  const updateSummary=count=>{
    const total=Number.isSafeInteger(count)&&count>=0?count:0;
    accessSummary.textContent=`${total} student${total===1?'':'s'} enrolled`;
  };
  updateSummary(Number.isSafeInteger(options.memberCount)?options.memberCount:(Array.isArray(item.members)?item.members.length:0));
  if(manageBtn){
    manageBtn.disabled=typeof options.onOpenAccess!=='function';
    manageBtn.onclick=()=>options.onOpenAccess?.(state=>{
      if(Array.isArray(state?.members))updateSummary(state.members.length);
    });
  }
  return {
    element:root,
    rosterHeading,
    getTimezone:()=>zone.value,
    getDeadline:()=>deadline.value,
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
