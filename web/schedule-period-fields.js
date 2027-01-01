import {latestClassEnd, DEFAULT_CLASS_WEEKS, DEFAULT_UNIT_WEEKS, inclusiveEndDate, wholeScheduleWeeks, scheduleDate, scheduleTimestamp, calendarStartWithinEnd} from './schedule-dates.js';
import {lifecycleDate} from './schedule-summary.js';
import {cloneHtmlTemplate} from './classes-data/views/controls.js';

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
// An explicit duration selection replaces the end; editing a start preserves it.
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
      return end;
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
  startInput.addEventListener('input',()=>{if(!creating&&mode.value==='weeks'&&endInput.value){if(!explicitDuration&&endInput.value===initial.endDate){const option=node('option','Keep existing schedule');option.value='stored';if(!Array.from(mode.options).some(o=>o.value==='stored'))mode.append(option);mode.value='stored';}else mode.value='custom';}change();});
  refresh();
  return {group,mode,duration,endInput,initial,refresh,raw:date,effective,
    valid(){if(locked)return true;try{if(mode.value==='weeks'&&(!startInput.value||!duration.checkValidity()))return false;if(mode.value==='custom'&&!endInput.value)return false;const value=effective(),begin=scheduleTimestamp(startInput.value,getTimezone());return (value==null||Number.isFinite(value))&&calendarStartWithinEnd(begin,value,getTimezone());}catch{return false;}},
    changedEnd(){
      if(mode.value==='stored')return {};
      if(mode.value==='none')return initial.mode==='none'?{}:{end:null};
      if(initial.mode==='weeks'&&mode.value==='weeks'&&Number(duration.value)===initial.weeks&&!explicitDuration)return {};
      if(mode.value==='custom'&&endInput.value===initial.endDate)return {};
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
  const begin={input,raw:()=>input.value||null,effective:()=>scheduleTimestamp(input.value,zone),valid:()=>{try{const a=scheduleTimestamp(input.value,zone);return (a==null||parentStart==null||a>=parentStart)&&calendarStartWithinEnd(a,parentEnd,zone);}catch{return false;}}};
  const finish={raw:period.raw,effective:period.effective,valid:()=>{try{const b=period.effective(),a=begin.effective();return period.valid()&&(b==null||a==null||b>=a)&&(b==null||parentEnd==null||b<=parentEnd);}catch{return false;}}};
  input.addEventListener('input',onChange);
  return {group,begin,finish,period,refresh:period.refresh,setSettings(z,t){zone=z;deadline=t;period.refresh();},setDisabled(value){input.disabled=value;period.setDisabled(value);}};
}


let sliderSequence=0;
const inclusiveDays=(a,b)=>a&&b?Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)+1:0;

