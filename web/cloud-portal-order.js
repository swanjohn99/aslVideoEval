// Legacy class ordering is creation-newest-first; the shared organizer supplies its own order.
const descending = (entries, field) => [...entries].sort((a, b) =>
  (Number(b[field]) || 0) - (Number(a[field]) || 0)||String(a.id).localeCompare(String(b.id)));

export function orderClassesNewestFirst(classes,{preserveClassOrder=false}={}) {
  return (preserveClassOrder?classes:descending(classes, 'created_at')).map(course => ({
    ...course,
    units: descending(course.units, 'position').map(unit => ({
      ...unit,
      lessons: descending(unit.lessons||[], 'position'),
      assignments: descending(unit.assignments, 'position'),
    })),
  }));
}

// Dashboard projection keeps search expansion separate from ordinary expansion.
export function readClassPeriods(saved) {
  const defaults=['current','future'];
  if(!Array.isArray(saved))return new Set(defaults);
  const valid=saved.filter(value=>['current','future','past','archived'].includes(value));
  return new Set(saved.length&&!valid.length?defaults:valid);
}

export function searchTeachingClasses(courses,periods,search='',tagNames=()=>[]) {
  const query=String(search).trim().toLocaleLowerCase();
  const matches=value=>Boolean(query)&&String(value??'').toLocaleLowerCase().includes(query);
  const results=[];
  for(const course of courses){
    if(!periods.has(course.archived_at?'archived':course.status||'current'))continue;
    const title=matches(course.name)||tagNames(course).some(matches);
    const units=new Map();
    let count=Number(title);
    if(query)for(const unit of course.units||[]){
      const unitTitle=matches(unit.title);
      const content=unit.content_items?.length?unit.content_items:[...(unit.lessons||[]),...(unit.assignments||[])];
      const items=new Set(content.flatMap(item=>[item,...(item.replacement_children||[])]).filter(item=>matches(item.title)).map(item=>item.id));
      for(const item of unit.content_items||[])if(item.replacement_children?.some(child=>items.has(child.id)))items.add(item.id);
      if(unitTitle||items.size)units.set(unit.id,{title:unitTitle,items});
      count+=Number(unitTitle)+items.size;
    }
    if(!query||count)results.push({course,title,units,count});
  }
  return results;
}

export function branchExpanded(ordinary,overrides,id,searching,matchedDescendant) {
  return searching?(overrides.get(id)??Boolean(matchedDescendant)):ordinary.has(id);
}

export function setBranchExpanded(ordinary,overrides,id,searching,expanded) {
  if(searching)overrides.set(id,expanded);
  else if(expanded)ordinary.add(id);
  else ordinary.delete(id);
}

// The caller supplies the full owned-class list, not the filtered dashboard.
export function findCurrentClassNameMatch(courses, name, {excludeId=null, lifecycleActive=false, now=Date.now()}={}) {
  const normalize = value => String(value ?? '').trim().toLowerCase();
  const target = normalize(name);
  if (!target) return undefined;
  return courses.find(course => course.id !== excludeId &&
    course.deleted_at == null && course.archived_at == null &&
    (!lifecycleActive || course.publication_state !== 'draft') &&
    (course.starts_at == null || course.starts_at <= now) &&
    (course.ends_at == null || course.ends_at > now) &&
    normalize(course.name) === target);
}
