// Per-class compressed blob persistence in D1 (class_blobs).
// Callers authenticate teacherId / student enrollment before calling this module.
const MAX_CLASS_BLOB_BYTES=1_800_000;
const changed=()=>Object.assign(new Error('A newer version of this class was saved. Load the latest version before saving.'),{code:'WORKSPACE_CHANGED',status:409});
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const validActive=value=>value===0||value===1;
const primary=db=>db.withSession?.('first-primary')??db;

function bytesEqual(a,b){
  if(a===b)return true;
  if(!a||!b)return false;
  const ua=a instanceof Uint8Array?a:new Uint8Array(a);
  const ub=b instanceof Uint8Array?b:new Uint8Array(b);
  if(ua.byteLength!==ub.byteLength)return false;
  for(let i=0;i<ua.byteLength;i++)if(ua[i]!==ub[i])return false;
  return true;
}

export async function loadTeacherClassRevisions(database,teacherId){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  // Read only metadata (zero BLOB reads) for all non-deleted classes of this teacher.
  const {results}=await db.prepare(
    'SELECT class_id,active,teacher_revision,student_revision,updated_at,last_save_id FROM class_blobs WHERE teacher_id=? AND marked_for_deletion=0 ORDER BY class_id'
  ).bind(teacherId).all();
  return (results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.teacher_revision,
    student_revision:row.student_revision,
    updated_at:row.updated_at,
    last_save_id:row.last_save_id
  }));
}

export async function loadTeacherClass(database,teacherId,classId){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const db=primary(database);
  const row=await db.prepare(
    'SELECT class_id,active,teacher_revision,student_revision,teacher_data,updated_at,last_save_id FROM class_blobs WHERE teacher_id=? AND class_id=? AND marked_for_deletion=0'
  ).bind(teacherId,classId).first();
  if(!row)return null;
  return {
    class_id:row.class_id,
    active:row.active,
    revision:row.teacher_revision,
    student_revision:row.student_revision,
    updated_at:row.updated_at,
    last_save_id:row.last_save_id,
    data:new Uint8Array(row.teacher_data)
  };
}

export async function saveTeacherClass(database,teacherId,classId,{base_revision,save_id,active,teacher_data,student_data=null},now=Date.now()){
  if(!validId(teacherId)||!validId(classId)||!validId(save_id)||!validActive(active)||
    !Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0||
    !(teacher_data instanceof Uint8Array)||!teacher_data.byteLength||teacher_data.byteLength>MAX_CLASS_BLOB_BYTES||
    (student_data!==null&&(!(student_data instanceof Uint8Array)||!student_data.byteLength||student_data.byteLength>MAX_CLASS_BLOB_BYTES)))
    throw new TypeError('Invalid class save');

  const db=primary(database);
  const revision=base_revision+1;

  if(base_revision===0){
    const studentRevision=student_data?1:0;
    try{
      await db.prepare(`
        INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
        VALUES(?,?,?,?,?,?,?,?,0,?)
      `).bind(classId,teacherId,active,revision,studentRevision,save_id,teacher_data,student_data,now).run();
      return {class_id:classId,revision,student_revision:studentRevision,active,save_id};
    }catch(error){
      const existing=await db.prepare(
        'SELECT teacher_id,teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=?'
      ).bind(classId).first();
      if(existing&&existing.teacher_id===teacherId&&existing.teacher_revision===revision&&existing.last_save_id===save_id){
        return {class_id:classId,revision:existing.teacher_revision,student_revision:existing.student_revision,active:existing.active,save_id};
      }
      if(existing||String(error).includes('WORKSPACE_CHANGED')||String(error).includes('UNIQUE'))throw changed();
      throw error;
    }
  }

  const existing=await db.prepare(
    'SELECT teacher_id,teacher_revision,student_revision,active,last_save_id,student_data,marked_for_deletion FROM class_blobs WHERE class_id=?'
  ).bind(classId).first();
  if(!existing||existing.teacher_id!==teacherId||existing.marked_for_deletion===1)throw changed();
  if(existing.teacher_revision===revision&&existing.last_save_id===save_id){
    return {class_id:classId,revision:existing.teacher_revision,student_revision:existing.student_revision,active:existing.active,save_id};
  }
  if(existing.teacher_revision!==base_revision)throw changed();

  const oldStudent=existing.student_data?new Uint8Array(existing.student_data):null;
  const studentChanged=!bytesEqual(oldStudent,student_data);
  const nextStudentRevision=studentChanged?existing.student_revision+1:existing.student_revision;

  try{
    const result=await db.prepare(`
      UPDATE class_blobs
      SET active=?,teacher_revision=?,student_revision=?,last_save_id=?,teacher_data=?,student_data=?,updated_at=?
      WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0
    `).bind(active,revision,nextStudentRevision,save_id,teacher_data,student_data,now,classId,teacherId,base_revision).run();
    const changes=result?.meta?.changes??result?.changes??0;
    if(changes===0){
      const head=await db.prepare(
        'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
      ).bind(classId,teacherId).first();
      if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
        return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
      }
      throw changed();
    }
    return {class_id:classId,revision,student_revision:nextStudentRevision,active,save_id};
  }catch(error){
    if(error?.code==='WORKSPACE_CHANGED')throw error;
    const head=await db.prepare(
      'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
    ).bind(classId,teacherId).first();
    if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
      return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
    }
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
}

