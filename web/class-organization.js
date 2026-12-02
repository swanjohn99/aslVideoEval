import {matchesTagsAndFavorite} from './collection-tag-model.js';
import {scheduleDate} from './schedule-dates.js';

export function organizationStatus(course, now=Date.now()) {
  if(course.publication_state==='draft')return 'draft';
  return course.starts_at!=null&&course.starts_at>now||course.ends_at!=null&&course.ends_at<=now?'inactive':'current';
}
export function classStartDate(course) {
  return course.starts_at==null?'':scheduleDate(course.starts_at,course.schedule_timezone);
}
export function semesterShortcuts(courses) {
  const buckets=new Map();
  for(const course of courses){
    const date=classStartDate(course);if(!date)continue;
    const year=date.slice(0,4),month=Number(date.slice(5,7));
    const [name,from,to]=month<5?['Spring','01-01','04-30']:month<8?['Summer','05-01','07-31']:['Fall','08-01','12-31'];
    buckets.set(`${year}-${from}`,{name:`${name} ${year}`,from:`${year}-${from}`,to:`${year}-${to}`});
  }
  return [...buckets.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([,bucket])=>bucket);
}
// Publication facet intentionally groups future published courses with published.
export function classFilterStatus(course,now=Date.now()){
  if(course.publication_state==='draft')return 'draft';
  return course.ends_at!=null&&course.ends_at<=now?'inactive':'published';
}
const ranges=['30d','3m','6m','12m','24m','all','custom'];
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value?value:'';
export function organizerSelection(value,labels,view){
  const allowed=view==='teaching'?['draft','published','inactive']:['published','inactive'];
  const legacy=value?.tab;
  const legacyStatus=legacy==='current'?'published':legacy;
  const raw=Array.isArray(value?.statuses)?value.statuses:allowed.includes(legacyStatus)?[legacyStatus]:typeof legacy==='string'&&legacy.startsWith('label:')?[]:view==='teaching'?['draft','published']:['published'];
  const statuses=[...new Set(raw.filter(s=>allowed.includes(s)))];
  const available=new Set(labels.map(label=>label.id));
  const selected=Array.isArray(value?.tagIds)?value.tagIds:legacy?.startsWith?.('label:')?[legacy.slice(6)]:[];
  return {statuses,tagIds:[...new Set(selected.filter(id=>available.has(id)))],favoritesOnly:value?.favoritesOnly===true,
    range:ranges.includes(value?.range)?value.range:legacy==='inactive'?'all':'6m',from:date(value?.from),to:date(value?.to)};
}
function earliestDate(today,range){
  const [year,month,day]=today.split('-').map(Number);
  const d=new Date(Date.UTC(year,month-1,day));
  if(range==='30d')d.setUTCDate(d.getUTCDate()-30);
  else{
    const count=Number(range.slice(0,-1));d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-count);
    const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    d.setUTCDate(Math.min(day,last));
  }
  return d.toISOString().slice(0,10);
}
export function organizedClasses(courses,selection,memberships,now=Date.now(),favorites=[]){
  const favoriteIds=new Set(favorites),byClass=new Map();
  for(const m of memberships){if(!byClass.has(m.class_id))byClass.set(m.class_id,[]);byClass.get(m.class_id).push(m.label_id);}
  return courses.filter(course=>{
    if(course.deleted_at!=null)return false;
    if(!matchesTagsAndFavorite({tags:byClass.get(course.id)||[],favorite:favoriteIds.has(course.id)},{tags:selection.tagIds,favoritesOnly:selection.favoritesOnly}))return false;
    const status=classFilterStatus(course,now);
    if(selection.statuses.length&&!selection.statuses.includes(status))return false;
    if(status!=='inactive'||!selection.statuses.includes('inactive')||selection.range==='all')return true;
    const end=scheduleDate(course.ends_at,course.schedule_timezone,true);
    if(selection.range==='custom')return (!selection.from||end>=selection.from)&&(!selection.to||end<=selection.to);
    const today=scheduleDate(now,course.schedule_timezone);
    return end>=earliestDate(today,selection.range)&&end<=today;
  }).sort((a,b)=>(Number(b.created_at)||0)-(Number(a.created_at)||0)||String(a.id).localeCompare(String(b.id)));
}
export function openAssignmentCount(course,now=Date.now()) {
  if(course.publication_state!=='published'||course.deleted_at!=null)return 0;
  return (course.units||[]).filter(unit=>unit.publication_state==='published'&&unit.deleted_at==null).flatMap(unit=>(unit.assignments||[]).filter(item=>item.deleted_at==null&&item.publication_state==='published'&&
    Math.max(course.starts_at??0,unit.starts_at??0,item.schedule_starts_at??item.release_at??0)<=now&&(item.closes_at==null||item.closes_at>now))).length;
}

 // Studio uses calendar-year history and AND across selected tags, without
 // changing the existing Classes/Library OR-within-tags behavior.
export function studioInactiveYear(course,now=Date.now()){
  return classFilterStatus(course,now)==='inactive'&&course.ends_at!=null
    ? scheduleDate(course.ends_at,course.schedule_timezone,true).slice(0,4):null;
}
export function studioYears(courses,now=Date.now()){
  return [...new Set(courses.map(c=>studioInactiveYear(c,now)).filter(Boolean))].sort((a,b)=>b.localeCompare(a));
}
export function studioOrganizerSelection(value,labels,courses,now=Date.now()){
  const years=studioYears(courses,now),available=new Set(labels.map(l=>l.id));
  return {inactive:value?.inactive===true,year:years.includes(value?.year)?value.year:years[0]||null,
    tagIds:[...new Set((Array.isArray(value?.tagIds)?value.tagIds:[]).filter(id=>available.has(id)))],
    favoritesOnly:value?.favoritesOnly===true};
}
export function studioOrganizedClasses(courses,selection,memberships,now=Date.now(),favorites=[]){
  const byClass=new Map(),favoriteIds=new Set(favorites);
  for(const m of memberships){if(!byClass.has(m.class_id))byClass.set(m.class_id,[]);byClass.get(m.class_id).push(m.label_id);}
  return courses.filter(course=>{
    if(course.deleted_at!=null||course.archived_at)return false;
    const status=classFilterStatus(course,now);
    if(selection.inactive?status!=='inactive'||studioInactiveYear(course,now)!==selection.year:status==='inactive')return false;
    const entry={tags:byClass.get(course.id)||[],favorite:favoriteIds.has(course.id)};
    return matchesTagsAndFavorite(entry,{favoritesOnly:selection.favoritesOnly})&&
      selection.tagIds.every(id=>matchesTagsAndFavorite(entry,{tags:[id]}));
  });
}
