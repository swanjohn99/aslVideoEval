import {scheduleDate} from './schedule-dates.js';
import {scheduledFinalSubmission} from '../shared/classes-data/scheduling.js';

export function lifecycleDate(value, timezone = 'UTC', empty = 'Infinity') {
  return value == null ? empty : new Intl.DateTimeFormat(undefined, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value));
}
export function lifecycleScheduleText(item, timezone) {
  const start = lifecycleDate(item.kind === 'assignment' ? item.schedule_starts_at ?? item.starts_at : item.starts_at, timezone, 'No start');
  const end = lifecycleDate(item.kind === 'assignment' ? scheduledFinalSubmission(item.ends_at,item.grace_days??0,timezone) : item.ends_at, timezone);
  return item.kind === 'assignment'
    ? `Start: ${start} · Due: ${lifecycleDate(item.ends_at, timezone)} · Grace: ${item.grace_days ?? 0} days · Final submission date: ${end}${item.close_origin === 'manual_close' ? ' (manual closure: '+lifecycleDate(item.closes_at,timezone)+')' : ''}`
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