export async function deleteTeacherClass(database,teacherId,classId,{base_revision,save_id},now=Date.now()){
  if(!validId(teacherId)||!validId(classId)||!validId(save_id)||
    !Number.isSafeInteger(base_revision)||base_revision<1||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0)
    throw new TypeError('Invalid class deletion');

  const db=primary(database);
  const revision=base_revision+1;
  const existing=await db.prepare(
    'SELECT teacher_id,teacher_revision,last_save_id FROM class_blobs WHERE class_id=?'
  ).bind(classId).first();
  if(!existing){
    // Already cleaned up (e.g. idempotent retry of a lost delete response).
    return {class_id:classId,deleted:true,revision,save_id};
  }
  if(existing.teacher_id!==teacherId)throw changed();
  if(existing.teacher_revision!==base_revision)throw changed();

  try{
    // Atomically mark for deletion (enforcing base_revision via trigger) and clean up the row.
    const statements=[
      db.prepare(`
        UPDATE class_blobs
        SET teacher_revision=?,last_save_id=?,student_data=NULL,marked_for_deletion=1,updated_at=?
        WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0
      `).bind(revision,save_id,now,classId,teacherId,base_revision),
      db.prepare(
        'DELETE FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=1'
      ).bind(classId,teacherId)
    ];
    const results=await db.batch(statements);
    const updated=results?.[0]?.meta?.changes??results?.[0]?.changes??0;
    if(updated===0)throw changed();
    return {class_id:classId,deleted:true,revision,save_id};
  }catch(error){
    if(error?.code==='WORKSPACE_CHANGED')throw error;
    const head=await db.prepare('SELECT teacher_id FROM class_blobs WHERE class_id=?').bind(classId).first();
    if(!head)return {class_id:classId,deleted:true,revision,save_id};
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
}

export async function loadStudentClassRevisions(database,classIds){
  const ids=[...new Set((classIds||[]).filter(validId))];
  if(!ids.length)return [];
  const db=primary(database);
  const placeholders=ids.map(()=>'?').join(',');
  // Zero BLOB reads: only metadata for published, non-deleted classes.
  const {results}=await db.prepare(
    `SELECT class_id,active,student_revision,updated_at FROM class_blobs WHERE class_id IN (${placeholders}) AND student_data IS NOT NULL AND marked_for_deletion=0 ORDER BY class_id`
  ).bind(...ids).all();
  return (results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    updated_at:row.updated_at
  }));
}

export async function loadStudentClass(database,classId){
  if(!validId(classId))throw new TypeError('Invalid class ID');
  const db=primary(database);
  const row=await db.prepare(
    'SELECT class_id,active,student_revision,student_data,updated_at FROM class_blobs WHERE class_id=? AND student_data IS NOT NULL AND marked_for_deletion=0'
  ).bind(classId).first();
  if(!row)return null;
  return {
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    updated_at:row.updated_at,
    data:new Uint8Array(row.student_data)
  };
}
