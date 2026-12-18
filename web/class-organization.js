import {matchesTagsAndFavorite} from './collection-tag-model.js';
import {scheduleDate} from './schedule-dates.js';
import {hasClassEnded,isInactiveClass,openPublishedAssignments} from '../shared/classes-data/class-projection.js';
import {nextScheduleBoundary} from '../shared/classes-data/scheduling.js';

/**
 * @typedef {import('../shared/classes-data/scheduling.js').ScheduledItem & {
 *   id?:string, title?:string, publication_state:string, deleted_at?:number|null,
 *   schedule_starts_at?:number|null, release_at?:number|null}} AssignmentRow
 * @typedef {import('../shared/classes-data/scheduling.js').ScheduleBounds & {
 *   id?:string, name?:string, title?:string, timezone?:string, schedule_timezone?:string,
 *   status?:string, publication_state?:string, deleted_at?:number|null,
 *   archived_at?:number|null, read_only?:boolean, inactive?:boolean,
 *   student_organization?:{active:boolean, open_assignment_count:number},
 *   units?:Array<BrowserRow & {publication_state:string}>, content_items?:BrowserRow[],
 *   items?:AssignmentRow[], assignments?:AssignmentRow[]}} BrowserRow
 * @typedef {{key:string, direction:'asc'|'desc'}} Sort
 * @typedef {{statuses:string[], tagIds:string[], favoritesOnly:boolean, tagsExpanded:boolean,
 *   range:string, from:string, to:string, sort:Record<string,Sort>}} Selection
 * @typedef {{tab?:string, statuses?:string[], tagIds?:string[], favoritesOnly?:boolean,
 *   tagsExpanded?:boolean, range?:string, from?:string, to?:string,
 *   sort?:Record<string,{key?:string,direction?:string}>}} Preferences
 */

/**
 * @param {BrowserRow} course
 * @returns {string}
 */
export function classStartDate(course) {
  return course.starts_at==null?'':scheduleDate(course.starts_at,course.schedule_timezone);
}
// Publication facet intentionally groups future published courses with published.
/**
 * @param {BrowserRow} course
 * @param {number} [now]
 * @returns {'draft'|'published'|'inactive'}
 */
export function classFilterStatus(course,now=Date.now()){
  if(course.student_organization)return course.student_organization.active?'published':'inactive';
  if(course.publication_state==='draft')return 'draft';
  return course.read_only===true||course.inactive===true||isInactiveClass(course,now)?'inactive':'published';
}

// Warnings follow the same effective cutoff as the shared archival predicate.
// Keep persisted historical archives read-only, including pre-fix archives.
/**
 * @param {BrowserRow} course
 * @param {number} [now]
 * @returns {Array<{unitId:string,itemId:string,cutoff:number|null}>}
 */
export function teacherGraceWarnings(course,now=Date.now()){
  if(course.publication_state!=='published'||course.student_organization||course.archived_at||course.read_only||course.inactive||!hasClassEnded(course,now))return [];
  return [...openPublishedAssignments(course,now)];
}
/**
 * @param {BrowserRow[]} courses
 * @param {number} [now]
 * @returns {number|null}
 */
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
/**
 * @param {{key?:string,direction?:string}|null} value
 * @returns {Sort}
 */
export function normalizeSort(value){
  return {key:['default','name','date','status'].includes(value?.key)?value.key:'default',direction:value?.direction==='desc'?'desc':'asc'};
}
/**
 * @param {Sort|null} value
 * @param {string} key
 * @returns {Sort}
 */
export function nextSort(value,key){
  const current=normalizeSort(value);
  return current.key!==key?{key,direction:'asc'}:current.direction==='asc'?{key,direction:'desc'}:{key:'default',direction:'asc'};
}
/**
 * Level is selected by the caller. Older calls may pass the level as a third argument.
 * @template {BrowserRow} T
 * @overload
 * @param {T[]} items
 * @param {Sort|null} selection
 * @param {string} [level]
 * @returns {T[]}
 */
/**
 * @template {BrowserRow} T
 * @param {T[]} items
 * @param {Sort|null} selection
 * @returns {T[]}
 */
