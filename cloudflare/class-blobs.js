// Per-class compressed blob persistence in D1 (class_blobs).
// Callers authenticate teacherId / student enrollment before calling this module.
import {readBounded} from '../shared/classes-data/workspace-binary-limits.js';
import {canonicalClassAssetIds,isCanonicalClassAssetIds,classAssetSetDigest} from '../shared/classes-data/asset-set.js';
import {protectedAssignmentSnapshot} from '../shared/classes-data/model.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {validateScheduleHierarchy,effectiveSchedule} from '../shared/classes-data/scheduling.js';
import {isInactiveClass} from '../shared/classes-data/class-projection.js';

const MAX_CLASS_BLOB_BYTES=1_800_000;
const MAX_CLASS_JSON_BYTES=10_000_000;
const MAX_INLINE_LOCK_IDS=80;
const changed=()=>Object.assign(new Error('A newer version of this class was saved. Load the latest version before saving.'),{code:'WORKSPACE_CHANGED',status:409});
const assignmentLocked=(lockedIds,message='Students have already started working on a modified or deleted assignment. Create a replacement instead.')=>
  Object.assign(new Error(message),{code:'ASSIGNMENT_LOCKED',status:409,locked_assignment_ids:[...new Set(lockedIds)].sort()});
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const validActive=value=>value===0||value===1;
const primary=db=>db.withSession?.('first-primary')??db;

async function gunzipClassJson(blob){
  const bytes=blob instanceof Uint8Array?blob:new Uint8Array(blob);
  const raw=await readBounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),MAX_CLASS_JSON_BYTES);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
}

// Compare retained lessons only: Classes may still reschedule or remove items.
function assertEndedLessonContentUnchanged(previous,next,now){
  const oldLessons=new Map();
  for(const unit of previous.units||[])for(const item of unit.items||[]){
    const {end}=effectiveSchedule(previous,unit,item);
    if(item.type==='lesson'&&end!=null&&now>=end)oldLessons.set(item.id,item);
  }
  for(const unit of next.units||[])for(const item of unit.items||[]){
    const old=oldLessons.get(item.id),end=effectiveSchedule(next,unit,item).end;
    if(old&&item.type==='lesson'&&end!=null&&now>=end&&canonicalJson([old.comments||[],old.description??null,old.asset_id??null])!==canonicalJson([item.comments||[],item.description??null,item.asset_id??null])){
      throw Object.assign(new Error('This lesson has ended and its content is read-only.'),{code:'READ_ONLY',status:409});
    }
  }
}

function indexAssignments(course){
  const map=new Map();
  if(!course||typeof course!=='object'||!Array.isArray(course.units))return map;
  for(const unit of course.units){
    if(!unit||typeof unit!=='object'||!Array.isArray(unit.items))continue;
    for(const item of unit.items){
      if(!item||typeof item!=='object'||item.type!=='assignment'||!validId(item.id))continue;
      map.set(item.id,{
        unit_id:unit.id??null,
        snapshot:protectedAssignmentSnapshot(item),
        definition_revision:item.definition_revision
      });
    }
  }
  return map;
}

function findChangedOrDeletedAssignments(existingCourse,incomingCourse){
  const existingMap=indexAssignments(existingCourse);
  const incomingMap=indexAssignments(incomingCourse);
  const changedIds=[], instructionDeletions=Object.create(null);
  for(const [assignmentId,oldInfo] of existingMap.entries()){
    const newInfo=incomingMap.get(assignmentId);
    if(!newInfo||newInfo.unit_id!==oldInfo.unit_id||newInfo.snapshot!==oldInfo.snapshot){
      // Only an ordered subset of otherwise identical instructions may be removed.
      if(newInfo&&newInfo.unit_id===oldInfo.unit_id){
        const before=JSON.parse(oldInfo.snapshot), after=JSON.parse(newInfo.snapshot);
        if(Array.isArray(before.comments)&&Array.isArray(after.comments)&&after.comments.length<before.comments.length){
          const retained=new Set(after.comments.map(c=>c.id));
          before.comments=before.comments.filter(c=>retained.has(c.id));
          if(canonicalJson(before)===newInfo.snapshot){
            instructionDeletions[assignmentId]=newInfo.definition_revision;
            continue;
          }
        }
      }
      changedIds.push(assignmentId);
    }
  }
  return {changedIds,instructionDeletions};
}

