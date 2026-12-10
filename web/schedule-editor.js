import {scheduleDate, scheduleTimestamp, calendarDayDelta, normalizeScheduleTimezone, normalizeDeadlineTime} from './schedule-dates.js';
import {lifecycleDate,scheduledEndLabel} from './schedule-summary.js';
import {scheduledFinalSubmission} from '../shared/classes-data/scheduling.js';
import {createSliderPeriod} from './schedule-period-fields.js';

const node=(tag,text)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;return el;};

export function createScheduleEditor({item, timezone, deadlineTime=item.submission_deadline_time||'00:00', descendants=[], beforePreview=null}) {
  const element=document.createDocumentFragment(), fields=new Map(), original=new Map();
  let disabled=false, period=null;
  function field(key,text,value,type='date',attach=true){
    const label=node('label',text),input=node('input');input.type=type;input.value=value;
    if(type==='number'){input.min='0';input.step='1';input.required=true;}
    if(attach){label.append(input);element.append(label);}fields.set(key,input);original.set(key,input.value);return input;
  }
  const preview=node('div');preview.setAttribute('role','status');
  element.append(node('p',timezone+'. Empty start means no explicit start. Scheduling does not publish.'));
  const useSlider=['class','unit','assignment'].includes(item.kind);
  const start=field('start','Start date',scheduleDate(item.starts_at,timezone),'date',!useSlider);
  const getTimezone=()=>fields.get('timezone')?.value||timezone;
  const getDeadline=()=>fields.get('deadline_time')?.value||deadlineTime;
  if(item.kind==='assignment'){
    period=createSliderPeriod({kind:item.kind,start:item.starts_at,end:item.ends_at,timezone,deadlineTime,startInput:start,getTimezone,getDeadline,onChange:()=>updatePreview(),endLabel:'Due date'});
    element.append(period.group);
    field('grace_days','Grace period (calendar days)',item.grace_days??0,'number');
    element.append(node('p','Final submission date is due date plus grace. A deliberate manual closure stays fixed.'));
  }else if(['class','unit'].includes(item.kind)){
    period=createSliderPeriod({kind:item.kind,start:item.starts_at,end:item.ends_at,timezone,deadlineTime,manual:item.end_origin==='manual_close',startInput:start,getTimezone,getDeadline,onChange:()=>updatePreview()});
    element.append(period.group);
  }else field('end','End date (blank = no end)',scheduleDate(item.ends_at,timezone,true));
  if(item.kind==='class'){
    const group=node('div');group.className='class-submission-inline';
    const time=field('deadline_time','Submission at',deadlineTime,'time',false);
    time.setAttribute('aria-label','Submission deadline time');
    const zone=node('select');zone.setAttribute('aria-label','Submission timezone');
    const common=[['America/New_York','Eastern (EST/EDT)'],['America/Chicago','Central'],['America/Denver','Mountain'],['America/Los_Angeles','Pacific'],['Europe/London','United Kingdom'],['Asia/Kolkata','India Standard Time'],['UTC','UTC']];
    const choices=new Map(common);
    for(const value of [timezone,...(Intl.supportedValuesOf?.('timeZone')||[])])if(!choices.has(value))choices.set(value,value);
    for(const [value,label] of choices){const option=node('option',label);option.value=value;zone.append(option);}
    zone.value=timezone;fields.set('timezone',zone);original.set('timezone',zone.value);
    const label=node('label','Submission at');label.append(time);group.append(label,zone);element.append(group);
  }
  function changedPatch(currentItem=item){
    const patch={};
    for(const [key,input] of fields)if(input.value!==original.get(key)||!currentItem.submission_settings_configured&&['timezone','deadline_time'].includes(key))patch[key]=key==='grace_days'?Number(input.value):input.value||null;
    const periodPatch=period?.changedEnd()||{};
    Object.assign(patch,periodPatch);
    return patch;
  }
  function updatePreview(){
    preview.replaceChildren();period?.refresh();
    try{
      const zone=normalizeScheduleTimezone(getTimezone()), deadline=normalizeDeadlineTime(getDeadline());
      const patch=changedPatch(), next=scheduleTimestamp(start.value,timezone);
      const delta=item.starts_at!=null&&next!=null?calendarDayDelta(item.starts_at,next,timezone):0;
      if(delta)preview.append(node('p','Start date changes by '+delta+' calendar days. End and descendant dates stay unchanged.'));
      if(item.kind==='assignment'){
        const dueChanged=Object.hasOwn(patch,'end'),graceChanged=Object.hasOwn(patch,'grace_days');
        const due=dueChanged?scheduleTimestamp(patch.end,zone,true,deadline):item.ends_at;
        const grace=Number(fields.get('grace_days').value);
        const stored=item.closes_at??null, manual=item.close_origin==='manual_close';
        const proposed=manual?stored:dueChanged||graceChanged?scheduledFinalSubmission(due,grace,zone):stored;
        preview.append(node('p','Academic due: '+scheduledEndLabel(due,zone,'No due date')+' · Grace: '+grace+' calendar days.'));
        preview.append(node('p','Submission closes (stored'+(manual?' manual cutoff':'')+'): '+lifecycleDate(stored,timezone,'No cutoff')));
        if(proposed!==stored||dueChanged||graceChanged)preview.append(node('p','Proposed submission closes: '+(manual?lifecycleDate(proposed,zone,'No cutoff'):scheduledEndLabel(proposed,zone,'No cutoff'))+(manual?' (manual cutoff preserved)':'')+'.'));
      }
    }catch(error){preview.append(node('p',error.message));}
  }
  for(const [key,input] of fields)if(key!=='start'||!period)input.addEventListener('input',updatePreview);
  updatePreview();if(beforePreview)element.append(beforePreview);element.append(preview);
  return {element,validate(){
    if(disabled)return true;
    try{normalizeScheduleTimezone(getTimezone());normalizeDeadlineTime(getDeadline());scheduleTimestamp(start.value,getTimezone());return [...fields.values()].every(input=>input.checkValidity())&&(!period||period.valid());}catch{return false;}
  },changedPatch,setDisabled(value){disabled=value;for(const input of fields.values())input.disabled=value;period?.setDisabled(value);}};
}