export function sortBrowserItems(items,selection){
  const {key,direction}=normalizeSort(selection);
  if(key==='default')return [...items];
  const sign=direction==='asc'?1:-1;
  const date=item=>item.ends_at;
  const status=item=>item.student_organization?(item.student_organization.active?0:({future:1,past:2}[item.status]??3)):({draft:0,published:1}[item.publication_state]??2);
  return items.map((item,index)=>({item,index})).sort((a,b)=>{
    let cmp;
    if(key==='date'){
      const x=date(a.item),y=date(b.item);
      if(x==null||y==null)return x==null&&y==null?a.index-b.index:x==null?1:-1;
      cmp=Number(x)-Number(y);
    }else if(key==='name')cmp=String(a.item.name??a.item.title??'').localeCompare(String(b.item.name??b.item.title??''));
    else cmp=status(a.item)-status(b.item);
    return sign*cmp||a.index-b.index||String(a.item.id).localeCompare(String(b.item.id));
  }).map(entry=>entry.item);
}
/**
 * @param {Preferences|null} value
 * @param {{id:string}[]} labels
 * @param {string} view
 * @returns {Selection}
 */
export function organizerSelection(value,labels,view){
  const {tab,statuses,tagIds,favoritesOnly,tagsExpanded,range,from,to,sort}=value??{};
  const defaults=view==='teaching'?['draft','published']:['published'];
  const allowed=[...defaults,'inactive'];
  const status=tab==='current'?'published':tab;
  const labelTab=typeof tab==='string'&&tab.startsWith('label:');
  let selectedStatuses=statuses;
  if(!Array.isArray(statuses)){
    selectedStatuses=labelTab?[]:defaults;
    if(allowed.includes(status))selectedStatuses=[status];
  }
  const selectedTags=Array.isArray(tagIds)?tagIds:labelTab?[tab.slice(6)]:[];
  const available=new Set(labels.map(label=>label.id));
  const custom=range==='custom'&&date(from)&&date(to)&&from<=to;
  return {
    statuses:[...new Set(selectedStatuses.filter(s=>allowed.includes(s)))],
    tagIds:[...new Set(selectedTags.filter(id=>available.has(id)))],
    favoritesOnly:favoritesOnly===true,
    ...(custom?{range,from,to}:{range:'all',from:'',to:''}),
    tagsExpanded:tagsExpanded===true,
    sort:Object.fromEntries(['classes','units','content'].map(level=>[level,normalizeSort(sort?.[level])]))
  };
}
// Use the inclusive scheduled end date in the class timezone; no start/creation fallback.
/**
 * @param {BrowserRow} course
 * @returns {string}
 */
export function classEndDate(course){
  return scheduleDate(course.ends_at,course.schedule_timezone,true);
}
/**
 * @param {BrowserRow[]} courses
 * @param {number} [now]
 * @returns {string[]}
 */
export function relevantClassYears(courses,now=Date.now()){
  const years=[...new Set(courses.filter(course=>course.deleted_at==null&&classFilterStatus(course,now)==='inactive').map(course=>classEndDate(course).slice(0,4)).filter(Boolean))].sort((a,b)=>b.localeCompare(a)).slice(0,5);
  return years.length>1?years:[];
}
/**
 * @template {BrowserRow} T
 * @param {T[]} courses
 * @param {string} [order]
 * @returns {T[]}
 */
export function orderClassesByEnd(courses,order='desc'){
  const end=course=>course.ends_at==null?Infinity:Number(course.ends_at);
  return [...courses].sort((a,b)=>{
    const x=end(a),y=end(b);
    if(x!==y)return (x<y?-1:1)*(order==='asc'?1:-1);
    return String(a.id).localeCompare(String(b.id));
  });
}
/**
 * @param {string|number} year
 * @param {string[]} years
 * @returns {string|null}
 */
export function nearestClassYear(year,years){
  const finite=years.filter(Boolean);
  if(!finite.length)return null;
  return finite.reduce((best,current)=>Math.abs(Number(current)-Number(year))<Math.abs(Number(best)-Number(year))?current:best);
}
/**
 * @template {BrowserRow} T
 * @param {T[]} courses
 * @param {Selection} selection
 * @param {{class_id:string,label_id:string}[]} memberships
 * @param {number} [now]
 * @param {[favorites?:string[],order?:string]} options Optional positional arguments retained for existing callers.
 * @returns {T[]}
 */
export function organizedClasses(courses,selection,memberships,now=Date.now(),...options){
  const [favorites=[],order='desc']=options;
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
/**
 * @param {BrowserRow} course
 * @param {number} [now]
 * @returns {number}
 */
export function openAssignmentCount(course,now=Date.now()) {
  if(course.student_organization)return course.student_organization.open_assignment_count;
  if(course.publication_state!=='published'||course.deleted_at!=null)return 0;
  return (course.units||[]).filter(unit=>unit.publication_state==='published'&&unit.deleted_at==null).flatMap(unit=>(unit.assignments||[]).filter(item=>item.deleted_at==null&&item.publication_state==='published'&&
    Math.max(course.starts_at??0,unit.starts_at??0,item.schedule_starts_at??item.release_at??0)<=now&&(item.closes_at==null||item.closes_at>now))).length;
}
