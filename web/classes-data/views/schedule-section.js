import {createSliderPeriod} from '../../schedule-period-fields.js';
import {effectiveSchedule,scheduledFinalSubmission} from '../../../shared/classes-data/scheduling.js';
import {scheduleDate,scheduleTimestamp} from '../../schedule-dates.js';
import {classesScheduleFields,lifecycleDate} from '../../schedule-summary.js';
import {el,field,section} from './controls.js';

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
  let updateDeadline=()=>{};
  const period=createSliderPeriod({...schedule,kind,startInput:start,manual:item.end_origin==='manual_close',getTimezone:currentZone,getDeadline:currentDeadline,onChange:()=>updateDeadline()});
  root.append(period.group);
  function changedPatch(){
    if(!period.valid())throw Error('Choose a valid schedule.');
    const patch={};
    if(start.value!==scheduleDate(item.starts_at,zone))patch.starts_at=scheduleTimestamp(start.value,currentZone());
    const end=period.changedEnd();if('end' in end)patch[schedule.endKey]=scheduleTimestamp(end.end,currentZone(),true,currentDeadline());
    return patch;
  }
  const result={element:root,changedPatch};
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
        const days=daysValue(),end=period.changedEnd();
        const explicit='end' in end?scheduleTimestamp(end.end,currentZone(),true,currentDeadline()):item.ends_at??null;
        const due=explicit??effectiveSchedule(course,unit).end;
        const preview=assignmentDeadlinePreview(item,{due,grace:days,changed:'end' in end||days!==(item.grace_days??0)||item.ends_at==null,timezone:currentZone()});
        academicVal.textContent=due==null?'No due date':lifecycleDate(due,zone)+(explicit==null?' (inherited)':'');
        cutoffVal.textContent=preview.actual==null?'No cutoff':lifecycleDate(preview.actual,zone);
        manual.hidden=!preview.manual;
        manual.textContent=preview.manual?'Existing manual cutoff is preserved. Academic due and grace are separate.':'';
      }catch{academicVal.textContent='Invalid due date or grace period';cutoffVal.textContent='';manual.hidden=true;}
    };
    grace.addEventListener('input',updateDeadline);updateDeadline();
    result.assignmentDeadline={element:extension,changedPatch(){
      const days=daysValue();
      const patch=changedPatch();
      const due=(Object.hasOwn(patch,'ends_at')?patch.ends_at:item.ends_at)??effectiveSchedule(course,unit).end;
      scheduledFinalSubmission(due,days,currentZone());
      return days===(item.grace_days??0)?{}:{grace_days:days};
    }};
  }
  return result;
}
