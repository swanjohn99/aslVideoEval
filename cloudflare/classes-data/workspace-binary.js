import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded,workspaceChecksum} from '../../shared/classes-data/workspace-binary-limits.js';
const headers={'Cache-Control':'private, no-store'};
const reply=(body,status=200)=>Response.json(body,{status,headers});
const fail=(code,message,status,extra={})=>reply({error:{code,message,...extra}},status);
const validId=value=>/^[a-f0-9-]{36}$/.test(value);
const revision=value=>value!==null&&/^(0|[1-9][0-9]*)$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)<Number.MAX_SAFE_INTEGER?Number(value):null;
const receipt=row=>({save_id:row.save_id,request_hash:row.checksum,committed_revision:row.revision,generation_id:row.save_id,accepted_at:row.accepted_at});
const head=row=>({binary_v2:true,revision:row.revision,generation_id:row.save_id,manifest_root_id:row.save_id,archive_catalog_revision:0,activity_epoch:0,policy_epoch:0});

export const binaryHead=(d,teacherId)=>d.one('SELECT * FROM workspace_v2_generations WHERE teacher_id=? ORDER BY revision DESC LIMIT 1',teacherId);
export const binaryHeadValue=head;
export async function handleBinaryWorkspace(req,route,d,storage,actor){
  const t=actor.id;
  const find=id=>d.one('SELECT * FROM workspace_v2_generations WHERE teacher_id=? AND save_id=?',t,id);
  const current=async()=>{const row=await binaryHead(d,t);return row?head(row):storage.readHead(actor);};
  const conflict=async()=>{const h=await current();return fail('WORKSPACE_CHANGED','Workspace revision changed.',409,{current_revision:h.revision,generation_id:h.generation_id});};
  if(route==='/workspace-v2/manifest'&&req.method==='GET')return reply(await current());
  const gen=/^\/workspace-v2\/generation\/([^/]+)(\/body)?$/.exec(route);
  if(gen&&req.method==='GET'){
    const row=await find(gen[1]);
    if(!gen[2])return reply({head:row?head(row):null});
    if(!row)return fail('NOT_FOUND','Generation unavailable.',404);
    const latest=await binaryHead(d,t);
    if(latest?.save_id!==row.save_id)return conflict();
    const parts=[];let size=0;
    for(let i=0;i<row.part_count;i++){
      const part=await d.one('SELECT compressed_data,total_parts FROM teacher_workspaces WHERE teacher_id=? AND revision=? AND part_number=?',t,row.revision,i);
      if(!part){if((await binaryHead(d,t))?.save_id!==row.save_id)return conflict();return fail('INVALID_DOCUMENT','Missing workspace part.',500);}
      if(part.total_parts!==row.part_count)return fail('INVALID_DOCUMENT','Workspace part count mismatch.',500);
      const bytes=new Uint8Array(part.compressed_data);size+=bytes.length;parts.push(bytes);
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
    rawReviewed!=='')return fail('INVALID_DOCUMENT','Invalid binary save metadata.',400);
  const replay=row=>row.checksum===checksum&&row.base_revision===base&&row.reviewed_revision===reviewed
    ?reply(receipt(row)):fail('SAVE_ID_REUSED','Save ID reused.',409);
  let previous=await find(id);if(previous)return replay(previous);
  let compressed;
  try{compressed=await readBounded(req.body,MAX_COMPRESSED_WORKSPACE_BYTES);}
  catch(error){if(error.code==='CHUNK_TOO_LARGE')return fail(error.code,error.message,413);throw error;}
  if(compressed.length<18||compressed[0]!==31||compressed[1]!==139||compressed[2]!==8||
    new DataView(compressed.buffer).getUint32(compressed.length-4,true)>MAX_JSON_WORKSPACE_BYTES||
    await workspaceChecksum(compressed)!==checksum)return fail('INVALID_DOCUMENT','Invalid gzip header, size trailer or checksum.',400);
  const expected=base;
  if((await current()).revision!==expected)return conflict();
  const count=Math.ceil(compressed.length/MAX_PART_SIZE);
  // Raw binary bind parameters. No base64, decompression, JSON parsing,
  // per-part digest, or business-rule reconciliation on this synthetic path.
  const now=Date.now();
  const statements=[d.sql('INSERT INTO workspace_v2_generations VALUES(?,?,?,?,?,?,?,?,?)',
    t,id,expected+1,base,null,checksum,compressed.length,count,now),
    d.sql('DELETE FROM teacher_workspaces WHERE teacher_id=?',t)];
  for(let i=0;i<count;i++){
    const part=compressed.slice(i*MAX_PART_SIZE,(i+1)*MAX_PART_SIZE);
    statements.push(d.sql('INSERT INTO teacher_workspaces (teacher_id,part_number,total_parts,revision,compressed_data,updated_at) VALUES(?,?,?,?,?,?)',t,i,count,expected+1,part.buffer,now));
  }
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
