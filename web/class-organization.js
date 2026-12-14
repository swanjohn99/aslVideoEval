import {matchesTagsAndFavorite} from './collection-tag-model.js';
import {scheduleDate} from './schedule-dates.js';
import {hasClassEnded,isInactiveClass,openPublishedAssignments} from '../shared/classes-data/class-projection.js';
import {nextScheduleBoundary} from '../shared/classes-data/scheduling.js';

export function organizationStatus(course, now=Date.now()) {
  if(course.publication_state==='draft')return 'draft';
  return course.starts_at!=null&&course.starts_at>now||classFilterStatus(course,now)==='inactive'?'inactive':'current';
}
export function classStartDate(course) {
  return course.starts_at==null?'':scheduleDate(course.starts_at,course.schedule_timezone);
}
export function semesterShortcuts(courses,dateFor=classStartDate) {
  const buckets=new Map();
  for(const course of courses){
    const date=dateFor(course);if(!date)continue;
    const year=date.slice(0,4),month=Number(date.slice(5,7));
    const [name,from,to]=month<5?['Spring','01-01','04-30']:month<8?['Summer','05-01','07-31']:['Fall','08-01','12-31'];
    buckets.set(`${year}-${from}`,{name:`${name} ${year}`,from:`${year}-${from}`,to:`${year}-${to}`});
  }
  return [...buckets.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([,bucket])=>bucket);
}
// Class terms follow the start date, falling back to the end for legacy undated classes.
function termDate(course){return classStartDate(course)||scheduleDate(course.ends_at,course.schedule_timezone,true);}
export function inactiveSemesterShortcuts(courses,now=Date.now()){
  return semesterShortcuts(courses.filter(course=>classFilterStatus(course,now)==='inactive'),termDate);
}
// Publication facet intentionally groups future published courses with published.
export function classFilterStatus(course,now=Date.now()){
  if(course.student_organization)return course.student_organization.active?'published':'inactive';
  if(course.publication_state==='draft')return 'draft';
  return course.read_only===true||course.inactive===true||isInactiveClass(course,now)?'inactive':'published';
}

