// Deliberate allowlist: never pass request/review documents or exception text.
const ids=new Set(['operation_id','entity_id','workflow_id','closure_id','release_id','code','action','route']);
const numbers=new Set(['revision','hierarchy_revision','window_generation','workflow_generation','status','count','duration_ms']);
export function lifecycleLog(event,fields={}){
  const record={event};
  for(const [key,value] of Object.entries(fields)){
    if(ids.has(key)&&typeof value==='string'&&/^[\w:./-]{1,160}$/.test(value))record[key]=value;
    if(numbers.has(key)&&Number.isFinite(value))record[key]=value;
  }
  console.log(JSON.stringify(record));
}
export function lifecycleErrorCode(error){
  return /^[A-Z][A-Z_]{1,79}$/.test(error?.code||'')?error.code:'INTERNAL_ERROR';
}
export function lifecycleRoute(path){
  const known=new Set(['api','media','student','teacher','content','class','unit','lesson','assignment','classes','units','lessons','assignments',
    'lifecycle','capabilities','review','reviews','submit','final','attempts','reset','uploads','workflows','commit','complete','parts',
    'done','save','start','publication','cancel','written-response','configuration','class-labels','rich-text-attachments','thumbnails']);
  return path.split('/').map(part=>!part||known.has(part)?part:':id').join('/');
}
