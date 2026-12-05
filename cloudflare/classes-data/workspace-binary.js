import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded,workspaceChecksum} from '../../shared/classes-data/workspace-binary-limits.js';
const headers={'Cache-Control':'private, no-store'};
const reply=(body,status=200)=>Response.json(body,{status,headers});
const fail=(code,message,status,extra={})=>reply({error:{code,message,...extra}},status);
const validId=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value);
const revision=value=>value!==null&&/^(0|[1-9][0-9]*)$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)<Number.MAX_SAFE_INTEGER?Number(value):null;
const receipt=(row,checksum)=>({save_id:row.last_save_id,request_hash:checksum,committed_revision:row.revision,generation_id:row.last_save_id,accepted_at:row.updated_at});
const head=row=>({binary_v2:true,revision:row.revision,generation_id:row.last_save_id,manifest_root_id:row.last_save_id,archive_catalog_revision:0,activity_epoch:0,policy_epoch:0});

// Part zero is the authoritative metadata row. Do not read BLOBs on manifest checks.
export async function binaryHead(d,teacherId){
  const row=await d.one('SELECT revision,last_save_id,total_parts,updated_at FROM teacher_workspaces WHERE teacher_id=? AND part_number=0',teacherId);
  if(row&&(!validId(row.last_save_id)||!Number.isSafeInteger(row.revision)||row.revision<1||
    !Number.isInteger(row.total_parts)||row.total_parts<1||row.total_parts>Math.ceil(MAX_COMPRESSED_WORKSPACE_BYTES/MAX_PART_SIZE)))throw Error('Invalid binary workspace metadata');
  return row;
}
export const binaryHeadValue=head;
export async function handleBinaryWorkspace(req,route,d,storage,actor){
  const t=actor.id;
  const current=async()=>{const row=await binaryHead(d,t);return row?head(row):storage.readHead(actor);};
  const conflict=async()=>{const h=await current();return fail('WORKSPACE_CHANGED','Workspace revision changed.',409,{current_revision:h.revision,generation_id:h.generation_id});};
  // A single pinned read prevents mixing parts from concurrent replacements.
  async function readParts(row){
    const rows=await d.all('SELECT part_number,total_parts,compressed_data,updated_at FROM teacher_workspaces WHERE teacher_id=? AND revision=? AND last_save_id=? ORDER BY part_number',t,row.revision,row.last_save_id);
    if(rows.length!==row.total_parts){
      if((await binaryHead(d,t))?.last_save_id!==row.last_save_id)return null;
      throw Error('Missing workspace parts');
    }
    const parts=rows.map((part,i)=>{
      const bytes=new Uint8Array(part.compressed_data);
      if(part.part_number!==i||part.total_parts!==row.total_parts||part.updated_at!==row.updated_at||
        !bytes.length||bytes.length>MAX_PART_SIZE||(i<rows.length-1&&bytes.length!==MAX_PART_SIZE))throw Error('Invalid workspace parts');
      return bytes;
    });
    const size=parts.reduce((n,p)=>n+p.length,0);
    if(size>MAX_COMPRESSED_WORKSPACE_BYTES)throw Error('Invalid workspace size');
    const bytes=new Uint8Array(size);let offset=0;
    for(const part of parts){bytes.set(part,offset);offset+=part.length;}
    return {bytes,checksum:await workspaceChecksum(bytes)};
  }
  if(route==='/workspace-v2/manifest'&&req.method==='GET')return reply(await current());
  const gen=/^\/workspace-v2\/generation\/([^/]+)(\/body)?$/.exec(route);
  if(gen&&req.method==='GET'){
    const row=await binaryHead(d,t);
    if(!gen[2])return reply({head:row?.last_save_id===gen[1]?head(row):null});
    if(!row||row.last_save_id!==gen[1])return conflict();
    const data=await readParts(row);if(!data)return conflict();
    return new Response(data.bytes,{headers:{...headers,'Content-Type':'application/octet-stream','X-Workspace-SHA256':data.checksum}});
  }
  const save=/^\/workspace-v2\/save\/([^/]+)$/.exec(route);
  if(!save||!validId(save[1]))return fail('NOT_FOUND','Binary workspace endpoint unavailable.',404);
  const id=save[1];
  if(req.method==='GET'){
    const row=await binaryHead(d,t);
    if(row?.last_save_id!==id)return reply({receipt:null});
    const data=await readParts(row);
    return reply({receipt:data?receipt(row,data.checksum):null});
  }
  if(req.method!=='POST')return fail('METHOD_NOT_ALLOWED','Method not allowed.',405);
  const checksum=req.headers.get('X-Workspace-SHA256'),base=revision(req.headers.get('X-Base-Revision'));
  if(req.headers.get('Content-Type')!=='application/octet-stream'||!checksum||!/^[0-9a-f]{64}$/.test(checksum)||base===null||
    req.headers.get('X-Reviewed-Revision')!=='')return fail('INVALID_DOCUMENT','Invalid binary save metadata.',400);
  const replay=async row=>{
    if(row.revision!==base+1)return fail('SAVE_ID_REUSED','Save ID reused.',409);
    const data=await readParts(row);if(!data)return conflict();
    return data.checksum===checksum?reply(receipt(row,checksum)):fail('SAVE_ID_REUSED','Save ID reused.',409);
  };
  let previous=await binaryHead(d,t);
  if(previous?.last_save_id===id)return replay(previous);
  if((previous??await storage.readHead(actor)).revision!==base)return conflict();
  let compressed;
  try{compressed=await readBounded(req.body,MAX_COMPRESSED_WORKSPACE_BYTES);}
  catch(error){if(error.code==='CHUNK_TOO_LARGE')return fail(error.code,error.message,413);throw error;}
  if(compressed.length<18||compressed[0]!==31||compressed[1]!==139||compressed[2]!==8||
    new DataView(compressed.buffer).getUint32(compressed.length-4,true)>MAX_JSON_WORKSPACE_BYTES||
    await workspaceChecksum(compressed)!==checksum)return fail('INVALID_DOCUMENT','Invalid gzip header, size trailer or checksum.',400);
  const count=Math.ceil(compressed.length/MAX_PART_SIZE),now=Date.now();
  // The BEFORE INSERT trigger on the part-zero UPSERT compares NEW.revision
  // with the current revision + 1, inside this atomic D1 batch.
  const insert=(i)=>{
    const part=compressed.slice(i*MAX_PART_SIZE,(i+1)*MAX_PART_SIZE);
    return d.sql('INSERT INTO teacher_workspaces (teacher_id,part_number,total_parts,revision,compressed_data,updated_at,last_save_id) VALUES(?,?,?,?,?,?,?)'+
      (i===0?' ON CONFLICT(teacher_id,part_number) DO UPDATE SET total_parts=excluded.total_parts,revision=excluded.revision,compressed_data=excluded.compressed_data,updated_at=excluded.updated_at,last_save_id=excluded.last_save_id':''),
      t,i,count,base+1,part.buffer,now,id);
  };
  const statements=[insert(0),d.sql('DELETE FROM teacher_workspaces WHERE teacher_id=? AND part_number>0',t)];
  for(let i=1;i<count;i++)statements.push(insert(i));
  try{await d.batch(statements);}
  catch(error){
    previous=await binaryHead(d,t);if(previous?.last_save_id===id)return replay(previous);
    if(/workspace revision changed/i.test(String(error)))return conflict();
    if(/workspace writes disabled/i.test(String(error)))return fail('RETRYABLE','Workspace writes disabled.',503);
    throw error;
  }
  // The successful batch is the acknowledgement; a later concurrent save
  // must not change the receipt returned for this already-committed request.
  return reply(receipt({last_save_id:id,revision:base+1,updated_at:now},checksum));
}
