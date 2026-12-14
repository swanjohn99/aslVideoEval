// Class Library uses the existing owner-scoped, revisioned gzip BLOB API.
import {exportBranchToLibrary,instantiateFromLibrary,freezeClassLinks,validateLibraryEntry} from '../../shared/classes-data/library-model.js';
import {MAX_PART_SIZE,MAX_JSON_WORKSPACE_BYTES,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
const base='/api/classes-data/teacher/library/';
const url=id=>base+encodeURIComponent(id);
async function checked(path,options={}){
  const request={credentials:'same-origin',cache:'no-store',...options};
  let response;
  try{response=await fetch(path,request);}
  catch(error){
    // The same save ID and bytes make retry safe if the first acknowledgment was lost.
    if(!options.method)throw error;
    response=await fetch(path,request);
  }
  if(!response.ok){
    const data=await response.json().catch(()=>({}));
    throw Object.assign(Error(data.error?.message||'Class Library request failed ('+response.status+').'),{code:data.error?.code,status:response.status});
  }
  return response;
}
export async function readLibraryEntry(id){
  const response=await checked(url(id));
  const revision=Number(response.headers.get('X-Library-Revision'));
  if(!response.headers.has('X-Library-Revision')||!Number.isSafeInteger(revision)||revision<1)throw Error('Invalid Library revision.');
  const zipped=await readBounded(response.body,MAX_PART_SIZE);
  const stream=new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  const raw=await readBounded(stream,MAX_JSON_WORKSPACE_BYTES);
  const entry=validateLibraryEntry(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)));
  if(entry.id!==id||entry.library_type!==response.headers.get('X-Library-Type'))throw Error('Library entry identity mismatch.');
  return {...entry,revision};
}
export async function listClassTemplates(){
  const response=await checked(base+'revisions?type=class');
  const {entries}=await response.json();
  if(!Array.isArray(entries))throw Error('Invalid Library manifest.');
  const result=[];
  // Bounded sequential downloads avoid loading every compressed template at once.
  for(const row of entries){
    const entry=await readLibraryEntry(row.entry_id);
    if(entry.library_type!=='class')throw Error('Invalid Class Library template.');
    result.push(entry);
  }
  return result.sort((a,b)=>a.title.localeCompare(b.title));
}
export async function saveLibraryEntry(entry){
  entry=validateLibraryEntry(entry);
  if(entry.library_type!=='class')throw Error('Class template required.');
  const raw=new TextEncoder().encode(JSON.stringify(entry));
  if(raw.byteLength>MAX_JSON_WORKSPACE_BYTES)throw Error('Class template is too large.');
  const zipped=await readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_PART_SIZE);
  const saveId=crypto.randomUUID();
  const response=await checked(url(entry.id),{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Library-Type':'class','X-Base-Revision':String(entry.revision),'X-Save-Id':saveId},body:zipped});
  const receipt=await response.json();
  if(receipt.entry_id!==entry.id||receipt.revision!==entry.revision+1||receipt.save_id!==saveId)throw Error('Library save not confirmed. Refresh before retrying.');
  return {...entry,revision:receipt.revision};
}
export async function saveClassTemplate(course,title){
  const entry=exportBranchToLibrary({...course,title},'class');
  return saveLibraryEntry(entry);
}
export async function deleteClassTemplate(entry){
  const saveId=crypto.randomUUID();
  const response=await checked(url(entry.id),{method:'DELETE',headers:{'X-Base-Revision':String(entry.revision),'X-Save-Id':saveId}});
  const receipt=await response.json();
  if(receipt.entry_id!==entry.id||receipt.deleted!==true||receipt.save_id!==saveId)throw Error('Library deletion not confirmed. Refresh before retrying.');
}
export async function materializeClassCopy(entry,{title,defaults={},readEntry=readLibraryEntry}={}){
  entry=validateLibraryEntry(entry);
  if(entry.library_type!=='class')throw Error('Class template required.');
  const librariesById=new Map();
  // Resolve only dependencies of the selected template; fail closed on missing references.
  const resolve=async(node,kind)=>{
    if(node.reuse_mode!=='link'&&node.source?.mode!=='link'&&!(node.library_id&&node.reuse_mode!=='copy'&&node.source?.mode!=='copy'))return node;
    const id=node.library_id;
    if(!librariesById.has(id))librariesById.set(id,await readEntry(id));
    const target=librariesById.get(id);
    if(target.id!==id||target.library_type!==kind)throw Error('Invalid linked Library dependency.');
    return target;
  };
  for(const unit of entry.units){
    const definition=await resolve(unit,'unit');
    for(const item of definition.items||[])await resolve(item,item.type);
  }
  const draft=await instantiateFromLibrary(entry,{mode:'copy',title,librariesById});
  // Do not introduce live links before the browser reconciliation path is implemented.
  const independent=freezeClassLinks(draft);
  return {...independent,...(defaults.timezone?{timezone:defaults.timezone}:{}),...(defaults.deadline_time?{deadline_time:defaults.deadline_time}:{})};
}
