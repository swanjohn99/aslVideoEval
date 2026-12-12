import {createSliderPeriod} from '../../schedule-period-fields.js';
import {scheduleDate,scheduleTimestamp,scheduleClockTime,scheduleStartTimestamp,rebaseCalendarTimezone} from '../../schedule-dates.js';
import {classesScheduleFields,lifecycleDate,scheduledEndLabel} from '../../schedule-summary.js';
import {el,field,section} from './controls.js';
import {mountScheduleCalendar} from '../../schedule-calendar.js';
import {scheduleConstraints,scheduledFinalSubmission} from '../../../shared/classes-data/scheduling.js';

// Use the stored exact timestamp until the teacher explicitly changes the due
// date. Keep an existing manual cutoff authoritative, as in the save planner.
export function assignmentDeadlinePreview(item,{due,grace,changed,timezone}){
  const scheduled=scheduledFinalSubmission(due,grace,timezone);
  const manual=item.close_origin==='manual_close';
  const stored=item.closes_at??null;
  return {scheduled,actual:manual?(scheduled==null?stored:stored==null?scheduled:Math.min(stored,scheduled)):!changed&&item.close_origin!=='scheduled'&&stored!=null?stored:scheduled,manual};
}

export function createScheduleSection(kind,item,course,{getTimezone,getDeadline,unit}={}){
  const schedule=classesScheduleFields(kind,item,course);
  const zone=schedule.timezone,deadline=schedule.deadlineTime;
  const currentZone=getTimezone||(()=>zone),currentDeadline=getDeadline||(()=>deadline);
  const root=section('schedule','Schedule'),start=el('input');
  start.type='date';start.value=scheduleDate(schedule.start,zone);
  const startClock=kind==='assignment'?el('input'):null;
  const clockPreview=startClock?el('p','form-note'):null;
  if(startClock){
    startClock.type='time';startClock.step='60';startClock.required=true;
    startClock.value=scheduleClockTime(schedule.start,zone);
    startClock.disabled=!start.value;
    clockPreview.setAttribute('aria-live','polite');
  }
  let updateDeadline=()=>{},calendar=null;
  let cachedZone,cachedConstraints;
  const now=Date.now();
  const getConstraints=()=>{
    const nextZone=currentZone();
    if(!cachedConstraints||nextZone!==cachedZone){cachedZone=nextZone;cachedConstraints=scheduleConstraints({kind,item,course,unit,timezone:nextZone,originalTimezone:zone,now});}
    return cachedConstraints;
  };
  function getValue(side,date){
    const original=side==='start'?schedule.start:schedule.end;
    const originalDate=scheduleDate(original,zone,side==='end');
    const value=date===undefined?(side==='start'?start.value:period.endInput.value):date;
    if(!value)return getConstraints().inherited(side);
    if(side==='start'&&startClock){
      const baseline=value===originalDate?original:getConstraints().startForDate(value);
      // Calendar candidates use the parent-aware date default, not a clock
      // chosen for a different date. Keep unchanged timestamps to the millisecond.
      if(value!==start.value||!startClock.value||startClock.value===scheduleClockTime(baseline,currentZone()))return baseline;
      return scheduleStartTimestamp(value,currentZone(),startClock.value);
    }
    if(value===originalDate){
      return original!=null&&original>now&&zone!==currentZone()&&!(side==='end'&&kind!=='assignment'&&item.end_origin==='manual_close')?rebaseCalendarTimezone(original,zone,currentZone()):original;
    }
    return side==='start'?getConstraints().startForDate(value):scheduleTimestamp(value,currentZone(),true,currentDeadline());
  }
  function refreshClock(){
    if(!startClock)return;
    startClock.disabled=!start.value||start.disabled;
    clockPreview.textContent='Assignment opens: '+lifecycleDate(getValue('start'),currentZone(),'No scheduled start')+' · '+currentZone()+(!start.value?' (inherited when set)':'');
  }
  // Register before the period's listener so its calendar refresh observes the
  // new date's default clock. The clear button calls onChange directly below.
  let clockDate=start.value;
  function syncClockDate(){
    if(!startClock||clockDate===start.value)return;
    clockDate=start.value;
    const baseline=start.value?(start.value===scheduleDate(schedule.start,zone)?schedule.start:getConstraints().startForDate(start.value)):null;
    startClock.value=scheduleClockTime(baseline,currentZone());
  }
  if(startClock)start.addEventListener('input',syncClockDate);
  const durationStart=()=>start.value||scheduleDate(getConstraints().inherited('start'),currentZone());
  const durationEnd=()=>scheduleDate(getConstraints().inherited('end'),currentZone(),true);
  const period=createSliderPeriod({...schedule,kind,startInput:start,manual:item.end_origin==='manual_close',getTimezone:currentZone,getDeadline:currentDeadline,preventive:true,getDurationStart:durationStart,getDurationEnd:durationEnd,acceptEnd:value=>getConstraints().allowed(getValue('end',value),'end',getValue('start')),onChange:()=>{syncClockDate();refreshClock();calendar?.refresh();updateDeadline();}});
  root.append(period.group);
  calendar=mountScheduleCalendar({period,start,getConstraints,getTimezone:currentZone,getValue,parentLabel:kind==='class'?null:kind==='unit'?'class':'unit',onChange:()=>root.dispatchEvent(new Event('schedule-validity-change',{bubbles:true}))});
  if(startClock){
    const clockLabel=el('label','','Start time');clockLabel.append(startClock);
    const clockField=el('div');clockField.append(clockLabel,clockPreview);
    period.group.firstElementChild.after(clockField);
    startClock.addEventListener('input',()=>{refreshClock();calendar.refresh();});
    refreshClock();
  }
  calendar.refresh();
  const valid=()=>calendar.valid()&&(!startClock||startClock.checkValidity());
  function changedPatch(){
    if(!valid())throw Error('Resolve conflicting schedule dates or start time before saving.');
    const patch={};
    if(start.value!==scheduleDate(item.starts_at,zone)||(startClock&&start.value&&getValue('start')!==item.starts_at))patch.starts_at=start.value?getValue('start'):null;
    const end=period.changedEnd();if('end' in end)patch[schedule.endKey]=scheduleTimestamp(end.end,currentZone(),true,currentDeadline());
    return patch;
  }
  const result={element:root,changedPatch,valid,refresh(){period.refresh();refreshClock();calendar.refresh();updateDeadline();}};
  if(kind==='assignment'){
    const extension=section('assignment-deadline','');
    const head=el('div','classes-deadline-head'),deadlineNote=el('p','form-note classes-deadline-clock','Class time: '+deadline+' · '+zone);
    head.append(el('h3','','Submission deadline'),deadlineNote);
    const grace=el('input','classes-compact-num');grace.type='number';grace.min='0';grace.step='1';grace.required=true;grace.value=String(item.grace_days??0);grace.setAttribute('aria-label','Grace period (calendar days)');
    const graceField=el('label','classes-grace-inline');graceField.append(el('span','','Grace period'),grace,el('span','classes-unit','days'));
    const academicVal=el('strong','classes-stat-value'),cutoffVal=el('strong','classes-stat-value'),manual=el('p','form-note classes-deadline-manual');
    const academicStat=el('div','classes-deadline-stat');academicStat.append(el('span','classes-stat-label','Due date'),academicVal);
    const cutoffStat=el('div','classes-deadline-stat');cutoffStat.append(el('span','classes-stat-label','Final submission date'),cutoffVal);
    const summary=el('div','classes-deadline-preview');summary.setAttribute('aria-live','polite');summary.append(academicStat,cutoffStat,manual);
    const row=el('div','classes-deadline-row');row.append(graceField,summary);
    extension.append(head,row);
    function daysValue(){
      const days=Number(grace.value);
      if(grace.value===''||!Number.isSafeInteger(days)||days<0)throw Error('Choose a nonnegative whole-day grace period.');
      return days;
    }
    updateDeadline=()=>{
      try{
        const days=daysValue(),due=getValue('end');
        const preview=assignmentDeadlinePreview(item,{due,grace:days,changed:Object.hasOwn(period.changedEnd(),'end')||days!==(item.grace_days??0)||item.ends_at==null,timezone:currentZone()});
        academicVal.textContent=due==null?'No due date':scheduledEndLabel(due,currentZone())+(!period.endInput.value?' (Same as unit)':'');
        cutoffVal.textContent=preview.scheduled==null?'No final submission date':scheduledEndLabel(preview.scheduled,currentZone());
        manual.hidden=!preview.manual;
        manual.textContent=preview.manual?'Manual submission closure: '+lifecycleDate(item.closes_at,zone,'No cutoff')+'. This is separate from the scheduled final submission date.':'';
      }catch{academicVal.textContent='Invalid due date or grace period';cutoffVal.textContent='';manual.hidden=true;}
    };
    grace.addEventListener('input',()=>{updateDeadline();root.dispatchEvent(new Event('schedule-validity-change',{bubbles:true}));});updateDeadline();
    result.assignmentDeadline={element:extension,valid(){try{scheduledFinalSubmission(getValue('end'),daysValue(),currentZone());return true;}catch{return false;}},changedPatch(){
      const days=daysValue();scheduledFinalSubmission(getValue('end'),days,currentZone());return days===(item.grace_days??0)?{}:{grace_days:days};
    }};
  }
  return result;
}
