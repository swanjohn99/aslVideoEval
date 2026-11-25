// Calendar dates belong to the immutable class timezone, not the viewing device.
// The Worker and browser share this conversion; only the Worker persists timestamps.
export function normalizeScheduleTimezone(value='UTC'){
  if(typeof value!=='string'||!value||value.length>100||!(/^[A-Za-z][A-Za-z0-9_+\-/]*$/).test(value))throw new RangeError('Choose a valid class timezone.');
  try{return new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;}
  catch{throw new RangeError('Choose a valid class timezone.');}
}
export function deviceScheduleTimezone(){
  return normalizeScheduleTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC');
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
function parseDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new RangeError('Choose a valid calendar date.');
  const [y,m,d]=value.split('-').map(Number);
  const utc=new Date(Date.UTC(y,m-1,d));
  if(y<1900||y>9998||utc.getUTCFullYear()!==y||utc.getUTCMonth()!==m-1||utc.getUTCDate()!==d)throw new RangeError('Choose a valid calendar date.');
  return {y,m,d};
}
const wall=p=>Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
export function scheduleTimestamp(value,timezone='UTC',end=false){
  if(value===null||value===undefined||value==='')return null;
  const {y,m,d}=parseDate(value);
  const target=Date.UTC(y,m-1,d+(end?1:0),end?0:1);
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
export function displayScheduleDate(timestamp,timezone='UTC',end=false,shortYear=false){
  const date=scheduleDate(timestamp,timezone,end);if(!date)return '';
  const [y,m,d]=date.split('-');return m+'/'+d+'/'+(shortYear?y.slice(-2):y);
}
