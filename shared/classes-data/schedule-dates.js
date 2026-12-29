// Calendar dates belong to the configured class timezone, not the viewing device.
// The Worker and browser share this conversion; only the Worker persists timestamps.
export function normalizeScheduleTimezone(value='UTC'){
  if(typeof value!=='string'||!value||value.length>100||!(/^[A-Za-z][A-Za-z0-9_+\-/]*$/).test(value))throw new RangeError('Choose a valid class timezone.');
  try{
    const canonical=new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;
    // ICU versions disagree on the preferred spelling of this long-standing
    // alias. Keep the modern IANA name stable in persisted class settings.
    return canonical==='Asia/Calcutta'?'Asia/Kolkata':canonical;
  }
  catch{throw new RangeError('Choose a valid class timezone.');}
}
const formatters=new Map();
function parts(timestamp,timezone){
  let formatter=formatters.get(timezone);
  if(!formatter){formatter=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});formatters.set(timezone,formatter);}
  return Object.fromEntries(formatter.formatToParts(new Date(timestamp)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
}
const pad=(value,length=2)=>String(value).padStart(length,'0');
export function scheduleDate(timestamp,timezone='UTC',end=false){
  if(timestamp==null)return '';
  const p=parts(Number(timestamp)-(end?1:0),timezone);
  return pad(p.year,4)+'-'+pad(p.month)+'-'+pad(p.day);
}
// A midnight end belongs to the preceding displayed calendar day. Do not
// accept the next day's start just because both instants happen to be equal.
export function calendarStartWithinEnd(start,end,timezone='UTC'){
  return start==null||end==null||start<end||start===end&&scheduleDate(start,timezone)===scheduleDate(end,timezone,true);
}
function parseDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new RangeError('Choose a valid calendar date.');
  const [y,m,d]=value.split('-').map(Number);
  const utc=new Date(Date.UTC(y,m-1,d));
  if(y<1900||y>9998||utc.getUTCFullYear()!==y||utc.getUTCMonth()!==m-1||utc.getUTCDate()!==d)throw new RangeError('Choose a valid calendar date.');
  return {y,m,d};
}
const wall=p=>Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
export function normalizeDeadlineTime(value='00:00'){
  if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw new RangeError('Choose a valid submission deadline time.');
  return value;
}
export function submissionDeadlineLabel(time='00:00',timezone='UTC',at=Date.now()){
  const [hour,minute]=normalizeDeadlineTime(time).split(':').map(Number);
  const clock=(hour%12||12)+(minute?':'+pad(minute):'')+(hour<12?' AM':' PM');
  const zone=new Intl.DateTimeFormat('en-US',{timeZone:timezone,timeZoneName:'short'}).formatToParts(new Date(at)).find(p=>p.type==='timeZoneName')?.value||timezone;
  return 'Submission at '+clock+' ('+zone+')';
}
export function scheduleClockTime(timestamp,timezone='UTC'){
  if(timestamp==null)return '';
  const p=parts(Number(timestamp),timezone);
  return pad(p.hour)+':'+pad(p.minute);
}
export function scheduleStartTimestamp(value,timezone='UTC',time='00:00'){
  if(value==null||value==='')return null;
  if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new RangeError('Choose a valid start time.');
  const [hour,minute]=time.split(':').map(Number);
  return localScheduleTimestamp(value,timezone,hour,minute);
}
export function scheduleTimestamp(value,timezone='UTC',end=false,deadlineTime='00:00'){
  if(value===null||value===undefined||value==='')return null;
  const deadline=normalizeDeadlineTime(deadlineTime);
  const [hour,minute]=deadline.split(':').map(Number);
  // Start at local midnight. A midnight deadline ends the selected calendar day.
  return localScheduleTimestamp(value,timezone,end?hour:0,end?minute:0,end&&deadline==='00:00'?1:0);
}
function localScheduleTimestamp(value,timezone,hour,minute,nextDay=0){
  const {y,m,d}=parseDate(value);
  const target=Date.UTC(y,m-1,d+nextDay,hour,minute);
  // Find the offsets on both sides of a DST transition, including half-hour
  // changes. Repeated local times choose the earlier instant; nonexistent
  // times move forward by the gap (the usual compatible DST policy).
  const offsets=new Set();
  for(let hours=-36;hours<=36;hours+=6){
    const t=target+hours*3600000;offsets.add(wall(parts(t,timezone))-t);
  }
  const candidates=[...offsets].map(offset=>{const instant=target-offset;return {instant,local:wall(parts(instant,timezone))};});
  const exact=candidates.filter(c=>c.local===target).sort((a,b)=>a.instant-b.instant)[0];
  if(exact)return exact.instant;
  const later=candidates.filter(c=>c.local>target).sort((a,b)=>a.local-b.local||a.instant-b.instant)[0];
  if(later&&later.local-target<86400000)return later.instant;
  throw new RangeError('This date is not available in the class timezone.');
}
// A scheduled end at the first instant of the next local day belongs to the
// preceding calendar day, even when a DST transition skipped midnight.
export function isEndOfCalendarDay(timestamp,timezone='UTC'){
  return timestamp!=null&&scheduleDate(timestamp,timezone,true)!==scheduleDate(timestamp,timezone);
}
export function shiftScheduledEndDays(timestamp,days,timezone='UTC'){
  if(timestamp==null||days===0)return timestamp;
  if(isEndOfCalendarDay(timestamp,timezone))return scheduleTimestamp(calendarDateOffset(scheduleDate(timestamp,timezone,true),days),timezone,true,'00:00');
  return shiftCalendarDays(timestamp,days,timezone);
}
export function formatScheduleDay(timestamp,timezone='UTC',end=false,locale=undefined){
  const day=scheduleDate(timestamp,timezone,end);
  return day?new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z')):'';
}
export function displayScheduleDate(timestamp,timezone='UTC',end=false,shortYear=false){
  const date=scheduleDate(timestamp,timezone,end);if(!date)return '';
  const [y,m,d]=date.split('-');return m+'/'+d+'/'+(shortYear?y.slice(-2):y);
}


