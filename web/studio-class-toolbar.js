import {tagFilterButton} from './collection-tags.js';

// Keep a single line of actual tag buttons. Measure rendered widths (including
// font/zoom changes) instead of assuming a fixed number of tags fits.
export function studioTagToolbar(host,{selection,labels,memberships,courses,favorites,change,disabled}){
  const button=(title,pressed,click)=>{const b=document.createElement('button');b.type='button';b.className='secondary small';b.textContent=title;b.setAttribute('aria-pressed',String(pressed));b.disabled=disabled;b.onclick=click;return b;};
  const line=document.createElement('div');line.className='studio-organizer-line teaching-library-tag-filters';
  const fixed=document.createElement('div');fixed.className='studio-organizer-fixed';
  const toggle=(values,value)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
  fixed.append(button('Current',!selection.inactive,()=>change({inactive:false})),button('Inactive',selection.inactive,()=>change({inactive:true})),
    button('☆ Favorites',selection.favoritesOnly,()=>change({favoritesOnly:!selection.favoritesOnly})));
  const tags=document.createElement('div');tags.className='studio-organizer-tags';tags.setAttribute('role','group');tags.setAttribute('aria-label','Filter classes by tags');
  const more=button('More tags',false,()=>{if(panel.matches(':popover-open'))panel.hidePopover();else{panel.showPopover();const r=more.getBoundingClientRect();panel.style.left=Math.max(8,Math.min(r.left,innerWidth-panel.offsetWidth-8))+'px';panel.style.top=Math.max(8,Math.min(r.bottom+4,innerHeight-panel.offsetHeight-8))+'px';panel.querySelector('button')?.focus();}});
  more.removeAttribute('aria-pressed');more.setAttribute('aria-haspopup','dialog');more.setAttribute('aria-expanded','false');
  const panel=document.createElement('div');panel.className='studio-organizer-overflow teaching-library-tag-filters';panel.setAttribute('popover','auto');panel.setAttribute('role','dialog');panel.setAttribute('aria-label','More class tags');
  panel.addEventListener('toggle',()=>more.setAttribute('aria-expanded',String(panel.matches(':popover-open'))));
  panel.addEventListener('keydown',event=>event.stopPropagation());
  const clear=button('Clear',false,()=>change({tagIds:[],favoritesOnly:false}));clear.removeAttribute('aria-pressed');clear.hidden=!selection.tagIds.length&&!selection.favoritesOnly;
  const ids=new Set(courses.map(c=>c.id));
  const ordered=[...labels].sort((a,b)=>Number(selection.tagIds.includes(b.id))-Number(selection.tagIds.includes(a.id)));
  const nodes=ordered.map(l=>{const count=memberships.filter(m=>m.label_id===l.id&&ids.has(m.class_id)).length;const n=tagFilterButton({tag:l.name,count,key:l.id,selected:selection.tagIds.includes(l.id),onToggle:()=>change({tagIds:toggle(selection.tagIds,l.id)})});n.disabled=disabled;return n;});
  line.append(fixed,tags,clear);host.replaceChildren(line,panel);
  const layout=()=>{
    if(!line.isConnected)return;
    // Read the available width while measuring every button in the same
    // styling context. Reserve the widest possible overflow count.
    tags.replaceChildren(...nodes,more);more.hidden=false;more.textContent='+'+nodes.length+' more';
    const gap=parseFloat(getComputedStyle(tags).columnGap)||0;
    const widths=nodes.map(n=>n.getBoundingClientRect().width);
    const available=tags.clientWidth;
    let used=0,fit=0;
    for(let i=0;i<nodes.length;i++){
      const next=used+(i?gap:0)+widths[i];
      if(next+(i===nodes.length-1?0:gap+more.getBoundingClientRect().width)>available)break;
      used=next;fit++;
    }
    tags.replaceChildren(...nodes.slice(0,fit),more);
    const rest=nodes.slice(fit);
    more.textContent='+'+rest.length+' more';more.hidden=!rest.length;
    if(!rest.length&&panel.matches(':popover-open'))panel.hidePopover();
    panel.replaceChildren(...rest);
  };
  layout();
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(layout):null;
  observer?.observe(line);observer?.observe(tags);
  return ()=>{observer?.disconnect();if(panel.matches(':popover-open'))panel.hidePopover();};
}
