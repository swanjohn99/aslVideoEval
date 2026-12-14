// Per-class compressed blob persistence in D1 (class_blobs).
// Callers authenticate teacherId / student enrollment before calling this module.
import {readBounded} from '../shared/classes-data/workspace-binary-limits.js';
import {canonicalClassAssetIds,isCanonicalClassAssetIds} from '../shared/classes-data/asset-set.js';
import {syncMediaReferences,mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {protectedAssignmentSnapshot} from '../shared/classes-data/model.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {validateScheduleHierarchy} from '../shared/classes-data/scheduling.js';
import {isInactiveClass,projectStudentClass} from '../shared/classes-data/class-projection.js';
import {freezeClassLinks} from '../shared/classes-data/library-model.js';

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

async function gzipClassJson(value){
  const raw=new TextEncoder().encode(value);
  if(raw.byteLength>MAX_CLASS_JSON_BYTES)throw Object.assign(new Error('Class exceeds size limit'),{code:'INVALID_DOCUMENT',status:413});
  return new Uint8Array(await readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_CLASS_BLOB_BYTES));
}

function bytesEqual(a,b){
  if(a===null&&b===null)return true;
  if(!a||!b||a.byteLength!==b.byteLength)return false;
  for(let i=0;i<a.byteLength;i++)if(a[i]!==b[i])return false;
  return true;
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
  const deletedIds=[], modifiedVersions=Object.create(null);
  for(const [assignmentId,oldInfo] of existingMap.entries()){
    const newInfo=incomingMap.get(assignmentId);
    if(!newInfo){
      deletedIds.push(assignmentId);
    }else if(newInfo.unit_id!==oldInfo.unit_id||newInfo.snapshot!==oldInfo.snapshot){
      modifiedVersions[assignmentId]=newInfo.definition_revision;
    }
  }
  return {deletedIds,modifiedVersions};
}

