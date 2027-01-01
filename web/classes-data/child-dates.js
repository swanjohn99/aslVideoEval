import {rebaseFutureSchedules,validateScheduleHierarchy} from '../../shared/classes-data/scheduling.js';

// Work only on schedule fields. Rendered units expose content_items, stored units use items.
export function planChildDates(course,target,fields={},now=Date.now()){
  const dates=({id,type,starts_at,ends_at,end_origin})=>({id,type,starts_at,ends_at,end_origin});
  const isClass=course.id===target.id;
  const root={...dates(course),timezone:course.timezone,units:[]};
  const units=isClass?course.units:[target];
  root.units=units.map(unit=>({...dates(unit),items:(unit.content_items??unit.items??[]).map(dates)}));
  const parent=isClass?root:root.units[0];
  if(isClass&&fields.timezone)rebaseFutureSchedules(root,course.timezone,fields.timezone,now);
  for(const key of ['starts_at','ends_at','timezone'])if(Object.hasOwn(fields,key))parent[key]=fields[key];
  const all=[],conflicts=[];
  // Check the parent first. A bad parent range cannot be fixed by removing child dates.
  const checkRoot={...root,units:[]};
  const checkUnit=unit=>({...unit,items:[]});
  validateScheduleHierarchy(isClass?checkRoot:{...checkRoot,units:[checkUnit(parent)]});
  function review(node,unit){
    if(node.starts_at==null&&node.ends_at==null)return;
    const entry={id:node.id,kind:node.type||'unit',start:node.starts_at,end:node.ends_at};
    all.push(entry);
    const branch=unit?{...unit,items:[node]}:checkUnit(node);
    try{validateScheduleHierarchy({...checkRoot,units:[branch]});}
    catch(error){
      if(error.code!=='INVALID_SCHEDULE')throw error;
      conflicts.push(entry);
      node.starts_at=node.ends_at=null;
    }
  }
  for(const unit of root.units){
    if(isClass)review(unit);
    // A reset unit now inherits the class range. Keep any items that fit it.
    for(const item of unit.items)review(item,unit);
  }
  return {all,conflicts};
}
