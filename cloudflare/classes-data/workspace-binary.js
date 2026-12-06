import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded,workspaceChecksum} from '../../shared/classes-data/workspace-binary-limits.js';
const headers={'Cache-Control':'private, no-store'};
const reply=(body,status=200)=>Response.json(body,{status,headers});
const fail=(code,message,status,extra={})=>reply({error:{code,message,...extra}},status);
const validId=value=>/^[a-f0-9-]{36}$/.test(value);
const revision=value=>value!==null&&/^(0|[1-9][0-9]*)$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)<Number.MAX_SAFE_INTEGER?Number(value):null;
const receipt=row=>({save_id:row.save_id,request_hash:row.checksum,committed_revision:row.revision,generation_id:row.save_id,accepted_at:row.accepted_at});
const head=row=>({binary_v2:true,revision:row.revision,generation_id:row.save_id,manifest_root_id:row.save_id,archive_catalog_revision:0,activity_epoch:0,policy_epoch:0});

export async function binaryHead(d,teacherId){
  // Parts are authoritative; receipts identify the current payload, not historical versions.
  const row=await d.one('SELECT r.*,p.revision AS part_revision,p.total_parts AS current_parts FROM teacher_workspaces p LEFT JOIN teacher_workspace_receipts r ON r.teacher_id=p.teacher_id AND r.revision=p.revision WHERE p.teacher_id=? AND p.part_number=0',teacherId);
  if(row&&(!row.save_id||row.part_count!==row.current_parts))throw new Error('Current workspace has no matching receipt; explicit migration required');
  if(!row&&await d.one('SELECT part_number FROM teacher_workspaces WHERE teacher_id=? LIMIT 1',teacherId))throw new Error('Current workspace missing part zero');
  return row;
}
export const binaryHeadValue=head;
export async function handleBinaryWorkspace(req,route,d,storage,actor){
  const t=actor.id;
  const find=id=>d.one('SELECT * FROM teacher_workspace_receipts WHERE teacher_id=? AND save_id=?',t,id);
  const current=async()=>{const row=await binaryHead(d,t);return row?head(row):storage.readHead(actor);};
  const conflict=async()=>{const h=await current();return fail('WORKSPACE_CHANGED','Workspace revision changed.',409,{current_revision:h.revision,generation_id:h.generation_id});};
  if(route==='/workspace-v2/manifest'&&req.method==='GET')return reply(await current());
  const gen=/^\/workspace-v2\/generation\/([^/]+)(\/body)?$/.exec(route);
  if(gen&&req.method==='GET'){
    const row=await binaryHead(d,t);
    if(!row||row.save_id!==gen[1]){
      if(await find(gen[1]))return conflict(); // old receipts exist, old payloads do not
      return gen[2]?fail('FORBIDDEN','Generation unavailable.',403):reply({head:null});
    }
    if(!gen[2])return reply({head:head(row)});
    const parts=[];let size=0;
    for(let i=0;i<row.part_count;i++){
      const part=await d.one('SELECT compressed_data,total_parts FROM teacher_workspaces WHERE teacher_id=? AND revision=? AND part_number=?',t,row.revision,i);
      if(!part){
        if((await binaryHead(d,t))?.save_id!==row.save_id)return conflict();
        return fail('INVALID_DOCUMENT','Missing workspace part.',500);
      }
      const bytes=new Uint8Array(part.compressed_data);
      if(part.total_parts!==row.part_count||bytes.length!==Math.min(MAX_PART_SIZE,row.compressed_bytes-i*MAX_PART_SIZE))return fail('INVALID_DOCUMENT','Invalid workspace part.',500);
      size+=bytes.length;parts.push(bytes);
    }
    if(size!==row.compressed_bytes)return fail('INVALID_DOCUMENT','Workspace size mismatch.',500);
    return new Response(new Blob(parts),{headers:{...headers,'Content-Type':'application/octet-stream','X-Workspace-SHA256':row.checksum}});
  }
  const save=/^\/workspace-v2\/save\/([^/]+)$/.exec(route);
  if(!save||!validId(save[1]))return fail('NOT_FOUND','Binary workspace endpoint unavailable.',404);
  const id=save[1];
  if(req.method==='GET'){const row=await find(id);return reply({receipt:row?receipt(row):null});}
  if(req.method!=='POST')return fail('METHOD_NOT_ALLOWED','Method not allowed.',405);
  const checksum=req.headers.get('X-Workspace-SHA256');
  const base=revision(req.headers.get('X-Base-Revision'));
  const rawReviewed=req.headers.get('X-Reviewed-Revision');
  const reviewed=rawReviewed===''?null:revision(rawReviewed);
  if(req.headers.get('Content-Type')!=='application/octet-stream'||!checksum||!/^[0-9a-f]{64}$/.test(checksum)||base===null||
    rawReviewed===null||(rawReviewed!==''&&(reviewed===null||reviewed<base)))return fail('INVALID_DOCUMENT','Invalid binary save metadata.',400);
  const replay=row=>row.checksum===checksum&&row.base_revision===base&&row.reviewed_revision===reviewed
    ?reply(receipt(row)):fail('SAVE_ID_REUSED','Save ID reused.',409);
  let previous=await find(id);if(previous)return replay(previous);
  let compressed;
  try{compressed=await readBounded(req.body,MAX_COMPRESSED_WORKSPACE_BYTES);}
  catch(error){if(error.code==='CHUNK_TOO_LARGE')return fail(error.code,error.message,413);throw error;}
  if(compressed.length<18||compressed[0]!==31||compressed[1]!==139||compressed[2]!==8||
    new DataView(compressed.buffer).getUint32(compressed.length-4,true)>MAX_JSON_WORKSPACE_BYTES||
    await workspaceChecksum(compressed)!==checksum)return fail('INVALID_DOCUMENT','Invalid gzip header, size trailer or checksum.',400);
  const expected=reviewed??base;
  if((await current()).revision!==expected)return conflict();
  const count=Math.ceil(compressed.length/MAX_PART_SIZE);
  // Raw binary bind parameters. No base64, decompression, JSON parsing,
  // per-part digest, or business-rule reconciliation on this synthetic path.
  const updatedAt=Date.now();
  const statements=[d.sql('INSERT INTO teacher_workspace_receipts(teacher_id,save_id,revision,base_revision,reviewed_revision,checksum,compressed_bytes,part_count,accepted_at) VALUES(?,?,?,?,?,?,?,?,?)',
    t,id,expected+1,base,reviewed,checksum,compressed.length,count,updatedAt)];
  for(let i=0;i<count;i++){
    const part=compressed.slice(i*MAX_PART_SIZE,(i+1)*MAX_PART_SIZE);
    statements.push(d.sql('INSERT INTO teacher_workspaces(teacher_id,part_number,total_parts,revision,compressed_data,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(teacher_id,part_number) DO UPDATE SET total_parts=excluded.total_parts,revision=excluded.revision,compressed_data=excluded.compressed_data,updated_at=excluded.updated_at',t,i,count,expected+1,part.buffer,updatedAt));
  }
  statements.push(d.sql('DELETE FROM teacher_workspaces WHERE teacher_id=? AND part_number>=?',t,count));
  try{await d.batch(statements);}
  catch(error){
    previous=await find(id);if(previous)return replay(previous);
    if(/workspace revision changed|UNIQUE constraint/i.test(String(error)))return conflict();
    if(/workspace writes disabled/i.test(String(error)))return fail('RETRYABLE','Workspace writes disabled.',503);
    throw error;
  }
  const committed=await find(id);
  if(!committed)throw new Error('Missing committed binary workspace receipt');
  return reply(receipt(committed));
}
