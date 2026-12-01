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
