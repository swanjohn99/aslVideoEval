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


let sliderSequence=0;
const inclusiveDays=(a,b)=>a&&b?Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)+1:0;
const offsetDate=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};

// Shared date-first edit presentation; creation callers retain their existing
// default and inherited-date contract.
export function createSliderPeriod({kind,start,end,timezone,deadlineTime='00:00',manual=false,startInput,getTimezone=()=>timezone,getDeadline=()=>deadlineTime,onChange=()=>{},endLabel='End date',preventive=false,getDurationStart=null,getDurationEnd=null,acceptEnd=null}){
  const initial=periodDefaults({kind,start,end,timezone,deadlineTime,manual});
  const group=node('div'),pair=node('div'),startField=node('label','Start date'),endField=node('label',endLabel+' (optional)');
  const endInput=node('input'),clearStart=node('button','Clear ×'),clearEnd=node('button','Clear ×');
  const header=node('div'),durationLabel=node('label','Duration'),readout=node('strong'),duration=node('input'),ticks=node('datalist'),marks=node('div'),note=node('p');
  group.className='schedule-slider-editor';pair.className='schedule-slider-dates';header.className='schedule-slider-header';marks.className='schedule-slider-marks';note.className='form-note';
  for(const b of [clearStart,clearEnd]){b.type='button';b.className='schedule-clear-date';}
  clearStart.setAttribute('aria-label','Clear start date');clearEnd.setAttribute('aria-label','Clear '+endLabel.toLowerCase());
  endInput.type='date';endInput.value=initial.endDate;startField.append(startInput);endField.append(endInput);
  const startBox=node('div'),endBox=node('div');startBox.append(startField,clearStart);endBox.append(endField,clearEnd);pair.append(startBox,endBox);
  const id='schedule-duration-'+(++sliderSequence);duration.id=id;ticks.id=id+'-ticks';durationLabel.setAttribute('for',id);duration.setAttribute('list',ticks.id);
  duration.type='range';duration.min='0';duration.step='1';duration.className='schedule-duration-slider';readout.setAttribute('aria-live','polite');header.append(durationLabel,readout);
  marks.setAttribute('aria-hidden','true');group.append(pair,header,duration,ticks,marks,note);
  let locked=false,explicitEnd=false,lastStart=initial.startDate,rangeMax=0;
  const typicalMax=kind==='class'?20:8,labels=kind==='class'?[4,8,16,20]:[1,2,4,8];
  const initialExact=end==null||scheduleTimestamp(initial.endDate,timezone,true,deadlineTime)===end;
  // Manual closures stay fixed. Assignment academic due dates are independent.
  const fixedEnd=kind!=='assignment'&&(manual||kind==='class'&&!initialExact);
  function refresh(){
    const a=(preventive?getDurationStart?.():null)||startInput.value,b=endInput.value||(preventive?getDurationEnd?.():'')||'',days=inclusiveDays(a,b),max=Math.max(typicalMax,Math.ceil(days/7)||0);
    if(max!==rangeMax){
      rangeMax=max;duration.max=String(max);
      const tickValues=max<=104?Array.from({length:max+1},(_,i)=>i):[0,...labels,max];
      ticks.replaceChildren(...[...new Set(tickValues)].map(value=>{const option=node('option');option.value=String(value);return option;}));
      marks.replaceChildren(...labels.map(value=>{const mark=node('span',value+'w');mark.setAttribute('style','left:'+(value/max*100)+'%');return mark;}));
    }
    duration.value=String(days>0?Math.max(1,Math.round(days/7)):0);
    const w=Math.floor(days/7),d=days%7;
    readout.textContent=days>0?[w?w+' week'+(w===1?'':'s'):'',d?d+' day'+(d===1?'':'s'):''].filter(Boolean).join(', '):!a?(b?'Select a start date':'Not scheduled'):!b?(kind==='assignment'?'No due date':'Ongoing'):'Invalid date range';
    duration.setAttribute('aria-valuetext',readout.textContent);
    endInput.min=preventive?'':a||'';endInput.disabled=locked||(!preventive&&!a);duration.disabled=locked||!a;
    clearStart.disabled=locked||!startInput.value;clearEnd.disabled=locked||!endInput.value;startInput.disabled=locked;
    note.textContent=preventive?'Changing a date never moves another stored date. Clear a date to inherit its parent boundary (if any). Adjust duration to change the end date deliberately.':!a?'Select a start date to set the duration.':kind==='class'?'Changing the start date keeps the end date unchanged. Choose an end date or adjust the duration slider to change it.':b&&fixedEnd&&!explicitEnd?'Stored cutoff: '+lifecycleDate(end,timezone)+'. Edit the end date to replace it.':'Drag to set whole weeks, or fine-tune the date above. An empty '+endLabel.toLowerCase()+' has no deadline.';
  }
  function notify(){refresh();onChange();}
  function changeStart(){
    const next=startInput.value,days=inclusiveDays(lastStart,endInput.value);
    if(!preventive&&kind!=='class'&&next&&lastStart&&next!==lastStart&&days>0&&(!fixedEnd||explicitEnd))endInput.value=offsetDate(next,days-1);
    // Remember the last selected start while it is temporarily cleared, so
    // restoring or replacing it preserves the visible duration.
    if(next)lastStart=next;notify();
  }
  function editEnd(value){endInput.value=value;explicitEnd=true;notify();}
  clearStart.onclick=()=>{startInput.value='';changeStart();};
  clearEnd.onclick=()=>editEnd('');
  startInput.addEventListener('input',changeStart);
  endInput.addEventListener('input',()=>editEnd(endInput.value));
  duration.addEventListener('input',()=>{const a=(preventive?getDurationStart?.():null)||startInput.value;if(a){const value=Number(duration.value)===0?'':inclusiveEndDate(a,Number(duration.value));if(!acceptEnd||acceptEnd(value))editEnd(value);else notify();}});
  refresh();
  function setWeekMarks(min,max){
    const values=max===0?[]:[...new Set([min,...labels.filter(x=>x>min&&x<max),max])];
    ticks.replaceChildren(...values.map(value=>{const option=node('option');option.value=String(value);return option;}));
    marks.replaceChildren(...values.map(value=>{const mark=node('span',value+'w');mark.style.left=(max===min?50:(value-min)/(max-min)*100)+'%';return mark;}));
  }
  return {group,duration,endInput,clearStart,clearEnd,initial,refresh,maximumWeeks:()=>rangeMax,setWeekMarks,
    valid(){
      if(locked||preventive)return true;
      try{
        const a=startInput.value,b=endInput.value;
        // Existing inherited-start rows must remain editable without forcing
        // a new start. A newly cleared start with a populated end is invalid.
        if(!a&&b)return !initial.startDate&&!explicitEnd&&b===initial.endDate;
        const begin=scheduleTimestamp(a,getTimezone()),finish=scheduleTimestamp(b,getTimezone(),true,getDeadline());
        return finish==null||begin!=null&&finish>begin;
      }catch{return false;}
    },
    changedEnd(){
      const value=endInput.value||null,original=initial.endDate||null;
      // Changing a class start alone must never write its end date.
      // Preserve the stored timestamp unless the teacher edits the end explicitly.
      if(!explicitEnd)return {};
      if(value===original&&(preventive||startInput.value===initial.startDate))return {};
      if(value===original&&!value)return {};
      return {end:value};
    },
    setDisabled(value){locked=value;refresh();}
  };
}
