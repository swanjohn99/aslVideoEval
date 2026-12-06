// Whole compressed workspace persistence. Callers authenticate teacherId before
// calling this module; browser code owns serialization and compression.
const MAX_PART_BYTES=1_800_000;
const changed=()=>Object.assign(new Error('A newer workspace was saved. Load the latest version before saving.'),{code:'WORKSPACE_CHANGED',status:409});
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const validActive=value=>value===0||value===1;
const primary=db=>db.withSession?.('first-primary')??db;

export async function loadTeacherWorkspaceRevisions(database,teacherId){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  // Read only part-zero metadata (no BLOBs) for both active and inactive workspaces.
  const {results}=await db.prepare('SELECT active,revision,updated_at,last_save_id FROM teacher_workspaces WHERE teacher_id=? AND part_number=0').bind(teacherId).all();
  const active={revision:0,updated_at:null,last_save_id:null};
  const inactive={revision:0,updated_at:null,last_save_id:null};
  for(const row of results||[]){
    const target=row.active===1?active:row.active===0?inactive:null;
    if(target){target.revision=row.revision;target.updated_at=row.updated_at;target.last_save_id=row.last_save_id;}
  }
  return {active,inactive};
}

export async function loadTeacherWorkspace(database,teacherId,active){
  if(!validId(teacherId)||!validActive(active))throw new TypeError('Invalid teacher ID or workspace active flag');
  const db=primary(database);
  // One SELECT provides a consistent snapshot of all parts, including part zero.
  const {results}=await db.prepare('SELECT part_number,total_parts,revision,compressed_data,updated_at,last_save_id FROM teacher_workspaces WHERE teacher_id=? AND active=? ORDER BY part_number').bind(teacherId,active).all();
  if(!results.length)return {revision:0,last_save_id:null,updated_at:null,parts:[]};
  const head=results[0];
  if(head.total_parts!==results.length||results.some((p,i)=>p.part_number!==i||p.total_parts!==head.total_parts||p.revision!==head.revision))
    throw new Error('Incomplete saved workspace');
  return {revision:head.revision,last_save_id:head.last_save_id,updated_at:head.updated_at,
    parts:results.map(p=>new Uint8Array(p.compressed_data))};
}

export async function saveTeacherWorkspace(database,teacherId,active,{base_revision,save_id,parts},now=Date.now()){
  if(!validId(teacherId)||!validActive(active)||!validId(save_id)||!Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0||!Array.isArray(parts)||!parts.length||
    parts.some(p=>!(p instanceof Uint8Array)||!p.byteLength||p.byteLength>MAX_PART_BYTES))
    throw new TypeError('Invalid workspace save');
  const db=primary(database),revision=base_revision+1;
  const statements=parts.map((part,i)=>db.prepare(`
    INSERT INTO teacher_workspaces(teacher_id,active,part_number,total_parts,revision,compressed_data,updated_at,last_save_id)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(teacher_id,active,part_number) DO UPDATE SET
      total_parts=excluded.total_parts,revision=excluded.revision,
      compressed_data=excluded.compressed_data,updated_at=excluded.updated_at,last_save_id=excluded.last_save_id
  `).bind(teacherId,active,i,parts.length,revision,part,now,i===0?save_id:null));
  // Never delete part zero. The first UPSERT enforces the revision before any
  // other part can change. Remove only surplus rows after the replacements.
  statements.push(db.prepare('DELETE FROM teacher_workspaces WHERE teacher_id=? AND active=? AND part_number>=?').bind(teacherId,active,parts.length));
  try{
    await db.batch(statements);
    return {revision,save_id};
  }catch(error){
    // Only the latest save is remembered. A lost-response retry can return that
    // result; a retry superseded by another save must report a conflict.
    const head=await db.prepare('SELECT revision,last_save_id FROM teacher_workspaces WHERE teacher_id=? AND active=? AND part_number=0').bind(teacherId,active).first();
    if(head?.revision===revision&&head.last_save_id===save_id)return {revision,save_id};
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
}
