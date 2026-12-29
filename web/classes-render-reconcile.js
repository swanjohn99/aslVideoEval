// Exact render signatures, not security checks or persisted data.
export function renderSignature(value){
  try{return JSON.stringify(value)??null;}catch{return null;}
}

function itemSummary(item){
  return [
    item.id,item.type,item.title??item.name??'',item.publication_state??'',
    item.starts_at??null,item.ends_at??null,item.closes_at??null,item.grace_days??0,
    item.version??null,item.predecessor_id??null,item.group_id??null,
    item.definition_revision??null,item.library_id??null,item.reuse_mode??null,
    item.source_deleted??false,item.source_chain??null,item.comments_private??null,
    item.expected_response_format??null,item.response_mode_override??null,
    item.assessment?.type??null,
    Array.isArray(item.comments)?item.comments.length:0,
    Array.isArray(item.annotations)?item.annotations.length:0,
    item.student_accommodations??null
  ];
}

function courseSummary(c,expanded,match,unitExpanded){
  const units=expanded?(c.units||[]).map(unit=>{
    const m=match.units.get(unit.id),open=unitExpanded(unit,m);
    const items=open?(unit.items||unit.content_items||[]).map(itemSummary):[];
    return [
      unit.id,unit.title??unit.name??'',unit.publication_state??'',
      unit.starts_at??null,unit.ends_at??null,unit.library_id??null,
      unit.reuse_mode??null,unit.source_deleted??false,unit.source_chain??null,
      (unit.items||unit.content_items||[]).length,open,Boolean(m?.title),
      open?[...(m?.items||[])]:[],items
    ];
  }):[];
  return [
    c.id,c.title??c.name??'',c.revision??null,c.status??'',c.publication_state??'',
    c.starts_at??null,c.ends_at??null,c.archived_at??null,c.read_only??false,c.inactive??false,
    c.favorite??false,c.tag_names??c.tags??null,c.schedule_timezone??c.timezone??null,
    c.submission_deadline_time??c.deadline_time??null,c.library_id??null,c.reuse_mode??null,
    c.source_deleted??false,c.source_chain??null,c.allow_video_comments??null,
    c.allow_text_comments??null,c.allow_content_export??null,c.video_retention_days??null,
    c.student_organization??null,c.library_type??null,c.asset_id??null,c.video_replaced_at??null,
    c.description??null,c.units?.length??0,units
  ];
}

// Include search matches and expansion for every visible branch. Controllers
// also supply their own permission, activity, time and preference context.
export function classMatchSignature(match,{searching,expanded,unitExpanded,context}){
  return renderSignature([courseSummary(match.course,expanded,match,unitExpanded),Boolean(match.title),searching,expanded,context]);
}

// Only move or remove nodes that need it. A no-op render performs no writes
// to the children. Native moveBefore preserves focus when available.
export function reconcileChildren(host,children){
  const wanted=new Set(children);
  for(const child of Array.from(host.childNodes))if(!wanted.has(child))child.remove();
  let cursor=host.firstChild;
  for(const child of children){
    if(child===cursor){cursor=cursor.nextSibling;continue;}
    if(child.parentNode===host&&typeof host.moveBefore==='function'&&host.isConnected)host.moveBefore(child,cursor);
    else host.insertBefore(child,cursor);
  }
}

// Cache only the currently displayed cards, and never reuse a card whose
// renderer, scope or complete input signature has changed.
export function reconcileClassEntries(previous,results,{signatureFor,build}){
  const next=new Map(),nodes=[];
  for(const match of results){
    const id=match.course.id,signature=signatureFor?signatureFor(match):null;
    const old=previous.get(id);
    const node=signature!=null&&old?.signature===signature?old.node:build(match);
    next.set(id,{signature,node});nodes.push(node);
  }
  return {entries:next,nodes};
}
