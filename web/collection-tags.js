// Shared collection metadata primitives. Domain adapters own persistence and authorization.
export const sameTag=(a,b)=>String(a).toLocaleLowerCase()===String(b).toLocaleLowerCase();
export const tagKey=value=>String(value).trim().toLocaleLowerCase();
export function matchesTagsAndFavorite(entry,{tags=[],favoritesOnly=false}={}){
  const selected=new Set([...tags].map(tagKey));
  return (!favoritesOnly||!!entry.favorite)&&(!selected.size||(entry.tags||[]).some(tag=>selected.has(tagKey(tag))));
}
export function addTagValues(current,raw,{limit=12,maxLength=60}={}){
  const values=String(raw||'').split(',').map(value=>value.trim()).filter(Boolean);
  if(values.some(value=>value.length>maxLength))throw new Error('Each tag must be at most '+maxLength+' characters.');
  const tags=[...current];
  for(const value of values)if(!tags.some(tag=>sameTag(tag,value)))tags.push(value);
  if(tags.length>limit)throw new Error('Use at most '+limit+' tags.');
  return tags;
}
export function renderTagRow(host,tags,{disabled=false,onEdit}){
  host.replaceChildren();
  for(const value of tags||[]){
    const chip=document.createElement('span');chip.className='library-tag-chip';chip.textContent=value;host.append(chip);
  }
  const button=document.createElement('button');button.type='button';button.className='quiet library-edit-tags';button.textContent='Edit tags';button.disabled=disabled;
  button.setAttribute('aria-haspopup','dialog');button.onclick=()=>onEdit(button);host.append(button);
}
export function renderTagChoices(host,{known,draft,disabled=false,limit=12,onChange}){
  const unique=new Map();
  for(const tag of [...known,...draft])if(!unique.has(tagKey(tag)))unique.set(tagKey(tag),tag);
  host.replaceChildren();
  for(const tag of [...unique.values()].sort((a,b)=>a.localeCompare(b))){
    const checked=draft.some(value=>sameTag(value,tag)),button=document.createElement('button');
    button.type='button';button.className='secondary';button.textContent=(checked?'✓ ':'')+tag;button.dataset.tagValue=tag;
    button.setAttribute('aria-pressed',String(checked));button.disabled=disabled||(!checked&&draft.length>=limit);
    button.onclick=()=>{onChange(checked?draft.filter(value=>!sameTag(value,tag)):[...draft,tag]);[...host.children].find(el=>el.dataset.tagValue===tag)?.focus();};
    host.append(button);
  }
}
export function positionTagPopover(pop,anchor){
  const rect=anchor.getBoundingClientRect();pop.showPopover();
  const width=pop.offsetWidth,height=pop.offsetHeight;
  pop.style.left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12))+'px';
  pop.style.top=Math.max(12,Math.min(rect.bottom+8,window.innerHeight-height-12))+'px';
  pop.querySelector('button')?.focus({preventScroll:true});
}
export function tagFilterButton({tag,count,key=tagKey(tag),selected,onToggle}){
  const button=document.createElement('button');button.type='button';button.className='secondary';button.dataset.tag=key;
  button.setAttribute('aria-pressed',String(selected));button.setAttribute('aria-label',tag+' ('+count+')');
  button.append(document.createTextNode(tag));const number=document.createElement('span');number.className='tag-count';number.textContent=String(count);button.append(number);
  button.onclick=onToggle;return button;
}
export function configureFavoriteButton(button,{favorite,disabled=false,onToggle,noun='entry'}){
  button.type='button';button.classList.add('secondary','teaching-library-favorite');button.textContent=favorite?'★':'☆';
  button.setAttribute('aria-label',favorite?'Remove favorite':'Favorite '+noun);button.setAttribute('aria-pressed',String(!!favorite));
  button.disabled=disabled;button.onclick=onToggle;return button;
}