// Shared date-first edit presentation; creation callers retain their existing
// default and inherited-date contract.
export function createSliderPeriod({kind,start,end,timezone,deadlineTime='00:00',manual=false,startInput,getTimezone=()=>timezone,getDeadline=()=>deadlineTime,onChange=()=>{},endLabel='End date',preventive=false,getDurationStart=null,getDurationEnd=null,acceptEnd=null}){
  const initial=periodDefaults({kind,start,end,timezone,deadlineTime,manual});
  const group=cloneHtmlTemplate('schedule-slider-template'),$=selector=>group.querySelector(selector);
  const startField=$('[data-start-field]'),endField=$('[data-end-field]');
  const endInput=endField.querySelector('input'),clearStart=$('[data-clear-start]'),clearEnd=$('[data-clear-end]');
  const durationLabel=$('.schedule-slider-header label'),readout=$('.schedule-slider-header strong'),duration=$('.schedule-duration-slider'),ticks=$('datalist'),marks=$('.schedule-slider-marks');
  clearEnd.setAttribute('aria-label','Clear '+endLabel.toLowerCase());
  endInput.value=initial.endDate;startField.append(startInput);
  const classSchedule=preventive&&kind==='class';
  if(classSchedule){clearStart.hidden=true;clearEnd.hidden=true;}
  endField.firstChild.textContent=classSchedule?endLabel:endLabel+' (optional)';
  const id='schedule-duration-'+(++sliderSequence);duration.id=id;ticks.id=id+'-ticks';durationLabel.setAttribute('for',id);duration.setAttribute('list',ticks.id);
  let locked=false,explicitEnd=false,rangeMax=0;
  // The last slider stop is the exact calendar limit, including partial weeks.
  function sliderEnd(a,step){
    return classSchedule&&step===rangeMax?latestClassEnd(a):inclusiveEndDate(a,step);
  }
  const typicalMax=kind==='class'?20:8,labels=kind==='class'?[4,8,16,20]:[1,2,4,8];
  function updateDurationText(days,a,b) {
    const w=Math.floor(days/7),d=days%7;
    readout.textContent=days>0?[w?w+' week'+(w===1?'':'s'):'',d?d+' day'+(d===1?'':'s'):''].filter(Boolean).join(', '):!a?(b?'Select a start date':'Not scheduled'):!b?(kind==='assignment'?'No due date':'Ongoing'):'Invalid date range';
  }

  function updateSliderRange(max) {
    if(max!==rangeMax){
      rangeMax=max;duration.max=String(max);
      const tickValues=max<=104?Array.from({length:max+1},(_,i)=>i):[0,...labels,max];
      ticks.replaceChildren(...[...new Set(tickValues)].map(value=>{const option=node('option');option.value=String(value);return option;}));
      marks.replaceChildren(...labels.map(value=>{const mark=node('span',value+'w');mark.setAttribute('style','left:'+(value/max*100)+'%');return mark;}));
    }
  }

  function refresh(){
    const a=(preventive?getDurationStart?.():null)||startInput.value,b=endInput.value||(preventive?getDurationEnd?.():'')||'',days=inclusiveDays(a,b),max=classSchedule&&a?
      Math.ceil(inclusiveDays(a,latestClassEnd(a))/7):Math.max(typicalMax,Math.ceil(days/7)||0);
    updateSliderRange(max);
    duration.value=String(classSchedule&&a&&b===latestClassEnd(a)?max:days>0?Math.max(1,Math.round(days/7)):0);
    updateDurationText(days,a,b);
    duration.setAttribute('aria-valuetext',readout.textContent);
    endInput.min=preventive?'':a||'';endInput.disabled=locked;duration.disabled=locked||!a;
    clearStart.disabled=locked||!startInput.value;clearEnd.disabled=locked||!endInput.value;startInput.disabled=locked;
  }
  function notify(){refresh();onChange();}
  function changeStart(){
    if(classSchedule&&startInput.value&&!endInput.value){
      editEnd(inclusiveEndDate(startInput.value,initial.weeks));
    }else notify();
  }
  function editEnd(value){endInput.value=value;explicitEnd=true;notify();}
  clearStart.onclick=()=>{startInput.value='';changeStart();};
  clearEnd.onclick=()=>editEnd('');
  startInput.addEventListener('input',changeStart);
  endInput.addEventListener('input',()=>editEnd(endInput.value));
  duration.addEventListener('input',()=>{const a=(preventive?getDurationStart?.():null)||startInput.value;if(a){const value=Number(duration.value)===0?'':sliderEnd(a,Number(duration.value));if(!acceptEnd||acceptEnd(value))editEnd(value);else notify();}});
  refresh();
  function setWeekMarks(min,max){
    const values=max===0?[]:[...new Set([min,...labels.filter(x=>x>min&&x<max),max])];
    ticks.replaceChildren(...values.map(value=>{const option=node('option');option.value=String(value);return option;}));
    marks.replaceChildren(...values.map(value=>{const mark=node('span',classSchedule&&value===rangeMax?'6 mo':value+'w');mark.style.left=(max===min?50:(value-min)/(max-min)*100)+'%';return mark;}));
  }
  return {group,duration,endInput,classSchedule,sliderEnd,clearStart,clearEnd,initial,refresh,maximumWeeks:()=>rangeMax,setWeekMarks,
    valid(){
      if(locked||preventive)return true;
      try{
        const a=startInput.value,b=endInput.value;
        const begin=a===initial.startDate?start:scheduleTimestamp(a,getTimezone()),finish=!explicitEnd?end:scheduleTimestamp(b,getTimezone(),true,getDeadline());
        return calendarStartWithinEnd(begin,finish,getTimezone());
      }catch{return false;}
    },
    changedEnd(){
      const value=endInput.value||null,original=initial.endDate||null;
      // Changing a class start alone must never write its end date.
      // Preserve the stored timestamp unless the teacher edits the end explicitly.
      if(!explicitEnd)return {};
      if(value===original)return {};
      return {end:value};
    },
    setDisabled(value){locked=value;refresh();}
  };
}
