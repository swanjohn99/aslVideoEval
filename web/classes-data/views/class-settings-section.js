import {el,field,section} from './controls.js';
const zones=[['America/New_York','Eastern Time'],['America/Chicago','Central Time'],['America/Denver','Mountain Time'],['America/Los_Angeles','Pacific Time'],['Europe/London','United Kingdom'],['Asia/Kolkata','India Standard Time'],['UTC','UTC']];
export function createClassSettingsSection(item){
  const root=section('class-settings','Class settings'),pair=el('div','class-settings-pair class-submission-inline');
  const deadline=el('input');deadline.type='time';deadline.required=true;deadline.value=item.deadline_time;
  const zone=el('select');zone.required=true;
  for(const [value,label] of [...zones,...(zones.some(([value])=>value===item.timezone)?[]:[[item.timezone,item.timezone]])]){
    const option=el('option','',label);option.value=value;zone.append(option);
  }
  zone.value=item.timezone;
  pair.append(field('Submission at',deadline),field('Timezone',zone));root.append(pair);
  root.append(el('p','form-note','The class timezone and deadline apply to students regardless of their location. Existing dates are reconciled by the workspace when saved.'));
  const retention=el('select');retention.disabled=true;
  const unavailable=el('option','','Not connected in Classes 2');retention.append(unavailable);
  root.append(field('Student video retention',retention),el('h3','','Student access'),el('p','form-note','Roster and invitation management are not connected to this isolated workspace. Class tags can be edited from the class outline.'));
  return {element:root,getTimezone:()=>zone.value,getDeadline:()=>deadline.value,changedPatch(){
    const patch={};
    if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(deadline.value))throw Error('Choose a valid submission time.');
    new Intl.DateTimeFormat('en-US',{timeZone:zone.value});
    if(zone.value!==item.timezone)patch.timezone=zone.value;
    if(deadline.value!==item.deadline_time)patch.deadline_time=deadline.value;
    return patch;
  }};
}