function parseClassActivityJson(raw){
  if(typeof raw!=='string'||!raw||raw==='{}')return {};
  try{
    const parsed=JSON.parse(raw);
    if(!parsed||typeof parsed!=='object')return {};
    const out={};
    for(const [assignmentId,tuple] of Object.entries(parsed)){
      if(!Array.isArray(tuple))continue;
      const started=Number(tuple[0]||0);
      const submitted=Number(tuple[1]||0);
      if(started>0||submitted>0){
        out[assignmentId]={
          students_started:started,
          students_submitted:submitted
        };
      }
    }
    return out;
  }catch{
    return {};
  }
}

function startedAssignmentIds(raw){
  const activity=parseClassActivityJson(raw);
  return new Set(Object.keys(activity).filter(id=>activity[id].students_started>0));
}

async function loadStartedAssignmentIds(db,classId){
  const row=await db.prepare(
    'SELECT activity_json FROM class_assignment_activity WHERE class_id=?'
  ).bind(classId).first();
  return startedAssignmentIds(row?.activity_json);
}

export async function loadTeacherClassAssignmentActivity(database,teacherId,classId){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const db=primary(database);
  const row=await db.prepare(`
    SELECT b.class_id, a.activity_json
    FROM class_blobs b
    LEFT JOIN class_assignment_activity a ON a.class_id=b.class_id
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
  `).bind(classId,teacherId).first();
  if(!row)return null;
  const activity=parseClassActivityJson(row.activity_json);
  return {
    class_id:classId,
    assignments:Object.keys(activity).sort().map(assignment_id=>({
      assignment_id,
      students_started:activity[assignment_id].students_started,
      students_submitted:activity[assignment_id].students_submitted
    }))
  };
}

export async function loadTeacherWorkspaceActivity(database,teacherId,{activeOnly=false,publishedOnly=false}={}){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  const filters=['b.teacher_id=?','b.marked_for_deletion=0'];
  if(activeOnly)filters.push('b.active=1');
  if(publishedOnly)filters.push('b.student_data IS NOT NULL');
  const {results}=await db.prepare(`
    SELECT a.class_id, a.activity_json
    FROM class_blobs b
    JOIN class_assignment_activity a ON a.class_id=b.class_id
    WHERE ${filters.join(' AND ')}
    ORDER BY a.class_id
  `).bind(teacherId).all();
  const byClass={};
  for(const row of results||[]){
    const activity=parseClassActivityJson(row.activity_json);
    if(Object.keys(activity).length){
      byClass[row.class_id]=activity;
    }
  }
  return byClass;
}

export async function loadTeacherSyncRevisions(database,teacherId){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  const row=await db.prepare(
    'SELECT assets_revision, inactive_classes_revision FROM teacher_sync_revisions WHERE teacher_id=?'
  ).bind(teacherId).first();
  return {
    assets_revision:Number(row?.assets_revision||0),
    inactive_classes_revision:Number(row?.inactive_classes_revision||0)
  };
}

// Merge review counters into existing class metadata, without touching comment blobs.
function mergeReviewActivity(activity,raw){
  if(typeof raw!=='string')return activity;
  try{
    for(const [id,tuple] of Object.entries(JSON.parse(raw))){
      if(!Array.isArray(tuple))continue;
      activity[id]={...(Object.hasOwn(activity,id)?activity[id]:{}),review_counts:{
        remaining:Number(tuple[0]||0),reviewed:Number(tuple[1]||0),unknown:Number(tuple[2]||0)
      }};
    }
  }catch{}
  return activity;
}

