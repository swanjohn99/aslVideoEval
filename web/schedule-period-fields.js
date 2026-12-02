import {DEFAULT_CLASS_WEEKS, DEFAULT_UNIT_WEEKS, inclusiveEndDate, wholeScheduleWeeks, scheduleDate, scheduleTimestamp, calendarDayDelta, shiftCalendarDays} from './schedule-dates.js';
import {lifecycleDate} from './schedule-summary.js';

export const durationPresets = kind => kind==='class'?[13,14,15,16]:[1,2,3,4];
const node=(tag,text)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;return el;};
export function periodDefaults({kind, start, end, timezone, deadlineTime, manual=false, creating=false}) {
  const startDate=scheduleDate(start,timezone), endDate=scheduleDate(end,timezone,true);
  const weeks=wholeScheduleWeeks(startDate,endDate);
  const exact=end==null||scheduleTimestamp(endDate,timezone,true,deadlineTime)===end;
  const mode=creating?'weeks':end==null?'none':(!manual&&exact&&weeks?'weeks':'stored');
  return {startDate,endDate,mode,weeks:weeks|| (kind==='class'?DEFAULT_CLASS_WEEKS:kind==='unit'?DEFAULT_UNIT_WEEKS:1)};
}

// The stored mode never normalizes an exact timestamp into a calendar cutoff.
// An explicit switch to weeks replaces the end; moving a scheduled start keeps
// the whole-week duration, while a manual closure remains fixed.
export function createWeekDuration({kind,start,end,timezone,deadlineTime='00:00',manual=false,creating=false,startInput,getTimezone=()=>timezone,getDeadline=()=>deadlineTime,onChange=()=>{},endLabel='End date',noEndLabel='No end / ongoing'}) {
  const initial=periodDefaults({kind,start,end,timezone,deadlineTime,manual,creating});
  const group=node('div'), mode=node('select'), duration=node('input'), label=node('label','Duration (weeks)'), modeLabel=node('label','Date options'), preview=node('p');
  const presets=node('select'), presetsLabel=node('label','Typical duration'), endInput=node('input'), endField=node('label',endLabel);
  group.className='shared-schedule-fields';preview.className='form-note';preview.setAttribute('role','status');
  for(const [value,text] of [['weeks','Whole weeks'],['custom','Specific date'],['none',noEndLabel],...(initial.mode==='stored'?[['stored',manual?'Keep stored manual cutoff':'Keep existing custom schedule']]:[])]){
    const option=node('option',text);option.value=value;mode.append(option);
  }
  const options=durationPresets(kind);
  for(const value of options){const option=node('option',value+' week'+(value===1?'':'s'));option.value=String(value);presets.append(option);}
  const custom=node('option','Custom weeks');custom.value='custom';presets.append(custom);
  mode.value=initial.mode;duration.type='number';duration.min='1';duration.max='521000';duration.step='1';duration.value=initial.weeks;duration.required=true;
  endInput.type='date';endInput.value=initial.endDate;
  presetsLabel.append(presets);label.append(duration);modeLabel.append(mode);endField.append(endInput);group.append(modeLabel,presetsLabel,label,endField,preview);
  let locked=false,explicitDuration=false;
  const date=()=>mode.value==='weeks'?inclusiveEndDate(startInput.value,Number(duration.value)):mode.value==='none'?null:mode.value==='custom'?(endInput.value||null):initial.endDate;
  function effective(){
    if(mode.value==='stored'){
      if(manual||!startInput.value||!initial.startDate)return end;
      const delta=calendarDayDelta(start,scheduleTimestamp(startInput.value,timezone),timezone);
      return shiftCalendarDays(end,delta,timezone);
    }
    return scheduleTimestamp(date(),getTimezone(),true,getDeadline());
  }
  function refresh(){
    label.hidden=presetsLabel.hidden=mode.value!=='weeks';duration.disabled=locked||label.hidden;presets.disabled=locked||presetsLabel.hidden;
    endInput.disabled=locked;endInput.required=mode.value==='custom';
    presets.value=options.includes(Number(duration.value))?String(Number(duration.value)):'custom';
    try{
      if(mode.value==='weeks'&&!duration.checkValidity())throw Error('Choose a positive whole number of weeks.');
      if(mode.value==='weeks')endInput.value=startInput.value?date():'';
      else if(mode.value==='none')endInput.value='';
      else if(mode.value==='stored')endInput.value=scheduleDate(effective(),timezone,true);
      const value=effective();
      preview.textContent=mode.value==='none'?noEndLabel+'.':mode.value==='stored'?'Stored '+(manual?'manual cutoff':'custom date')+': '+lifecycleDate(value,timezone)+'. Edit the date to replace it.':endLabel+': '+(endInput.value||'Choose a date')+' · '+lifecycleDate(value,getTimezone())+' ('+getTimezone()+').';
    }catch(error){if(mode.value==='weeks')endInput.value='';preview.textContent=error.message;}
  }
  function change(){refresh();onChange();}
  mode.addEventListener('change',()=>{explicitDuration=true;change();});duration.addEventListener('input',()=>{explicitDuration=true;change();});
  presets.addEventListener('change',()=>{if(presets.value==='custom'){duration.focus();duration.select?.();return;}explicitDuration=true;duration.value=presets.value;change();});
  endInput.addEventListener('input',()=>{mode.value=endInput.value?'custom':'none';change();});
  startInput.addEventListener('input',change);
  refresh();
  return {group,mode,duration,endInput,initial,refresh,raw:date,effective,
    valid(){if(locked)return true;try{if(mode.value==='weeks'&&(!startInput.value||!duration.checkValidity()))return false;if(mode.value==='custom'&&!endInput.value)return false;const value=effective(),begin=scheduleTimestamp(startInput.value,getTimezone());return (value==null||Number.isFinite(value))&&(value==null||begin==null||value>begin);}catch{return false;}},
    changedEnd(){
      if(mode.value==='stored')return {};
      if(mode.value==='none')return initial.mode==='none'?{}:{end:null};
      if(initial.mode==='weeks'&&mode.value==='weeks'&&Number(duration.value)===initial.weeks&&(startInput.value===initial.startDate||kind==='assignment'&&!explicitDuration))return {};
      if(kind==='assignment'&&mode.value==='custom'&&endInput.value===initial.endDate&&startInput.value===initial.startDate)return {};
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
