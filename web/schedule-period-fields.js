import {DEFAULT_CLASS_WEEKS, DEFAULT_UNIT_WEEKS, inclusiveEndDate, wholeScheduleWeeks, scheduleDate, scheduleTimestamp, calendarDayDelta, shiftCalendarDays} from './schedule-dates.js';
import {lifecycleDate} from './schedule-summary.js';

const node=(tag,text)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;return el;};
export function periodDefaults({kind, start, end, timezone, deadlineTime, manual=false, creating=false}) {
  const startDate=scheduleDate(start,timezone), endDate=scheduleDate(end,timezone,true);
  const weeks=wholeScheduleWeeks(startDate,endDate);
  const exact=end==null||scheduleTimestamp(endDate,timezone,true,deadlineTime)===end;
  const mode=creating?'weeks':end==null?'none':(!manual&&exact&&weeks?'weeks':'stored');
  return {startDate,endDate,mode,weeks:weeks|| (kind==='unit'?DEFAULT_UNIT_WEEKS:DEFAULT_CLASS_WEEKS)};
}

// The stored mode never normalizes an exact timestamp into a calendar cutoff.
// An explicit switch to weeks replaces the end; moving a scheduled start keeps
// the whole-week duration, while a manual closure remains fixed.
export function createWeekDuration({kind,start,end,timezone,deadlineTime='00:00',manual=false,creating=false,startInput,getTimezone=()=>timezone,getDeadline=()=>deadlineTime,onChange=()=>{}}) {
  const initial=periodDefaults({kind,start,end,timezone,deadlineTime,manual,creating});
  const group=node('div'), mode=node('select'), duration=node('input'), label=node('label','Duration (weeks)'), modeLabel=node('label','End date options'), preview=node('p');
  group.className='shared-schedule-fields';preview.className='form-note';preview.setAttribute('role','status');
  for(const [value,text] of [['weeks','Whole weeks'],['none','No end / ongoing'],...(initial.mode==='stored'?[['stored',manual?'Keep stored manual cutoff':'Keep existing custom schedule']]:[])]){
    const option=node('option',text);option.value=value;mode.append(option);
  }
  mode.value=initial.mode;duration.type='number';duration.min='1';duration.max='521000';duration.step='1';duration.value=initial.weeks;duration.required=true;
  label.append(duration);modeLabel.append(mode);group.append(modeLabel,label,preview);
  let locked=false;
  const date=()=>mode.value==='weeks'?inclusiveEndDate(startInput.value,Number(duration.value)):mode.value==='none'?null:initial.endDate;
  function effective(){
    if(mode.value==='stored'){
      if(manual||!startInput.value||!initial.startDate)return end;
      const delta=calendarDayDelta(start,scheduleTimestamp(startInput.value,timezone),timezone);
      return shiftCalendarDays(end,delta,timezone);
    }
    return scheduleTimestamp(date(),getTimezone(),true,getDeadline());
  }
  function refresh(){
    label.hidden=mode.value!=='weeks';duration.disabled=locked||label.hidden;
    try{
      if(mode.value==='weeks'&&!duration.checkValidity())throw Error('Choose a positive whole number of weeks.');
      const value=effective();
      preview.textContent=mode.value==='none'?'No end date.':mode.value==='stored'?'Stored '+(manual?'manual cutoff':'custom end')+': '+lifecycleDate(value,timezone)+'. Switch to whole weeks to replace it.':'Inclusive end date: '+date()+' · '+lifecycleDate(value,getTimezone())+' ('+getTimezone()+').';
    }catch(error){preview.textContent=error.message;}
  }
  function change(){refresh();onChange();}
  mode.addEventListener('change',change);duration.addEventListener('input',change);startInput.addEventListener('input',refresh);
  refresh();
  return {group,mode,duration,initial,refresh,raw:date,effective,
    valid(){if(locked)return true;try{if(mode.value==='weeks'&&(!startInput.value||!duration.checkValidity()))return false;return effective()==null||Number.isFinite(effective());}catch{return false;}},
    changedEnd(){
      if(mode.value==='stored')return {};
      if(mode.value==='none')return initial.mode==='none'?{}:{end:null};
      if(initial.mode==='weeks'&&startInput.value===initial.startDate&&Number(duration.value)===initial.weeks)return {};
      return {end:date()};
    },
    setDisabled(value){locked=value;mode.disabled=value;refresh();}
  };
}

// Calendar-date creation (the wire contract has no duration field).
export function createPeriodForm({kind,start=null,end=null,timezone='UTC',deadlineTime='00:00',manual=false,creating=false,parentStart=null,parentEnd=null,allowInherited=false,onChange=()=>{}}){
  const group=node('div'),startLabel=node('label','Start date'),input=node('input');group.className='shared-schedule-fields';input.type='date';
  input.value=scheduleDate(start,timezone);startLabel.append(input);group.append(startLabel);
  let zone=timezone,deadline=deadlineTime;
  const period=createWeekDuration({kind,start,end,timezone,deadlineTime,manual,creating,startInput:input,getTimezone:()=>zone,getDeadline:()=>deadline,onChange});
  group.append(period.group);
  const begin={input,raw:()=>input.value||null,effective:()=>scheduleTimestamp(input.value,zone),valid:()=>{try{const a=scheduleTimestamp(input.value,zone);return (a==null||parentStart==null||a>=parentStart)&&(a==null||parentEnd==null||a<parentEnd);}catch{return false;}}};
  const finish={raw:period.raw,effective:period.effective,valid:()=>{try{const b=period.effective(),a=begin.effective();return period.valid()&&(b==null||a==null||b>a)&&(b==null||parentEnd==null||b<=parentEnd);}catch{return false;}}};
  input.addEventListener('input',onChange);
  return {group,begin,finish,period,refresh:period.refresh,setSettings(z,t){zone=z;deadline=t;period.refresh();},setDisabled(value){input.disabled=value;period.setDisabled(value);}};
}
