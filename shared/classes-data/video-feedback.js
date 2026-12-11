import {array,object,id,fail,own,oneOf,string} from './contracts.js';

// Keep the legacy Evaluation entry shape. Optional status is for instructional drafts.
export function validateVideoFeedback(entries){
  const seen=new Set();
  array(entries,entry=>{
    object(entry,'feedback entry');id(entry.id,'feedback ID');
    if(seen.has(entry.id))fail('Duplicate feedback ID');
    seen.add(entry.id);
    if(!Number.isFinite(entry.start)||entry.start<0||!Number.isFinite(entry.end)||entry.end<entry.start)
      fail('Invalid feedback timestamp');
    if(own(entry,'status'))oneOf(entry.status,['draft','published'],'feedback status');
    for(const key of ['purpose','category','label','note','private_note','clip_subtitle'])
      if(own(entry,key))string(entry[key],key);
    array(entry.clips,clip=>{
      object(clip,'feedback clip');id(clip.id,'clip ID');id(clip.asset_id,'clip asset ID');
      for(const key of ['title','subtitle'])if(own(clip,key))string(clip[key],key);
      if(own(clip,'library_id')&&clip.library_id!==null)id(clip.library_id,'library ID');
    },'feedback clips',1);
  },'video feedback',500);
  return entries;
}

// Allowlist public fields; never forward private notes or unknown editor metadata.
export function publicVideoFeedback(entries){
  if(!Array.isArray(entries))return [];
  return entries.filter(entry=>entry&&entry.status!=='draft').map(entry=>{
    const {id,start,end,purpose,category,label,note,clip_subtitle}=entry;
    const result={id,start,end,clips:(entry.clips||[]).map(({id,asset_id,title,subtitle})=>({
      id,asset_id,...(title!==undefined?{title}:{}),...(subtitle!==undefined?{subtitle}:{})
    }))};
    for(const [key,value] of Object.entries({purpose,category,label,note,clip_subtitle}))
      if(value!==undefined)result[key]=value;
    return result;
  });
}