// Warnings follow the same effective cutoff as the shared archival predicate.
// Keep persisted historical archives read-only, including pre-fix archives.
export function teacherGraceWarnings(course,now=Date.now()){
  if(course.publication_state!=='published'||course.student_organization||course.archived_at||course.read_only||course.inactive||!hasClassEnded(course,now))return [];
  return [...openPublishedAssignments(course,now)];
}
export function teacherClassBoundary(courses,now=Date.now()){
  const boundaries=[];
  for(const course of courses){
    if(course.publication_state!=='published'||course.archived_at||course.read_only||course.inactive)continue;
    if(course.ends_at!=null&&course.ends_at>now)boundaries.push(course.ends_at);
    else for(const {cutoff} of teacherGraceWarnings(course,now))boundaries.push(cutoff);
  }
  return nextScheduleBoundary(boundaries,now);
}
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value?value:'';
export function normalizeSort(value){
  return {key:['default','name','date','status'].includes(value?.key)?value.key:'default',direction:value?.direction==='desc'?'desc':'asc'};
}
export function nextSort(value,key){
  const current=normalizeSort(value);
  return current.key!==key?{key,direction:'asc'}:current.direction==='asc'?{key,direction:'desc'}:{key:'default',direction:'asc'};
}
export function sortBrowserItems(items,selection,level='classes'){
  const {key,direction}=normalizeSort(selection);
  if(key==='default')return [...items];
  const sign=direction==='asc'?1:-1;
  const date=item=>item.ends_at;
  const status=item=>item.student_organization?(item.student_organization.active?0:({future:1,past:2}[item.status]??3)):({draft:0,published:1}[item.publication_state]??2);
  return items.map((item,index)=>({item,index})).sort((a,b)=>{
    let cmp=0;
    if(key==='date'){
      const x=date(a.item),y=date(b.item);
      if(x==null||y==null)return x==null&&y==null?a.index-b.index:x==null?1:-1;
      cmp=Number(x)-Number(y);
    }else if(key==='name')cmp=String(a.item.name??a.item.title??'').localeCompare(String(b.item.name??b.item.title??''));
    else cmp=status(a.item)-status(b.item);
    return sign*cmp||a.index-b.index||String(a.item.id).localeCompare(String(b.item.id));
  }).map(entry=>entry.item);
}
export function organizerSelection(value,labels,view){
  const allowed=view==='teaching'?['draft','published','inactive']:['published','inactive'];
  const legacy=value?.tab;
  const legacyStatus=legacy==='current'?'published':legacy;
  const raw=Array.isArray(value?.statuses)?value.statuses:allowed.includes(legacyStatus)?[legacyStatus]:typeof legacy==='string'&&legacy.startsWith('label:')?[]:view==='teaching'?['draft','published']:['published'];
  const statuses=[...new Set(raw.filter(s=>allowed.includes(s)))];
  const available=new Set(labels.map(label=>label.id));
  const selected=Array.isArray(value?.tagIds)?value.tagIds:legacy?.startsWith?.('label:')?[legacy.slice(6)]:[];
  const from=date(value?.from),to=date(value?.to),custom=value?.range==='custom'&&from&&to&&from<=to;
  return {statuses,tagIds:[...new Set(selected.filter(id=>available.has(id)))],favoritesOnly:value?.favoritesOnly===true,
    range:custom?'custom':'all',from:custom?from:'',to:custom?to:'',tagsExpanded:value?.tagsExpanded===true,sort:Object.fromEntries(['classes','units','content'].map(level=>[level,normalizeSort(value?.sort?.[level])]))};
}
// Use the inclusive scheduled end date in the class timezone; no start/creation fallback.
export function classEndDate(course){
  return scheduleDate(course.ends_at,course.schedule_timezone,true);
}
export function relevantClassYears(courses,now=Date.now()){
  const years=[...new Set(courses.filter(course=>course.deleted_at==null&&classFilterStatus(course,now)==='inactive').map(course=>classEndDate(course).slice(0,4)).filter(Boolean))].sort((a,b)=>b.localeCompare(a)).slice(0,5);
  return years.length>1?years:[];
}
export function orderClassesByEnd(courses,order='desc'){
  const end=course=>course.ends_at==null?Infinity:Number(course.ends_at);
  return [...courses].sort((a,b)=>{
    const x=end(a),y=end(b);
    if(x!==y)return (x<y?-1:1)*(order==='asc'?1:-1);
    return String(a.id).localeCompare(String(b.id));
  });
}
export function nearestClassYear(year,years){
  const finite=years.filter(Boolean);
  if(!finite.length)return null;
  return finite.reduce((best,current)=>Math.abs(Number(current)-Number(year))<Math.abs(Number(best)-Number(year))?current:best);
}
export function organizedClasses(courses,selection,memberships,now=Date.now(),favorites=[],order='desc'){
  const favoriteIds=new Set(favorites),byClass=new Map();
  for(const m of memberships){if(!byClass.has(m.class_id))byClass.set(m.class_id,[]);byClass.get(m.class_id).push(m.label_id);}
  return orderClassesByEnd(courses.filter(course=>{
    if(course.deleted_at!=null)return false;
    if(!matchesTagsAndFavorite({tags:byClass.get(course.id)||[],favorite:favoriteIds.has(course.id)},{tags:selection.tagIds,favoritesOnly:selection.favoritesOnly}))return false;
    const status=classFilterStatus(course,now);
    if(selection.statuses.length&&!selection.statuses.includes(status))return false;
    if(!selection.statuses.includes('inactive')||selection.range!=='custom')return true;
    const end=classEndDate(course);
    return !!end&&end>=selection.from&&end<=selection.to;
  }),order);
}
export function openAssignmentCount(course,now=Date.now()) {
  if(course.student_organization)return course.student_organization.open_assignment_count;
  if(course.publication_state!=='published'||course.deleted_at!=null)return 0;
  return (course.units||[]).filter(unit=>unit.publication_state==='published'&&unit.deleted_at==null).flatMap(unit=>(unit.assignments||[]).filter(item=>item.deleted_at==null&&item.publication_state==='published'&&
    Math.max(course.starts_at??0,unit.starts_at??0,item.schedule_starts_at??item.release_at??0)<=now&&(item.closes_at==null||item.closes_at>now))).length;
}
