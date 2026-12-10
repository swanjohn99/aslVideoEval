import {scheduleDate,formatScheduleDay,isEndOfCalendarDay} from './schedule-dates.js';
import {effectiveSchedule,scheduledFinalSubmission} from '../shared/classes-data/scheduling.js';

export function lifecycleDate(value, timezone = 'UTC', empty = 'Infinity') {
  return value == null ? empty : new Intl.DateTimeFormat(undefined, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value));
}
export function scheduledEndLabel(value,timezone='UTC',empty='Infinity'){
  return value==null?empty:isEndOfCalendarDay(value,timezone)?formatScheduleDay(value,timezone,true)+' (end of day)':lifecycleDate(value,timezone,empty);
}
export function lifecycleScheduleText(item, timezone) {
  const start = lifecycleDate(item.kind === 'assignment' ? item.schedule_starts_at ?? item.starts_at : item.starts_at, timezone, 'No start');
  const endValue=item.kind === 'assignment' ? scheduledFinalSubmission(item.ends_at,item.grace_days??0,timezone) : item.ends_at;
  const end=item.kind!=='assignment'&&item.end_origin==='manual_close'?lifecycleDate(endValue,timezone):scheduledEndLabel(endValue,timezone);
  return item.kind === 'assignment'
    ? `Start: ${start} · Due: ${scheduledEndLabel(item.ends_at, timezone)} · Grace: ${item.grace_days ?? 0} days · Final submission date: ${end}${item.close_origin === 'manual_close' ? ' (manual closure: '+lifecycleDate(item.closes_at,timezone)+')' : ''}`
    : `Start: ${start} · End: ${end}`;
}

// The compact Classes outline uses the same calendar dates as its editor.
// Formatting never rounds or replaces the stored publication instant.
export function classesScheduleFields(kind,item,course=item){
  const assignment=kind==='assignment';
  const timezone=item.timezone||course?.timezone||'UTC';
  const endKey='ends_at';
  return {start:item.starts_at,end:item[endKey],endKey,timezone,deadlineTime:item.deadline_time||course?.deadline_time||'23:59',endLabel:assignment?'Due date':'End date'};
}
export function classesScheduleRange(kind,item,timezone='UTC',locale=undefined){
  const fields=classesScheduleFields(kind,item,{timezone});
  const start=scheduleDate(fields.start,fields.timezone);
  const end=scheduleDate(fields.end,fields.timezone,true);
  const format=value=>new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z'));
  if(!start&&!end)return 'Set dates';
  return (start?format(start):'No start date')+' to '+(end?format(end)+(kind==='assignment'?' (due)':''):kind==='assignment'?'No due date':'No end date');
}

/** Compact teacher outline: resolve effective dates without changing stored overrides. */
export function classesOutlineSchedule(kind,item,course,unit,locale=undefined){
  const fields=classesScheduleFields(kind,item,course);
  const parents=kind==='class'?[]:kind==='unit'?[course]:[course,unit];
  const {start,end}=effectiveSchedule(...parents.filter(Boolean),item);
  const startInherited=parents.length>0&&fields.start==null&&start!=null;
  const endInherited=parents.length>0&&fields.end==null&&end!=null;
  const parent=kind==='unit'?'class':'unit';
  const alignment=startInherited&&endInherited?'center':startInherited?'start':endInherited?'end':null;
  const format=(value,isEnd=false)=>{
    const day=scheduleDate(value,fields.timezone,isEnd);
    if(!day)return '';
    const [y,m,d]=day.split('-');
    return m+'/'+d+'/'+y.slice(-2);
  };
  const startText=format(start)||'No start date',endText=format(end,true)||(kind==='assignment'?'No due date':'No end date');
  const label=start==null&&end==null?'Set dates':startText+' – '+endText;
  const detail=classesScheduleRange(kind,{...item,starts_at:start,ends_at:end},fields.timezone,locale);
  const inheritance=alignment?'Same as '+parent:'';
  const explanation=alignment?(alignment==='center'?'Start and '+fields.endLabel.toLowerCase():alignment==='start'?'Start date':fields.endLabel)+' automatically '+(alignment==='center'?'follow':'follows')+' the parent '+parent+'.':'';
  return {label,detail,inheritance,alignment,explanation};
}