export async function loadTeacherClassRevisions(database,teacherId,{publishedOnly=false,active=null}={}){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  // Read only metadata (zero BLOB reads, zero membership COUNT(*) scans, inline pre-aggregated activity).
  // Optional active=0|1 separates frequently refreshed active classes from archived/inactive classes.
  const activeFilter=active===0||active===1?' AND b.active=?':'';
  const bindings=active===0||active===1?[teacherId,active]:[teacherId];
  const {results}=await db.prepare(`
    SELECT b.class_id,b.active,b.teacher_revision,b.student_revision,b.updated_at,b.last_save_id,b.member_count,
      a.activity_json,r.activity_json AS review_activity_json
    FROM class_blobs b
    LEFT JOIN class_assignment_activity a ON a.class_id=b.class_id
    LEFT JOIN class_comment_review_activity r ON r.class_id=b.class_id
    WHERE b.teacher_id=? AND b.marked_for_deletion=0${activeFilter}${publishedOnly?' AND b.student_data IS NOT NULL':''}
    ORDER BY b.class_id
  `).bind(...bindings).all();
  return (results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.teacher_revision,
    student_revision:row.student_revision,
    updated_at:row.updated_at,
    last_save_id:row.last_save_id,
    member_count:Number(row.member_count||0),
    activity:mergeReviewActivity(parseClassActivityJson(row.activity_json),row.review_activity_json)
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

// Signed requests are already canonicalized in the browser: validate in
// one pass and recompute the digest, without sorting/deduplicating again.
// Unsigned older clients are accepted using the same canonical contract.
async function verifiedClassAssetSet(studentData,studentAssetIds,suppliedSignature){
  const raw=studentData?studentAssetIds:[];
  const invalid=()=>Object.assign(new Error('Invalid student asset set signature'),{code:'INVALID_DOCUMENT',status:400});
  if(suppliedSignature!=null&&!isCanonicalClassAssetIds(raw))throw invalid();
  const ids=suppliedSignature==null?canonicalClassAssetIds(raw):raw;
  const digest=await classAssetSetDigest(ids);
  if(suppliedSignature!=null&&suppliedSignature!==digest)throw invalid();
  return {
    signature:Uint8Array.from(digest.match(/../g),pair=>parseInt(pair,16)),
    json:JSON.stringify(ids)
  };
}

export async function saveTeacherClass(database,teacherId,classId,{base_revision,save_id,active,teacher_data,student_data=null,student_asset_ids=[],student_asset_signature=null},now=Date.now()){
  if(!validId(teacherId)||!validId(classId)||!validId(save_id)||!validActive(active)||
    !Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0||
    !(teacher_data instanceof Uint8Array)||!teacher_data.byteLength||teacher_data.byteLength>MAX_CLASS_BLOB_BYTES||
    (student_data!==null&&(!(student_data instanceof Uint8Array)||!student_data.byteLength||student_data.byteLength>MAX_CLASS_BLOB_BYTES)))
    throw new TypeError('Invalid class save');

  const db=primary(database);
  const revision=base_revision+1;
  const {signature:assetSignature,json:assetIdsJson}=await verifiedClassAssetSet(student_data,student_asset_ids,student_asset_signature);
  let incomingCourse;
  async function validateIncoming(){
    let studentCourse;
    try{
      incomingCourse??=await gunzipClassJson(teacher_data);
      if(student_data)studentCourse=await gunzipClassJson(student_data);
    }catch{throw Object.assign(new Error('Invalid gzip class document'),{code:'INVALID_DOCUMENT',status:400});}
    if(!incomingCourse||incomingCourse.id!==classId||!Array.isArray(incomingCourse.units))throw Object.assign(new Error('Invalid class identity or schedule'),{code:'INVALID_DOCUMENT',status:400});
    validateScheduleHierarchy(incomingCourse);
    active=isInactiveClass(incomingCourse,now)?0:1;
    if(studentCourse)validateScheduleHierarchy(studentCourse);
  }

  if(base_revision===0){
    await validateIncoming();
    const studentRevision=student_data?1:0;
    let receipt=null;
    try{
      await db.prepare(`
        INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at,asset_set_signature,asset_set_pending_ids)
        VALUES(?,?,?,?,?,?,?,?,0,?,?,?)
      `).bind(classId,teacherId,active,revision,studentRevision,save_id,teacher_data,student_data,now,assetSignature,assetIdsJson).run();
      receipt={class_id:classId,revision,student_revision:studentRevision,active,save_id};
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
    return receipt;
  }

  // Read old draft content only if an incoming lesson is already ended.
  // Defer invalid-document errors until after the existing replay/revision checks.
  try{incomingCourse=await gunzipClassJson(teacher_data);}catch{}
  const hasEndedLesson=Array.isArray(incomingCourse?.units)&&incomingCourse.units.some(unit=>Array.isArray(unit?.items)&&unit.items.some(item=>{
    const {end}=effectiveSchedule(incomingCourse,unit,item);
    return item?.type==='lesson'&&end!=null&&now>=end;
  }));

  // One consistent read of the class head and pre-aggregated activity.
  // SQLite compares compressed bytes (including NULL transitions) without
  // returning the old student BLOB. The old teacher document is needed only
  // for a matching revision, to protect assignment and ended lesson content.
  const existing=await db.prepare(`
    SELECT b.teacher_revision,b.student_revision,b.active,b.last_save_id,
      b.student_data IS NOT NULL AS was_published,
      CASE WHEN b.teacher_revision=? THEN b.student_data IS NOT ? ELSE 0 END AS student_changed,
      CASE WHEN b.teacher_revision=? AND
        (b.student_data IS NOT NULL OR COALESCE(a.activity_json,'{}')<>'{}' OR ?=1)
        THEN b.teacher_data END AS teacher_data,
      a.activity_json
    FROM class_blobs b
    LEFT JOIN class_assignment_activity a ON a.class_id=b.class_id
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
  `).bind(base_revision,student_data,base_revision,hasEndedLesson?1:0,classId,teacherId).first();
  if(!existing)throw changed();
  if(existing.teacher_revision===revision&&existing.last_save_id===save_id){
    return {class_id:classId,revision:existing.teacher_revision,student_revision:existing.student_revision,active:existing.active,save_id};
  }
  if(existing.teacher_revision!==base_revision)throw changed();
  await validateIncoming();

  // Authoritative assignment-lock check: only inspect class JSON when the class is
  // published (students could start concurrently) or already has started assignments.
  const startedIds=startedAssignmentIds(existing.activity_json);
  let changedOrDeletedIds=[], instructionDeletions={};
  if(existing.was_published||startedIds.size>0||hasEndedLesson){
    if(!existing.teacher_data)throw changed();
    let existingCourse;
    try{
      existingCourse=await gunzipClassJson(existing.teacher_data);
    }catch{
      throw Object.assign(new Error('Invalid gzip teacher class document'),{code:'INVALID_DOCUMENT',status:400});
    }
    if(hasEndedLesson)assertEndedLessonContentUnchanged(existingCourse,incomingCourse,now);
    if(existing.was_published||startedIds.size>0){
      ({changedIds:changedOrDeletedIds,instructionDeletions}=findChangedOrDeletedAssignments(existingCourse,incomingCourse));
      const alreadyLocked=changedOrDeletedIds.filter(id=>startedIds.has(id));
      if(alreadyLocked.length){
        throw assignmentLocked(alreadyLocked);
      }
    }
  }

  const studentChanged=Boolean(existing.student_changed);
  const nextStudentRevision=studentChanged?existing.student_revision+1:existing.student_revision;

  // Build atomic SQL activity guard so a concurrent student start cannot be overwritten.
  let activityGuardSql='';
  let activityGuardParams=[];
  if(changedOrDeletedIds.length>0){
    if(changedOrDeletedIds.length<=MAX_INLINE_LOCK_IDS){
      const placeholders=changedOrDeletedIds.map(()=>'?').join(',');
      activityGuardSql=` AND NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=? AND assignment_id IN (${placeholders}))`;
      activityGuardParams=[classId,...changedOrDeletedIds];
    }else{
      activityGuardSql=' AND (SELECT COUNT(DISTINCT assignment_id) FROM assignment_response_blobs WHERE class_id=?)=?';
      activityGuardParams=[classId,startedIds.size];
    }
  }

  let receipt=null;
  try{
    // Omit unchanged student columns; share all revision, lock and asset guards.
    const studentSetSql=studentChanged?'student_revision=?,student_data=?,':'';
    const studentSetParams=studentChanged?[nextStudentRevision,student_data]:[];
    const save=db.prepare(`
      UPDATE class_blobs
      SET active=?,teacher_revision=?,last_save_id=?,teacher_data=?,${studentSetSql}updated_at=?,asset_set_signature=?,
          asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0${activityGuardSql}
    `).bind(active,revision,save_id,teacher_data,...studentSetParams,now,assetSignature,assetSignature,assetIdsJson,classId,teacherId,base_revision,...activityGuardParams);
    // Keep accepted responses on the same assignment and advance only their
    // definition token; the revision/save guard makes this part of the class save.
    const deletedVersions=JSON.stringify(instructionDeletions);
    const result=Object.keys(instructionDeletions).length
      ?(await db.batch([save,db.prepare(`
        UPDATE assignment_response_blobs
        SET assignment_version=(SELECT value FROM json_each(?) WHERE key=assignment_id)
        WHERE class_id=? AND assignment_id IN (SELECT key FROM json_each(?))
          AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
      `).bind(deletedVersions,classId,deletedVersions,classId,teacherId,revision,save_id)]))[0]
      :await save.run();
    const changes=result?.meta?.changes??result?.changes??0;
    if(changes===0){
      const head=await db.prepare(
        'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
      ).bind(classId,teacherId).first();
      if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
        return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
      }
      if(changedOrDeletedIds.length>0){
        const latestStarted=await loadStartedAssignmentIds(db,classId);
        const nowLocked=changedOrDeletedIds.filter(id=>latestStarted.has(id));
        if(nowLocked.length)throw assignmentLocked(nowLocked);
      }
      throw changed();
    }
    receipt={class_id:classId,revision,student_revision:nextStudentRevision,active,save_id};
  }catch(error){
    if(error?.code==='WORKSPACE_CHANGED'||error?.code==='ASSIGNMENT_LOCKED')throw error;
    const head=await db.prepare(
      'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
    ).bind(classId,teacherId).first();
    if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
      return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
    }
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
  return receipt;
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

  const startedIds=await loadStartedAssignmentIds(db,classId);
  if(startedIds.size>0){
    throw assignmentLocked([...startedIds],'Cannot delete this class because students have started working on one or more assignments.');
  }

  try{
    // Atomically mark for deletion (enforcing base_revision and zero started assignments) and clean up the row.
    const statements=[
      db.prepare(`
        UPDATE class_blobs
        SET teacher_revision=?,last_save_id=?,student_data=NULL,marked_for_deletion=1,updated_at=?
        WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0
          AND NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=?)
      `).bind(revision,save_id,now,classId,teacherId,base_revision,classId),
      db.prepare(
        'DELETE FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=1'
      ).bind(classId,teacherId)
    ];
    const results=await db.batch(statements);
    const updated=results?.[0]?.meta?.changes??results?.[0]?.changes??0;
    if(updated===0){
      const latestStarted=await loadStartedAssignmentIds(db,classId);
      if(latestStarted.size>0){
        throw assignmentLocked([...latestStarted],'Cannot delete this class because students have started working on one or more assignments.');
      }
      throw changed();
    }
    return {class_id:classId,deleted:true,revision,save_id};
  }catch(error){
    if(error?.code==='WORKSPACE_CHANGED'||error?.code==='ASSIGNMENT_LOCKED')throw error;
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

export async function loadEnrolledStudentClassRevisions(database,userId,{includeAssetRevisions=false}={}){
  if(!validId(userId))throw new TypeError('Invalid user ID');
  const db=primary(database);
  // Read owner counters before downloading asset metadata. A concurrent change
  // then leaves an older key, causing a safe retry rather than a false cache hit.
  const ownRevision=includeAssetRevisions?Number((await db.prepare(
    'SELECT own_assets_revision FROM teacher_sync_revisions WHERE teacher_id=?'
  ).bind(userId).first())?.own_assets_revision||0):null;
  const {results}=await db.prepare(`
    SELECT b.class_id,b.active,b.student_revision,b.updated_at
      ${includeAssetRevisions?',b.assets_revision':''}
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    ORDER BY b.class_id
  `).bind(userId).all();
  const classes=(results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    updated_at:row.updated_at,
    ...(includeAssetRevisions?{assets_revision:Number(row.assets_revision)}:{})
  }));
  if(includeAssetRevisions)classes.own_assets_revision=ownRevision;
  return classes;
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

export async function loadEnrolledStudentClass(database,userId,classId){
  if(!validId(userId)||!validId(classId))throw new TypeError('Invalid user ID or class ID');
  const db=primary(database);
  const row=await db.prepare(`
    SELECT b.class_id,b.active,b.student_revision,b.student_data,b.updated_at
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.user_id=? AND b.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
  `).bind(userId,classId).first();
  if(!row)return null;
  return {
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    updated_at:row.updated_at,
    data:new Uint8Array(row.student_data)
  };
}

function formatAssetRow(row){
  let meta={};
  try{meta=JSON.parse(row.metadata_json||'{}')||{};}catch{}
  return {
    id:row.id,
    kind:row.kind,
    filename:row.filename,
    mime:row.mime,
    size:row.size,
    duration:meta.duration??0,
    width:meta.width??0,
    height:meta.height??0,
    archive_expires_at:row.archive_expires_at??null,
    url:`/media/${encodeURIComponent(row.id)}`
  };
}

export async function loadEnrolledStudentAssets(database,userId,{includeAssetRevisions=false}={}){
  if(!validId(userId))throw new TypeError('Invalid user ID');
  const db=primary(database);
  // Explicit json() at the scalar subquery boundary preserves the nested array
  // even when SQLite drops the JSON subtype during query evaluation.
  const {results}=await db.prepare(`
    SELECT v.id AS id,v.kind,v.filename,v.mime,v.size,v.metadata_json,v.archive_expires_at
      ${includeAssetRevisions?',NULL AS revision_snapshot':''}
    FROM (
      SELECT v.id
      FROM assets v
      WHERE v.owner_id=? AND v.archive_deleted_at IS NULL
      UNION
      SELECT ba.asset_id AS id
      FROM class_blob_memberships m
      JOIN class_blobs b ON b.class_id=m.class_id
      JOIN class_blob_assets ba ON ba.class_id=b.class_id
      WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    ) ids
    JOIN assets v ON v.id=ids.id
    WHERE v.archive_deleted_at IS NULL
      AND NOT EXISTS(
        SELECT 1 FROM media_workflows w
        WHERE w.asset_id=v.id AND w.asset_id IS NOT NULL AND w.status<>'committed'
      )
    ${includeAssetRevisions?`UNION ALL
      SELECT NULL,NULL,NULL,NULL,NULL,NULL,NULL,
        json_object(
          'own_assets_revision',COALESCE((SELECT own_assets_revision FROM teacher_sync_revisions WHERE teacher_id=?),0),
          'class_asset_revisions',json((
            SELECT json_group_array(json_array(b.class_id,b.assets_revision))
            FROM class_blob_memberships m JOIN class_blobs b ON b.class_id=m.class_id
            WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
          ))
        )`:''}
    ORDER BY id
  `).bind(userId,userId,...(includeAssetRevisions?[userId,userId]:[])).all();
  if(!includeAssetRevisions)return (results||[]).map(formatAssetRow);
  // The revision sentinel and authorized metadata share one SQL snapshot.
  const snapshot=(results||[]).find(row=>row.revision_snapshot!=null);
  if(!snapshot)throw Error('Missing student asset revision snapshot');
  return {
    ...JSON.parse(snapshot.revision_snapshot),
    assets:(results||[]).filter(row=>row.revision_snapshot==null).map(formatAssetRow)
  };
}

export async function loadTeacherPublishedAssets(database,teacherId){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  const {results}=await db.prepare(`
    SELECT v.id,v.kind,v.filename,v.mime,v.size,v.metadata_json,v.archive_expires_at
    FROM (
      SELECT v.id
      FROM assets v
      WHERE v.owner_id=? AND v.archive_deleted_at IS NULL
      UNION
      SELECT ba.asset_id AS id
      FROM class_blobs b
      JOIN class_blob_assets ba ON ba.class_id=b.class_id
      WHERE b.teacher_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    ) ids
    JOIN assets v ON v.id=ids.id
    WHERE v.archive_deleted_at IS NULL
      AND NOT EXISTS(
        SELECT 1 FROM media_workflows w
        WHERE w.asset_id=v.id AND w.asset_id IS NOT NULL AND w.status<>'committed'
      )
    ORDER BY v.id
  `).bind(teacherId,teacherId).all();
  return (results||[]).map(formatAssetRow);
}

export async function loadTeacherClassInvitation(database,teacherId,classId){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const db=primary(database);
  const row=await db.prepare(`
    SELECT i.code
    FROM class_blob_invitations i
    JOIN class_blobs b ON b.class_id=i.class_id
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
  `).bind(classId,teacherId).first();
  return row?.code||null;
}

export async function loadTeacherClassMembers(database,teacherId,classId){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const db=primary(database);
  const owned=await db.prepare(
    'SELECT class_id FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,teacherId).first();
  if(!owned)return null;
  const {results}=await db.prepare(
    'SELECT id,email,user_id,created_at FROM class_blob_memberships WHERE class_id=? ORDER BY created_at ASC,email COLLATE NOCASE ASC'
  ).bind(classId).all();
  return {
    members:(results||[]).map(row=>({
      id:row.id,
      email:row.email,
      user_id:row.user_id,
      created_at:row.created_at
    }))
  };
}

export async function removeTeacherClassMembers(database,teacherId,classId,membershipIds){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const ids=[...new Set((membershipIds||[]).filter(validId))];
  const db=primary(database);
  const owned=await db.prepare(
    'SELECT class_id FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,teacherId).first();
  if(!owned)return null;
  let removed=0;
  if(ids.length){
    const placeholders=ids.map(()=>'?').join(',');
    const results=await db.batch([
      db.prepare(`
        INSERT OR IGNORE INTO class_blob_invitation_removals(class_id,user_id)
        SELECT class_id,user_id FROM class_blob_memberships
        WHERE class_id=? AND id IN (${placeholders})
      `).bind(classId,...ids),
      db.prepare(`
        DELETE FROM class_blob_memberships
        WHERE class_id=? AND id IN (${placeholders})
      `).bind(classId,...ids)
    ]);
    removed=results?.[1]?.meta?.changes??results?.[1]?.changes??0;
  }
  const latest=await loadTeacherClassMembers(db,teacherId,classId);
  return {removed,members:latest?.members||[]};
}
