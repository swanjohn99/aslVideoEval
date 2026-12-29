// Exact render signatures, not security checks or persisted data.
export function renderSignature(value){
  try{return JSON.stringify(value)??null;}catch{return null;}
}

const ITEM_SUMMARY_KEYS=[
  'id','type','title','name','publication_state','starts_at','ends_at','closes_at',
  'grace_days','version','predecessor_id','group_id','definition_revision','library_id',
  'reuse_mode','source_deleted','source_chain','comments_private','expected_response_format',
  'response_mode_override','student_accommodations'
];
const UNIT_SUMMARY_KEYS=[
  'id','title','name','publication_state','starts_at','ends_at',
  'library_id','reuse_mode','source_deleted','source_chain'
];
const COURSE_SUMMARY_KEYS=[
  'id','title','name','revision','status','publication_state','starts_at','ends_at',
  'archived_at','read_only','inactive','favorite','tag_names','tags','schedule_timezone',
  'timezone','submission_deadline_time','deadline_time','library_id','reuse_mode',
  'source_deleted','source_chain','allow_video_comments','allow_text_comments',
  'allow_content_export','video_retention_days','student_organization','library_type',
  'asset_id','video_replaced_at','description'
];

const pickFields=(obj,keys)=>keys.map(k=>obj[k]??null);

function itemSummary(item){
  return [
    pickFields(item,ITEM_SUMMARY_KEYS),
    item.assessment?.type??null,
    Array.isArray(item.comments)?item.comments.length:0,
    Array.isArray(item.annotations)?item.annotations.length:0
  ];
}

function unitSummary(unit,match,unitExpanded){
  const m=match.units.get(unit.id);
  const open=unitExpanded(unit,m);
  const rawItems=unit.items||unit.content_items||[];
  return [
    pickFields(unit,UNIT_SUMMARY_KEYS),
    rawItems.length,
    open,
    Boolean(m?.title),
    open?[...(m?.items||[])]:[],
    open?rawItems.map(itemSummary):[]
  ];
}

function courseSummary(c,expanded,match,unitExpanded){
  const units=expanded?(c.units||[]).map(unit=>unitSummary(unit,match,unitExpanded)):[];
  return [pickFields(c,COURSE_SUMMARY_KEYS),c.units?.length??0,units];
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
