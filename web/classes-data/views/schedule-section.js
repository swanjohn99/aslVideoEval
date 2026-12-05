import {createSliderPeriod} from '../../schedule-period-fields.js';
import {scheduleDate,scheduleTimestamp,shiftCalendarDays} from '../../schedule-dates.js';
import {classes2ScheduleFields,lifecycleDate} from '../../schedule-summary.js';
import {el,field,section} from './controls.js';

// Schedule is the common component. Assignment changes its end label/key and
// appends grace; untouched timestamps are never reconstructed from date inputs.
export function createScheduleSection(kind,item,course,{getTimezone,getDeadline}={}){
  const schedule=classes2ScheduleFields(kind,item,course);
  const zone=schedule.timezone,deadline=schedule.deadlineTime;
  const currentZone=getTimezone||(()=>zone),currentDeadline=getDeadline||(()=>deadline);
  const root=section('schedule','Schedule'),start=el('input');
  start.type='date';start.value=scheduleDate(schedule.start,zone);
  let grace,cutoff,period;
  function updateCutoff(){
    if(!cutoff||!period)return;
    const due=period.endInput.value,days=Number(grace.value);
    try{
      cutoff.textContent=due&&grace.value!==''&&Number.isSafeInteger(days)&&days>=0
        ? 'Scheduled submission closes: '+lifecycleDate(shiftCalendarDays(scheduleTimestamp(due,currentZone(),true,currentDeadline()),days,currentZone()),currentZone())
        : 'No scheduled submission cutoff';
    }catch{cutoff.textContent='Choose a valid due date and grace period.';}
  }
  period=createSliderPeriod({...schedule,kind,startInput:start,manual:item.end_origin==='manual_close',getTimezone:currentZone,getDeadline:currentDeadline,onChange:updateCutoff});
  root.append(period.group);
  if(kind==='assignment'){
    grace=el('input');grace.type='number';grace.min='0';grace.step='1';grace.required=true;grace.value=String(item.grace_days??0);
    cutoff=el('p','form-note');cutoff.setAttribute('aria-live','polite');
    grace.addEventListener('input',updateCutoff);root.append(field('Grace period (days)',grace),cutoff);
    if(item.close_origin==='manual_close'&&item.closes_at!=null)root.append(el('p','form-note','Existing manual cutoff: '+lifecycleDate(item.closes_at,zone)+'. Actual cutoff is reconciled when the workspace is saved.'));
    updateCutoff();
  }
  return {element:root,changedPatch(){
    if(!period.valid())throw Error('Choose a valid schedule.');
    const patch={};
    if(start.value!==scheduleDate(item.starts_at,zone))patch.starts_at=scheduleTimestamp(start.value,currentZone());
    const end=period.changedEnd();if('end' in end)patch[schedule.endKey]=scheduleTimestamp(end.end,currentZone(),true,currentDeadline());
    if(grace){
      const days=Number(grace.value);if(grace.value===''||!Number.isSafeInteger(days)||days<0)throw Error('Choose a nonnegative whole-day grace period.');
      if(days!==(item.grace_days??0))patch.grace_days=days;
    }
    return patch;
  }};
}
