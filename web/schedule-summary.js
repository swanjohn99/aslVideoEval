import {scheduleDate} from './schedule-dates.js';

export function lifecycleDate(value, timezone = 'UTC', empty = 'Infinity') {
  return value == null ? empty : new Intl.DateTimeFormat(undefined, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value));
}
export function lifecycleScheduleText(item, timezone) {
  const start = lifecycleDate(item.kind === 'assignment' ? item.schedule_starts_at ?? item.starts_at : item.starts_at, timezone, 'No start');
  const end = lifecycleDate(item.kind === 'assignment' ? item.closes_at : item.ends_at, timezone);
  return item.kind === 'assignment'
    ? `Start: ${start} · Due: ${lifecycleDate(item.due_at, timezone)} · Grace: ${item.grace_days ?? 0} days · Submission closes: ${end}${item.end_origin === 'manual_close' ? ' (manual early cutoff; academic due and grace unchanged)' : ''}`
    : `Start: ${start} · End: ${end}`;
}

// The compact Classes2 outline uses the same calendar dates as its editor.
// Formatting never rounds or replaces the stored publication instant.
export function classes2ScheduleFields(kind,item,course=item){
  const assignment=kind==='assignment';
  const timezone=item.timezone||course?.timezone||'UTC';
  const endKey=assignment?'due_at':'ends_at';
  return {start:item.starts_at,end:item[endKey],endKey,timezone,deadlineTime:item.deadline_time||course?.deadline_time||'23:59',endLabel:assignment?'Due date':'End date'};
}
export function classes2ScheduleRange(kind,item,timezone='UTC',locale=undefined){
  const fields=classes2ScheduleFields(kind,item,{timezone});
  const start=scheduleDate(fields.start,fields.timezone);
  const end=scheduleDate(fields.end,fields.timezone,true);
  const format=value=>new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z'));
  if(!start&&!end)return 'Set dates';
  return (start?format(start):'No start date')+' to '+(end?format(end)+(kind==='assignment'?' (due)':''):kind==='assignment'?'No due date':'No end date');
}
