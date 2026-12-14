// Exact render signatures, not security checks or persisted data.
export function renderSignature(value){
  try{return JSON.stringify(value)??null;}catch{return null;}
}

// Include search matches and expansion for every visible branch. Controllers
// also supply their own permission, activity, time and preference context.
export function classMatchSignature(match,{searching,expanded,unitExpanded,context}){
  const units=expanded?(match.course.units||[]).map(unit=>{
    const m=match.units.get(unit.id),open=unitExpanded(unit,m);
    return [unit.id,open,Boolean(m?.title),open?[...(m?.items||[])]:[]];
  }):[];
  return renderSignature([match.course,Boolean(match.title),searching,expanded,units,context]);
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
