import {createSliderPeriod} from '../../schedule-period-fields.js';
import {scheduleDate,scheduleTimestamp,shiftCalendarDays,rebaseCalendarTimezone} from '../../schedule-dates.js';
import {classesScheduleFields,lifecycleDate} from '../../schedule-summary.js';
import {el,field,section} from './controls.js';
import {scheduleConstraints,mountScheduleCalendar} from '../../schedule-calendar.js';

// Use the stored exact timestamp until the teacher explicitly changes the due
// date. Keep an existing manual cutoff authoritative, as in the save planner.
export function assignmentDeadlinePreview(item,{due,grace,changed,timezone}){
  const scheduled=due==null?null:shiftCalendarDays(due,grace,timezone);
  const manual=item.close_origin==='manual_close';
  return {scheduled,actual:manual||!changed?item.closes_at??null:scheduled,manual};
}

export function createScheduleSection(kind,item,course,{getTimezone,getDeadline}={}){
  const schedule=classesScheduleFields(kind,item,course);
  const zone=schedule.timezone,deadline=schedule.deadlineTime;
  const currentZone=getTimezone||(()=>zone),currentDeadline=getDeadline||(()=>deadline);
  const root=section('schedule','Schedule'),start=el('input');
  start.type='date';start.value=scheduleDate(schedule.start,zone);
  let updateDeadline=()=>{},calendar=null;
  let cachedZone,cachedConstraints;
  const now=Date.now();
  const getConstraints=()=>{
    const nextZone=currentZone();
    if(!cachedConstraints||nextZone!==cachedZone){cachedZone=nextZone;cachedConstraints=scheduleConstraints({kind,item,course,timezone:nextZone,originalTimezone:zone,now});}
    return cachedConstraints;
  };
  function getValue(side,date){
    const original=side==='start'?schedule.start:schedule.end;
    const originalDate=scheduleDate(original,zone,side==='end');
    const value=date===undefined?(side==='start'?start.value:period.endInput.value):date;
    if(!value)return getConstraints().inherited(side);
    if(value===originalDate){
      return original!=null&&original>now&&zone!==currentZone()&&!(side==='end'&&kind!=='assignment'&&item.end_origin==='manual_close')?rebaseCalendarTimezone(original,zone,currentZone()):original;
    }
    return scheduleTimestamp(value,currentZone(),side==='end',currentDeadline());
  }
  const durationStart=()=>start.value||scheduleDate(getConstraints().inherited('start'),currentZone());
  const durationEnd=()=>scheduleDate(getConstraints().inherited('end'),currentZone(),true);
  const period=createSliderPeriod({...schedule,kind,startInput:start,manual:item.end_origin==='manual_close',getTimezone:currentZone,getDeadline:currentDeadline,preventive:true,getDurationStart:durationStart,getDurationEnd:durationEnd,acceptEnd:value=>getConstraints().allowed(getValue('end',value),'end',getValue('start')),onChange:()=>{calendar?.refresh();updateDeadline();}});
  root.append(period.group);
  calendar=mountScheduleCalendar({period,start,getConstraints,getTimezone:currentZone,getValue,onChange:()=>root.dispatchEvent(new Event('schedule-validity-change',{bubbles:true}))});
  calendar.refresh();
  function changedPatch(){
    if(!calendar.valid())throw Error('Resolve the conflicting schedule dates shown in the Schedule section before saving.');
    const patch={};
    if(start.value!==scheduleDate(item.starts_at,zone))patch.starts_at=scheduleTimestamp(start.value,currentZone());
    const end=period.changedEnd();if('end' in end)patch[schedule.endKey]=scheduleTimestamp(end.end,currentZone(),true,currentDeadline());
    return patch;
  }
  const result={element:root,changedPatch,valid:()=>calendar.valid(),refresh(){period.refresh();calendar.refresh();updateDeadline();}};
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
        const preview={scheduled:due==null?null:shiftCalendarDays(due,days,currentZone()),manual:item.close_origin==='manual_close'};
        academicVal.textContent=due==null?'No due date':lifecycleDate(due,currentZone());
        cutoffVal.textContent=preview.scheduled==null?'No final submission date':lifecycleDate(preview.scheduled,currentZone());
        manual.hidden=!preview.manual;
        manual.textContent=preview.manual?'Manual submission closure: '+lifecycleDate(item.closes_at,zone,'No cutoff')+'. This is separate from the scheduled final submission date.':'';
      }catch{academicVal.textContent='Invalid due date or grace period';cutoffVal.textContent='';manual.hidden=true;}
    };
    grace.addEventListener('input',updateDeadline);updateDeadline();
    result.assignmentDeadline={element:extension,changedPatch(){
      const days=daysValue();return days===(item.grace_days??0)?{}:{grace_days:days};
    }};
  }
  return result;
}
