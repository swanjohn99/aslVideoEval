// Studio is a published-content workspace, not the Classes authoring surface.
export const studioUnits=course=>course?.units||[];
export function studioReleaseFilter(dashboard){
  const active=!!dashboard?.content_lifecycle_active;
  const visible=item=>!active||(item.publication_state!=='draft'&&item.deleted_at==null);
  if(!dashboard?.classes_teaching)return dashboard;
  const classes=dashboard.classes_teaching.filter(visible).map(course=>({...course,units:studioUnits(course).filter(visible).map(unit=>{
    const assignments=(unit.assignments||[]).filter(item=>visible(item)&&item.released!==false&&item.release_at!==null);
    const lessons=(unit.lessons||[]).filter(visible);
    const ids=new Set([...assignments.map(a=>'assignment:'+a.id),...lessons.map(l=>'lesson:'+l.id)]);
    return {...unit,assignments,lessons,content_items:(unit.content_items||[]).filter(item=>ids.has(item.kind+':'+item.id)).map(item=>({...item,...(item.replacement_children?{replacement_children:item.replacement_children.filter(child=>ids.has('assignment:'+child.id))}:{})}))};
  })}));
  return {...dashboard,classes_teaching:classes};
}