export function calendarDayDelta(before,after,timezone='UTC'){
  return Math.round((Date.parse(scheduleDate(after,timezone)+'T00:00:00Z')-Date.parse(scheduleDate(before,timezone)+'T00:00:00Z'))/86400000);
}
export function shiftCalendarDays(timestamp,days,timezone='UTC'){
  if(timestamp==null)return null;
  const p=parts(Number(timestamp),timezone);
  const target=Date.UTC(p.year,p.month-1,p.day+days,p.hour,p.minute,p.second);
  const offsets=new Set();
  for(let h=-36;h<=36;h+=6){const t=target+h*3600000;offsets.add(wall(parts(t,timezone))-t);}
  const candidates=[...offsets].map(offset=>{const instant=target-offset;return {instant,local:wall(parts(instant,timezone))};});
  const chosen=candidates.filter(c=>c.local===target).sort((a,b)=>a.instant-b.instant)[0]||candidates.filter(c=>c.local>target).sort((a,b)=>a.local-b.local)[0];
  if(!chosen)throw new RangeError('This local time is unavailable.');
  return chosen.instant+((Number(timestamp)%1000)+1000)%1000;
}

// Preserve local wall time when a class changes timezone, including first-publish
// timestamps that are not date-only schedules. Manual ends bypass this helper.
export function rebaseCalendarTimezone(timestamp,fromTimezone,toTimezone){
  if(timestamp==null)return null;
  const p=parts(Number(timestamp),fromTimezone);
  const target=wall(p),offsets=new Set();
  for(let h=-36;h<=36;h+=6){const t=target+h*3600000;offsets.add(wall(parts(t,toTimezone))-t);}
  const candidates=[...offsets].map(offset=>{const instant=target-offset;return {instant,local:wall(parts(instant,toTimezone))};});
  const chosen=candidates.filter(c=>c.local===target).sort((a,b)=>a.instant-b.instant)[0]||candidates.filter(c=>c.local>target).sort((a,b)=>a.local-b.local||a.instant-b.instant)[0];
  if(!chosen)throw new RangeError('This local time is unavailable.');
  return chosen.instant+((Number(timestamp)%1000)+1000)%1000;
}

export const DAYS_PER_WEEK = 7;
export const DEFAULT_CLASS_WEEKS = 16;
export const DEFAULT_UNIT_WEEKS = 2;

// Date-only arithmetic, independent of the device timezone and DST.
function calendarDateOffset(date, days) {
  const {y, m, d} = parseDate(date);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  const result = pad(shifted.getUTCFullYear(), 4) + '-' + pad(shifted.getUTCMonth() + 1) + '-' + pad(shifted.getUTCDate());
  parseDate(result);
  return result;
}

// A whole-week schedule includes both start and end calendar dates.
// For example, one week beginning Monday ends on Sunday.
export function inclusiveEndDate(startDate, weeks) {
  if (!Number.isSafeInteger(weeks) || weeks < 1 || !Number.isSafeInteger(weeks * DAYS_PER_WEEK))
    throw new RangeError('Choose a positive whole number of weeks.');
  return calendarDateOffset(startDate, weeks * DAYS_PER_WEEK - 1);
}

// Returns a positive whole-week count, or null for custom/open-ended dates.
export function wholeScheduleWeeks(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const start = parseDate(startDate), end = parseDate(endDate);
  const days = (Date.UTC(end.y, end.m - 1, end.d) - Date.UTC(start.y, start.m - 1, start.d)) / 86400000 + 1;
  return days > 0 && days % DAYS_PER_WEEK === 0 ? days / DAYS_PER_WEEK : null;
}

// Use calendar labels so DST and the class submission clock do not change the limit.
export function latestClassEnd(startDate){
  const date=new Date(startDate+'T00:00:00Z');
  const day=date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth()+7,0);
  date.setUTCDate(Math.min(day,date.getUTCDate()));
  return date.toISOString().slice(0,10);
}

export function classDateError(start,end){
  if(!start&&!end)return '';
  if(!start)return 'Choose a class start date.';
  if(!end)return 'Choose a class end date.';
  if(end<start)return 'The class end date cannot precede the start date.';
  const limit=latestClassEnd(start);
  if(end<=limit)return '';
  const label=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(limit+'T00:00:00Z'));
  return 'Classes can last up to six months. Choose an end date on or before '+label+'.';
}
