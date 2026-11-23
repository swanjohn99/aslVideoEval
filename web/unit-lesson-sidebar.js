// Shared ordering for teacher/student Studio unit lessons.
// Assignments retain their existing activity-based grouping separately.
export function unitTeachingEntries({classes=[],lessons=[],unitVideos=[]}={}) {
  const groups=new Map();
  classes.forEach((course,classIndex)=>(course.units||[]).forEach((unit,unitIndex)=>{
    groups.set(String(unit.id),{classIndex,unitIndex,className:course.name,unitName:unit.title});
  }));
  const entries=[
    ...lessons.filter(lesson=>lesson && (lesson.asset_id||lesson.pending_job_id||
      (Array.isArray(lesson.description)&&lesson.description.length))).map(item=>({type:'lesson',item})),
    ...unitVideos.map(item=>({type:'unit',item}))
  ];
  const group=entry=>groups.get(String(entry.item.unit_id))||{
    classIndex:Number.MAX_SAFE_INTEGER,unitIndex:Number.MAX_SAFE_INTEGER,
    className:entry.item.course_name||'',unitName:entry.item.unit_title||''
  };
  entries.sort((a,b)=>{
    const x=group(a),y=group(b);
    return x.classIndex-y.classIndex||x.unitIndex-y.unitIndex||
      x.className.localeCompare(y.className)||x.unitName.localeCompare(y.unitName)||
      String(a.item.unit_id).localeCompare(String(b.item.unit_id))||
      (a.type==='lesson'?0:1)-(b.type==='lesson'?0:1)||
      (a.type==='lesson'
        ? (Number(a.item.position)||0)-(Number(b.item.position)||0)
        : (Number(a.item.created_at)||0)-(Number(b.item.created_at)||0))||
      String(a.item.id).localeCompare(String(b.item.id));
  });
  return entries;
}
export function adjacentUnitEntry(entries,currentId,direction){
  const index=entries.findIndex(entry=>String(entry.item.id)===String(currentId));
  if(index<0)return null;
  const unitId=entries[index].item.unit_id;
  for(let i=index+(direction<0?-1:1);i>=0&&i<entries.length;i+=direction<0?-1:1){
    if(entries[i].item.unit_id!==unitId)return null;
    return entries[i];
  }
  return null;
}