function findRemovedLessonIds(existingCourse,incomingCourse){
  const incomingLessons=new Set();
  for(const unit of Array.isArray(incomingCourse?.units)?incomingCourse.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='lesson'&&validId(item.id))incomingLessons.add(item.id);
    }
  }
  const removed=[];
  for(const unit of Array.isArray(existingCourse?.units)?existingCourse.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='lesson'&&validId(item.id)&&!incomingLessons.has(item.id))removed.push(item.id);
    }
  }
  return removed;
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
    'SELECT assets_revision, inactive_classes_revision, library_revision FROM teacher_sync_revisions WHERE teacher_id=?'
  ).bind(teacherId).first();
  return {
    assets_revision:Number(row?.assets_revision||0),
    inactive_classes_revision:Number(row?.inactive_classes_revision||0),
    library_revision:Number(row?.library_revision||0)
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
  const refs=await syncMediaReferences(ids);
  if(suppliedSignature!=null&&suppliedSignature!==refs.digest)throw invalid();
  return refs;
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
      incomingCourse=await gunzipClassJson(teacher_data);
      if(student_data)studentCourse=await gunzipClassJson(student_data);
    }catch{throw Object.assign(new Error('Invalid gzip class document'),{code:'INVALID_DOCUMENT',status:400});}
    if(!incomingCourse||incomingCourse.id!==classId||!Array.isArray(incomingCourse.units))throw Object.assign(new Error('Invalid class identity or schedule'),{code:'INVALID_DOCUMENT',status:400});
    if(![60,90,180,365,730].includes(incomingCourse.video_retention_days??60))throw Object.assign(new Error('Invalid retention policy'),{code:'INVALID_DOCUMENT',status:400});
    validateScheduleHierarchy(incomingCourse);
    active=isInactiveClass(incomingCourse,now)?0:1;
    if(studentCourse)validateScheduleHierarchy(studentCourse);
  }

  if(base_revision===0){
    await validateIncoming();
    const teacherRefs=await mediaReferenceSet(incomingCourse);
    const studentRevision=student_data?1:0;
    let receipt=null;
    try{
      await db.prepare(`
        INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at,asset_set_signature,asset_set_pending_ids,teacher_asset_set_signature,teacher_asset_set_pending_ids,video_retention_days,ends_at)
        VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)
      `).bind(classId,teacherId,active,revision,studentRevision,save_id,teacher_data,student_data,now,assetSignature,assetIdsJson,teacherRefs.signature,teacherRefs.json,incomingCourse.video_retention_days??60,incomingCourse.ends_at??null).run();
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

  // One consistent read of the class head and pre-aggregated activity.
  // SQLite compares compressed bytes (including NULL transitions) without
  // returning the old student BLOB. Do not return the old teacher document
  // for a retry/conflict or an unpublished class with no activity or lesson comments.
  const existing=await db.prepare(`
    SELECT b.teacher_revision,b.student_revision,b.active,b.last_save_id,
      b.student_data IS NOT NULL AS was_published,
      CASE WHEN b.teacher_revision=? THEN b.student_data IS NOT ? ELSE 0 END AS student_changed,
      CASE WHEN b.teacher_revision=? AND
        (b.student_data IS NOT NULL OR COALESCE(a.activity_json,'{}')<>'{}'
         OR EXISTS(SELECT 1 FROM lesson_teacher_comment_blobs WHERE class_id=b.class_id)
         OR EXISTS(SELECT 1 FROM lesson_student_comment_blobs WHERE class_id=b.class_id))
        THEN b.teacher_data END AS teacher_data,
      a.activity_json
    FROM class_blobs b
    LEFT JOIN class_assignment_activity a ON a.class_id=b.class_id
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
  `).bind(base_revision,student_data,base_revision,classId,teacherId).first();
  if(!existing)throw changed();
  if(existing.teacher_revision===revision&&existing.last_save_id===save_id){
    return {class_id:classId,revision:existing.teacher_revision,student_revision:existing.student_revision,active:existing.active,save_id};
  }
  if(existing.teacher_revision!==base_revision)throw changed();
  await validateIncoming();
  const teacherRefs=await mediaReferenceSet(incomingCourse);

  // Authoritative deletion lock check and interim in-place edit version sync.
  const startedIds=startedAssignmentIds(existing.activity_json);
  let deletedIds=[], modifiedVersions=Object.create(null), removedLessonIds=[];
  if(existing.teacher_data){
    let existingCourse;
    try{
      existingCourse=await gunzipClassJson(existing.teacher_data);
    }catch{
      throw Object.assign(new Error('Invalid gzip teacher class document'),{code:'INVALID_DOCUMENT',status:400});
    }
    if(existing.was_published||startedIds.size>0){
      ({deletedIds,modifiedVersions}=findChangedOrDeletedAssignments(existingCourse,incomingCourse));
      const alreadyLocked=deletedIds.filter(id=>startedIds.has(id));
      if(alreadyLocked.length){
        throw assignmentLocked(alreadyLocked,'Cannot delete an assignment after students have started working on it.');
      }
    }
    removedLessonIds=findRemovedLessonIds(existingCourse,incomingCourse);
  }

  const studentChanged=Boolean(existing.student_changed);
  const nextStudentRevision=studentChanged?existing.student_revision+1:existing.student_revision;

  // Build atomic SQL activity guard so a concurrent student start cannot be deleted.
  let activityGuardSql='';
  let activityGuardParams=[];
  if(deletedIds.length>0){
    if(deletedIds.length<=MAX_INLINE_LOCK_IDS){
      const placeholders=deletedIds.map(()=>'?').join(',');
      activityGuardSql=` AND NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=? AND assignment_id IN (${placeholders}))`;
      activityGuardParams=[classId,...deletedIds];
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
      SET ends_at=?,video_retention_days=?,active=?,teacher_revision=?,last_save_id=?,teacher_data=?,${studentSetSql}updated_at=?,asset_set_signature=?,
          asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END,
          teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0${activityGuardSql}
    `).bind(incomingCourse.ends_at??null,incomingCourse.video_retention_days??60,active,revision,save_id,teacher_data,...studentSetParams,now,assetSignature,assetSignature,assetIdsJson,...referenceUpdateParams(teacherRefs),classId,teacherId,base_revision,...activityGuardParams);

    const extraStatements=[];
    if(Object.keys(modifiedVersions).length){
      const updatedVersions=JSON.stringify(modifiedVersions);
      extraStatements.push(db.prepare(`
        UPDATE assignment_response_blobs
        SET assignment_version=(SELECT value FROM json_each(?) WHERE key=assignment_id)
        WHERE class_id=? AND assignment_id IN (SELECT key FROM json_each(?))
          AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
      `).bind(updatedVersions,classId,updatedVersions,classId,teacherId,revision,save_id));
    }
    if(removedLessonIds.length){
      const removedJson=JSON.stringify(removedLessonIds);
      extraStatements.push(
        db.prepare(`
          DELETE FROM lesson_teacher_comment_blobs
          WHERE class_id=? AND lesson_id IN (SELECT value FROM json_each(?))
            AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
        `).bind(classId,removedJson,classId,teacherId,revision,save_id),
        db.prepare(`
          DELETE FROM lesson_student_comment_blobs
          WHERE class_id=? AND lesson_id IN (SELECT value FROM json_each(?))
            AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
        `).bind(classId,removedJson,classId,teacherId,revision,save_id)
      );
    }

    const result=extraStatements.length
      ?(await db.batch([save,...extraStatements]))[0]
      :await save.run();
    const changes=result?.meta?.changes??result?.changes??0;
    if(changes===0){
      const head=await db.prepare(
        'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
      ).bind(classId,teacherId).first();
      if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
        return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
      }
      if(deletedIds.length>0){
        const latestStarted=await loadStartedAssignmentIds(db,classId);
        const nowLocked=deletedIds.filter(id=>latestStarted.has(id));
        if(nowLocked.length)throw assignmentLocked(nowLocked,'Cannot delete an assignment after students have started working on it.');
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
    // Atomically mark for deletion (enforcing base_revision and zero started assignments),
    // remove orphaned lesson discussion blobs, and clean up the class row.
    const statements=[
      db.prepare(`
        UPDATE class_blobs
        SET teacher_revision=?,last_save_id=?,student_data=NULL,marked_for_deletion=1,updated_at=?
        WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0
          AND NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=?)
      `).bind(revision,save_id,now,classId,teacherId,base_revision,classId),
      db.prepare(`
        DELETE FROM lesson_teacher_comment_blobs
        WHERE class_id=?
          AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=1)
      `).bind(classId,classId,teacherId),
      db.prepare(`
        DELETE FROM lesson_student_comment_blobs
        WHERE class_id=?
          AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=1)
      `).bind(classId,classId,teacherId),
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

export async function inactivateEndedClasses(database,now=Date.now(),{limit=50}={}){
  const db=primary(database);
  const {results}=await db.prepare(`
    SELECT class_id,teacher_id,teacher_revision,student_revision,teacher_data,student_data
    FROM class_blobs
    WHERE active=1 AND marked_for_deletion=0 AND ends_at IS NOT NULL AND ends_at<=?
    LIMIT ?
  `).bind(now,limit).all();
  let updated=0;
  for(const row of results||[]){
    try{
      const course=await gunzipClassJson(row.teacher_data);
      if(!isInactiveClass(course,now))continue;
      const frozen=freezeClassLinks(course);
      const teacherBytes=await gzipClassJson(JSON.stringify(frozen));
      const studentObj=projectStudentClass(frozen);
      const studentBytes=studentObj?await gzipClassJson(canonicalJson(studentObj)):null;
      const oldStudentBytes=row.student_data?new Uint8Array(row.student_data):null;
      const studentChanged=!bytesEqual(oldStudentBytes,studentBytes);
      const nextRevision=row.teacher_revision+1;
      const nextStudentRevision=studentChanged?row.student_revision+1:row.student_revision;
      const saveId='cron-inactivate:'+crypto.randomUUID();
      const studentSql=studentChanged?'student_revision=?,student_data=?,':'';
      const studentParams=studentChanged?[nextStudentRevision,studentBytes]:[];
      const res=await db.prepare(`
        UPDATE class_blobs
        SET active=0,teacher_revision=?,last_save_id=?,teacher_data=?,${studentSql}updated_at=?
        WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND active=1 AND marked_for_deletion=0
      `).bind(nextRevision,saveId,teacherBytes,...studentParams,now,row.class_id,row.teacher_id,row.teacher_revision).run();
      if(res?.meta?.changes??res?.changes??0)updated++;
    }catch(error){
      console.warn('Class inactivation failed',row.class_id,error?.message||error);
    }
  }
  return {processed:(results||[]).length,updated};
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
      JOIN media_references ba ON ba.source_type='class' AND ba.source_id=b.class_id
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
      JOIN media_references ba ON ba.source_type='class' AND ba.source_id=b.class_id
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
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0 AND b.student_data IS NOT NULL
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
