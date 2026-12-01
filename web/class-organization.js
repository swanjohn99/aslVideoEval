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
export function organizerSelection(value,labels,view) {
  const tab=typeof value?.tab==='string'?value.tab:'current';
  return {tab:['current','inactive',...(view==='teaching'?['draft']:[]),...labels.map(label=>'label:'+label.id)].includes(tab)?tab:'current',
    period:['all','past','future'].includes(value?.period)?value.period:'all',
    from:/^\d{4}-\d{2}-\d{2}$/.test(value?.from)?value.from:'',to:/^\d{4}-\d{2}-\d{2}$/.test(value?.to)?value.to:''};
}
export function organizedClasses(courses,selection,memberships,now=Date.now()) {
  return courses.filter(course=>{
    if(course.deleted_at!=null)return false;
    const status=organizationStatus(course,now);
    if(selection.tab.startsWith('label:'))return memberships.some(m=>m.label_id===selection.tab.slice(6)&&m.class_id===course.id);
    if(status!==selection.tab)return false;
    if(status!=='inactive')return true;
    if(selection.period==='past'&&!(course.ends_at!=null&&course.ends_at<=now))return false;
    if(selection.period==='future'&&!(course.starts_at!=null&&course.starts_at>now))return false;
    const start=classStartDate(course);
    return (!selection.from||start&&start>=selection.from)&&(!selection.to||start&&start<=selection.to);
  }).sort((a,b)=>(Number(b.created_at)||0)-(Number(a.created_at)||0)||String(a.id).localeCompare(String(b.id)));
}
export function openAssignmentCount(course,now=Date.now()) {
  if(course.publication_state!=='published'||course.deleted_at!=null)return 0;
  return (course.units||[]).filter(unit=>unit.publication_state==='published'&&unit.deleted_at==null).flatMap(unit=>(unit.assignments||[]).filter(item=>item.deleted_at==null&&item.publication_state==='published'&&
    Math.max(course.starts_at??0,unit.starts_at??0,item.schedule_starts_at??item.release_at??0)<=now&&(item.closes_at==null||item.closes_at>now))).length;
}
