// Per-class compressed blob persistence in D1 (class_blobs).
// Callers authenticate teacherId / student enrollment before calling this module.
import {gunzipJson,gzipText,runBatch} from './gzip-json.js';
import {canonicalClassAssetIds,isCanonicalClassAssetIds} from '../shared/classes-data/asset-set.js';
import {syncMediaReferences,mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {protectedAssignmentSnapshot} from '../shared/classes-data/model.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {validateClassDates,validateScheduleHierarchy} from '../shared/classes-data/scheduling.js';
import {isInactiveClass,projectStudentClass,collectStudentAssetIds} from '../shared/classes-data/class-projection.js';
import {accessStatements,syncGuard,validateSync} from './assignment-sync.js';
import {freezeClassLinks,isLinkedAssignment} from '../shared/classes-data/library-model.js';
import {defaultAssessment} from '../shared/classes-data/instructional-content.js';
import {isCanonicalQuizAssignment} from '../shared/classes-data/studio-records.js';
import {defaultAccommodation,isDefaultAccommodation,validateAccommodation,resolveEffectiveAssessment} from '../shared/classes-data/accommodations.js';

const MAX_CLASS_BLOB_BYTES=1_800_000;
const MAX_CLASS_JSON_BYTES=10_000_000;
const MAX_INLINE_LOCK_IDS=80;
const changed=()=>Object.assign(new Error('A newer version of this class was saved. Load the latest version before saving.'),{code:'WORKSPACE_CHANGED',status:409});
const assignmentLocked=(lockedIds,message='Students have already started working on a modified or deleted assignment. Create a replacement instead.')=>
  Object.assign(new Error(message),{code:'ASSIGNMENT_LOCKED',status:409,locked_assignment_ids:[...new Set(lockedIds)].sort()});
const readOnlyError=(message='This class has ended. Student access is read-only.')=>
  Object.assign(new Error(message),{code:'READ_ONLY',status:403});
const invalidRequest=(message,code='INVALID_REQUEST',status=400)=>
  Object.assign(new Error(message),{code,status});
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const validActive=value=>value===0||value===1;
const primary=db=>db.withSession?.('first-primary')??db;
const isMissingAccommodationTable=error=>/no such table:\s*class_blob_assignment_(accommodations|attempts)/i.test(String(error?.message||''));

function findAssignmentInCourse(course,assignmentId){
  if(!course||typeof course!=='object'||!Array.isArray(course.units))return null;
  for(const unit of course.units){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='assignment'&&item.id===assignmentId)return item;
    }
  }
  return null;
}

function assignmentExistsInCourse(course,assignmentId){
  return Boolean(findAssignmentInCourse(course,assignmentId));
}

function accommodationFromRow(row){
  if(!row||!row.max_attempts_mode)return defaultAccommodation();
  return {
    max_attempts_mode:row.max_attempts_mode,
    max_attempts:row.max_attempts??null,
    time_limit_mode:row.time_limit_mode,
    time_limit_seconds:row.time_limit_seconds??null,
    continuous_recording_mode:row.continuous_recording_mode
  };
}

function applyStudentAccommodations(course,accommodationMap){
  if(!course||typeof course!=='object'||!accommodationMap||accommodationMap.size===0)return course;
  return {
    ...course,
    units:Array.isArray(course.units)?course.units.map(unit=>({
      ...unit,
      items:Array.isArray(unit?.items)?unit.items.map(item=>{
        if(item?.type!=='assignment')return item;
        const acc=accommodationMap.get(item.id);
        if(!acc||isDefaultAccommodation(acc)||isCanonicalQuizAssignment(item))return item;
        return {
          ...item,
          assessment:resolveEffectiveAssessment(item.assessment,acc)
        };
      }):[]
    })):[]
  };
}

function filterDeniedAssignments(course,deniedIds){
  if(!course||typeof course!=='object'||!deniedIds||deniedIds.size===0)return course;
  return {
    ...course,
    units:Array.isArray(course.units)?course.units.map(unit=>({
      ...unit,
      items:Array.isArray(unit?.items)?unit.items.filter(item=>!(item?.type==='assignment'&&deniedIds.has(item.id))):[]
    })):[]
  };
}

export async function hasStudentAssignmentAccess(database,userId,classId,assignmentId){
  if(!validId(userId)||!validId(classId)||!validId(assignmentId))return false;
  const db=primary(database);
  const row=await db.prepare(`
    SELECT 1
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.class_id=? AND m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
      AND NOT EXISTS (
        SELECT 1
        FROM class_blob_assignment_restrictions r
        WHERE r.class_id=m.class_id AND r.assignment_id=?
          AND NOT EXISTS (
            SELECT 1 FROM class_blob_assignment_grants g
            WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=m.user_id
          )
      )
  `).bind(classId,userId,assignmentId).first();
  return Boolean(row);
}

async function checkRestrictedClassAssetAccess(db,userId,assetId,classIds){
  const placeholders=classIds.map(()=>'?').join(',');
  const [blobRes,deniedRes]=await runBatch(db,[
    db.prepare(`SELECT class_id,student_data FROM class_blobs WHERE class_id IN (${placeholders}) AND student_data IS NOT NULL AND marked_for_deletion=0`).bind(...classIds),
    db.prepare(`
      SELECT r.class_id,r.assignment_id
      FROM class_blob_assignment_restrictions r
      WHERE r.class_id IN (${placeholders})
        AND NOT EXISTS (
          SELECT 1 FROM class_blob_assignment_grants g
          WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=?
        )
    `).bind(...classIds,userId)
  ]);
  const deniedByClass=new Map();
  for(const row of deniedRes?.results||[]){
    if(!validId(row.assignment_id))continue;
    let set=deniedByClass.get(row.class_id);
    if(!set){set=new Set();deniedByClass.set(row.class_id,set);}
    set.add(row.assignment_id);
  }
  const courses=await Promise.all((blobRes?.results||[]).map(async row=>row?.student_data
    ?{classId:row.class_id,course:await gunzipClassJson(row.student_data)}:null));
  for(const entry of courses){
    if(!entry)continue;
    const filtered=filterDeniedAssignments(entry.course,deniedByClass.get(entry.classId)||new Set());
    if(collectStudentAssetIds(filtered).includes(assetId))return true;
  }
  return false;
}

export async function hasAuthorizedStudentClassAsset(database,userId,assetId,{allowExpired=false,requiredOwnerId=null}={}){
  if(!validId(userId)||!validId(assetId))return false;
  const db=primary(database);
  const liveFilter=allowExpired
    ? ''
    : "ba.retired_at IS NULL AND (ba.expires_at IS NULL OR ba.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND ";
  const ownerSql=requiredOwnerId?' AND b.teacher_id=?':'';
  const bindings=requiredOwnerId?[assetId,userId,requiredOwnerId]:[assetId,userId];
  const {results}=await db.prepare(`
    SELECT DISTINCT b.class_id,
      EXISTS (
        SELECT 1 FROM class_blob_assignment_restrictions r
        WHERE r.class_id=b.class_id
          AND NOT EXISTS (
            SELECT 1 FROM class_blob_assignment_grants g
            WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=m.user_id
          )
      ) AS has_denied
    FROM media_references ba
    JOIN class_blob_memberships m ON m.class_id=ba.source_id
    JOIN class_blobs b ON b.class_id=ba.source_id
    WHERE ${liveFilter}ba.source_type='class' AND ba.asset_id=? AND m.user_id=?
      AND b.student_data IS NOT NULL AND b.marked_for_deletion=0${ownerSql}
  `).bind(...bindings).all();
  if(!results?.length)return false;
  if(results.some(row=>Number(row.has_denied)===0))return true;
  return checkRestrictedClassAssetAccess(db,userId,assetId,results.map(row=>row.class_id));
}

export async function loadTeacherClassAssignmentAccessMap(database,teacherId,{active=null,classId=null}={}){
  if(!validId(teacherId))throw new TypeError('Invalid teacher ID');
  const db=primary(database);
  const filters=['b.teacher_id=?','b.marked_for_deletion=0'];
  const bindings=[teacherId];
  if(validId(classId)){
    filters.push('r.class_id=?');
    bindings.push(classId);
  }else if(active===0||active===1){
    filters.push('b.active=?');
    bindings.push(active);
  }
  const {results}=await db.prepare(`
    SELECT r.class_id, r.assignment_id, COUNT(DISTINCT g.user_id) AS grant_count
    FROM class_blob_assignment_restrictions r
    JOIN class_blobs b ON b.class_id=r.class_id
    LEFT JOIN class_blob_assignment_grants g ON g.class_id=r.class_id AND g.assignment_id=r.assignment_id
    WHERE ${filters.join(' AND ')}
    GROUP BY r.class_id, r.assignment_id
  `).bind(...bindings).all();
  const byClass=new Map();
  for(const row of results||[]){
    let map=byClass.get(row.class_id);
    if(!map){map=Object.create(null);byClass.set(row.class_id,map);}
    map[row.assignment_id]=Number(row.grant_count||0);
  }
  return byClass;
}

const gunzipClassJson=blob=>gunzipJson(blob,MAX_CLASS_JSON_BYTES);
const gzipClassJson=value=>gzipText(value,{
  maxJsonBytes:MAX_CLASS_JSON_BYTES,
  maxBlobBytes:MAX_CLASS_BLOB_BYTES,
  onTooLarge:()=>Object.assign(new Error('Class exceeds size limit'),{code:'INVALID_DOCUMENT',status:413})
});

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
        linked:isLinkedAssignment(item),snapshot:protectedAssignmentSnapshot(item),
        definition_revision:item.definition_revision
      });
    }
  }
  return map;
}

function findChangedOrDeletedAssignments(existingCourse,incomingCourse,ops){
  const existingMap=indexAssignments(existingCourse);
  const incomingMap=indexAssignments(incomingCourse);
  const deletedIds=[], protectedEditedIds=[], modifiedVersions=Object.create(null);
  for(const [assignmentId,oldInfo] of existingMap.entries()){
    const newInfo=incomingMap.get(assignmentId);
    if(!newInfo){
      deletedIds.push(assignmentId);
    }else if(newInfo.unit_id!==oldInfo.unit_id||newInfo.snapshot!==oldInfo.snapshot){
      if(oldInfo.linked){
        if(!ops?.some(op=>op.id===assignmentId&&op.type==='in_place_protected'))throw assignmentLocked([assignmentId]);
      }else{
        if(newInfo.snapshot!==oldInfo.snapshot)protectedEditedIds.push(assignmentId);
        modifiedVersions[assignmentId]=newInfo.definition_revision;
      }
    }else if(oldInfo.definition_revision!==newInfo.definition_revision){
      // Re-key existing responses when upgrading an unchanged legacy definition.
      modifiedVersions[assignmentId]=newInfo.definition_revision;
    }
  }
  return {deletedIds,protectedEditedIds,modifiedVersions};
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
  const accessFilters=['b.teacher_id=?','b.marked_for_deletion=0'];
  const accessBindings=[teacherId];
  if(active===0||active===1){
    accessFilters.push('b.active=?');
    accessBindings.push(active);
  }
  const [classRes,accessRes]=await runBatch(db,[
    db.prepare(`
      SELECT b.class_id,b.active,b.teacher_revision,b.student_revision,b.updated_at,b.last_save_id,b.member_count,
        a.activity_json,r.activity_json AS review_activity_json
      FROM class_blobs b
      LEFT JOIN class_assignment_activity a ON a.class_id=b.class_id
      LEFT JOIN class_comment_review_activity r ON r.class_id=b.class_id
      WHERE b.teacher_id=? AND b.marked_for_deletion=0${activeFilter}${publishedOnly?' AND b.student_data IS NOT NULL':''}
      ORDER BY b.class_id
    `).bind(...bindings),
    db.prepare(`
      SELECT r.class_id, r.assignment_id, COUNT(DISTINCT g.user_id) AS grant_count
      FROM class_blob_assignment_restrictions r
      JOIN class_blobs b ON b.class_id=r.class_id
      LEFT JOIN class_blob_assignment_grants g ON g.class_id=r.class_id AND g.assignment_id=r.assignment_id
      WHERE ${accessFilters.join(' AND ')}
      GROUP BY r.class_id, r.assignment_id
    `).bind(...accessBindings)
  ]);
  const accessMap=new Map();
  for(const row of accessRes?.results||[]){
    let map=accessMap.get(row.class_id);
    if(!map){map=Object.create(null);accessMap.set(row.class_id,map);}
    map[row.assignment_id]=Number(row.grant_count||0);
  }
  return (classRes?.results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.teacher_revision,
    student_revision:row.student_revision,
    updated_at:row.updated_at,
    last_save_id:row.last_save_id,
    member_count:Number(row.member_count||0),
    activity:mergeReviewActivity(parseClassActivityJson(row.activity_json),row.review_activity_json),
    assignment_access:accessMap.get(row.class_id)||{}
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

async function parseAndValidateIncomingClass({teacher_data,student_data,classId,now}){
  let incomingCourse,studentCourse=null;
  try{
    [incomingCourse,studentCourse]=await Promise.all([
      gunzipClassJson(teacher_data),
      student_data?gunzipClassJson(student_data):Promise.resolve(null)
    ]);
  }catch{throw Object.assign(new Error('Invalid gzip class document'),{code:'INVALID_DOCUMENT',status:400});}
  if(!incomingCourse||incomingCourse.id!==classId||!Array.isArray(incomingCourse.units)){
    throw Object.assign(new Error('Invalid class identity or schedule'),{code:'INVALID_DOCUMENT',status:400});
  }
  if(![60,90,180,365,730].includes(incomingCourse.video_retention_days??60)){
    throw Object.assign(new Error('Invalid retention policy'),{code:'INVALID_DOCUMENT',status:400});
  }
  validateScheduleHierarchy(incomingCourse);
  const active=isInactiveClass(incomingCourse,now)?0:1;
  if(studentCourse){
    validateScheduleHierarchy(studentCourse);
    if(['starts_at','ends_at','timezone'].some(key=>(studentCourse[key]??null)!==(incomingCourse[key]??null))){
      throw invalidRequest('Student and teacher class schedules must agree.');
    }
  }
  return {incomingCourse,studentCourse,active};
}

async function insertNewTeacherClass({
  db,teacherId,classId,revision,save_id,teacher_data,student_data,assetSignature,assetIdsJson,incomingCourse,active,now
}){
  const teacherRefs=await mediaReferenceSet(incomingCourse);
  const studentRevision=student_data?1:0;
  try{
    await db.prepare(`
      INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at,asset_set_signature,asset_set_pending_ids,teacher_asset_set_signature,teacher_asset_set_pending_ids,video_retention_days,ends_at)
      VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)
    `).bind(classId,teacherId,active,revision,studentRevision,save_id,teacher_data,student_data,now,assetSignature,assetIdsJson,teacherRefs.signature,teacherRefs.json,incomingCourse.video_retention_days??60,incomingCourse.ends_at??null).run();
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

function buildActivityGuardSql(deletedIds,protectedEditedIds,classId,startedIds,sync_ops){
  let activityGuardSql='';
  let activityGuardParams=[];
  const guardedIds=[...new Set([...deletedIds,...protectedEditedIds])];
  if(guardedIds.length>0){
    if(guardedIds.length<=MAX_INLINE_LOCK_IDS){
      const placeholders=guardedIds.map(()=>'?').join(',');
      activityGuardSql=` AND NOT EXISTS (
        SELECT 1 FROM assignment_response_blobs WHERE class_id=? AND assignment_id IN (${placeholders})
      )`;
      activityGuardParams=[classId,...guardedIds];
    }else{
      activityGuardSql=' AND (SELECT COUNT(DISTINCT assignment_id) FROM assignment_response_blobs WHERE class_id=?)=?';
      activityGuardParams=[classId,startedIds.size];
    }
  }
  if(sync_ops){
    activityGuardSql+=syncGuard;
    activityGuardParams.push(classId,JSON.stringify(sync_ops));
  }
  return {activityGuardSql,activityGuardParams};
}

function buildSaveExtraStatements({db,grants,modifiedVersions,deletedIds,removedLessonIds,hasRestrictions,classId,teacherId,revision,save_id,now}){
  const extraStatements=accessStatements(db,grants,classId,teacherId,revision,save_id,now);
  if(Object.keys(modifiedVersions).length){
    const updatedVersions=JSON.stringify(modifiedVersions);
    extraStatements.push(db.prepare(`
      UPDATE assignment_response_blobs
      SET assignment_version=(SELECT value FROM json_each(?) WHERE key=assignment_id)
      WHERE class_id=? AND assignment_id IN (SELECT key FROM json_each(?))
        AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
    `).bind(updatedVersions,classId,updatedVersions,classId,teacherId,revision,save_id));
  }
  if(deletedIds.length&&hasRestrictions){
    const deletedJson=JSON.stringify(deletedIds);
    extraStatements.push(db.prepare(`
      DELETE FROM class_blob_assignment_restrictions
      WHERE class_id=? AND assignment_id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)
    `).bind(classId,deletedJson,classId,teacherId,revision,save_id));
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
  return extraStatements;
}

async function resolveZeroChangesSave({db,classId,teacherId,base_revision,revision,save_id,sync_ops,deletedIds,protectedEditedIds}){
  const head=await db.prepare(
    'SELECT teacher_revision,student_revision,active,last_save_id FROM class_blobs WHERE class_id=? AND teacher_id=?'
  ).bind(classId,teacherId).first();
  if(head&&head.teacher_revision===revision&&head.last_save_id===save_id){
    return {class_id:classId,revision:head.teacher_revision,student_revision:head.student_revision,active:head.active,save_id};
  }
  if(sync_ops&&head&&head.teacher_revision===base_revision){
    throw invalidRequest('Student participation changed. Refresh and retry.','SPLIT_CONFLICT',409);
  }
  if(deletedIds.length>0){
    const latestStarted=await loadStartedAssignmentIds(db,classId);
    const nowLocked=deletedIds.filter(id=>latestStarted.has(id));
    if(nowLocked.length)throw assignmentLocked(nowLocked,'Cannot delete an assignment after students have started working on it.');
  }
  if(protectedEditedIds.length>0&&head&&head.teacher_revision===base_revision){
    throw assignmentLocked(protectedEditedIds,'Students have already started this assignment. Protected content cannot be edited in place.');
  }
  throw changed();
}

function validateTeacherClassSaveArgs({teacherId,classId,save_id,active,base_revision,now,teacher_data,student_data}){
  const invalidStudent=student_data!==null&&(!(student_data instanceof Uint8Array)||!student_data.byteLength||student_data.byteLength>MAX_CLASS_BLOB_BYTES);
  if(!validId(teacherId)||!validId(classId)||!validId(save_id)||!validActive(active)||
    !Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0||
    !(teacher_data instanceof Uint8Array)||!teacher_data.byteLength||teacher_data.byteLength>MAX_CLASS_BLOB_BYTES||
    invalidStudent){
    throw new TypeError('Invalid class save');
  }
}

async function computeExistingClassDiffs({existingCourse,incomingCourse,studentCourse,sync_ops,existing,startedIds,now}){
  let grants=[],deletedIds=[],protectedEditedIds=[],modifiedVersions=Object.create(null),removedLessonIds=[];
  if(!existingCourse)return {grants,deletedIds,protectedEditedIds,modifiedVersions,removedLessonIds};
  validateClassDates(incomingCourse,existingCourse);
  if(sync_ops)grants=await validateSync(existingCourse,incomingCourse,studentCourse,sync_ops,now);
  const hasLinked=Boolean(existingCourse.units&&existingCourse.units.some(u=>u.items&&u.items.some(isLinkedAssignment)));
  if(sync_ops||existing.was_published||startedIds.size>0||existing.has_restrictions||hasLinked){
    ({deletedIds,protectedEditedIds,modifiedVersions}=findChangedOrDeletedAssignments(existingCourse,incomingCourse,sync_ops));
    const alreadyLocked=deletedIds.filter(id=>startedIds.has(id));
    if(alreadyLocked.length)throw assignmentLocked(alreadyLocked,'Cannot delete an assignment after students have started working on it.');
    const lockedProtected=protectedEditedIds.filter(id=>startedIds.has(id));
    if(lockedProtected.length)throw assignmentLocked(lockedProtected,'Students have already started this assignment. Protected content cannot be edited in place.');
  }
  removedLessonIds=findRemovedLessonIds(existingCourse,incomingCourse);
  return {grants,deletedIds,protectedEditedIds,modifiedVersions,removedLessonIds};
}

async function executeTeacherClassUpdate({
  db,teacherId,classId,base_revision,revision,save_id,teacher_data,student_data,
  assetSignature,assetIdsJson,incomingCourse,existing,studentRefs:teacherRefs,
  active:nextActive,grants,modifiedVersions,deletedIds,protectedEditedIds,removedLessonIds,startedIds,sync_ops,now
}){
  const studentChanged=Boolean(existing.student_changed);
  const nextStudentRevision=studentChanged?existing.student_revision+1:existing.student_revision;
  const {activityGuardSql,activityGuardParams}=buildActivityGuardSql(deletedIds,protectedEditedIds,classId,startedIds,sync_ops);
  try{
    const studentSetSql=studentChanged?'student_revision=?,student_data=?,':'';
    const studentSetParams=studentChanged?[nextStudentRevision,student_data]:[];
    const save=db.prepare(`
      UPDATE class_blobs
      SET ends_at=?,video_retention_days=?,active=?,teacher_revision=?,last_save_id=?,teacher_data=?,${studentSetSql}updated_at=?,asset_set_signature=?,
          asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END,
          teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND marked_for_deletion=0${activityGuardSql}
    `).bind(incomingCourse.ends_at??null,incomingCourse.video_retention_days??60,nextActive,revision,save_id,teacher_data,...studentSetParams,now,assetSignature,assetSignature,assetIdsJson,...referenceUpdateParams(teacherRefs),classId,teacherId,base_revision,...activityGuardParams);

    const extraStatements=buildSaveExtraStatements({
      db,grants,modifiedVersions,deletedIds,removedLessonIds,hasRestrictions:existing.has_restrictions,
      classId,teacherId,revision,save_id,now
    });
    const result=extraStatements.length?(await db.batch([save,...extraStatements]))[0]:await save.run();
    const changes=(result&&result.meta?result.meta.changes:result&&result.changes)??0;
    if(changes===0){
      return await resolveZeroChangesSave({db,classId,teacherId,base_revision,revision,save_id,sync_ops,deletedIds,protectedEditedIds});
    }
    return {class_id:classId,revision,student_revision:nextStudentRevision,active:nextActive,save_id};
  }catch(error){
    if(error&&(error.code==='WORKSPACE_CHANGED'||error.code==='ASSIGNMENT_LOCKED'))throw error;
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

export async function saveTeacherClass(database,teacherId,classId,{base_revision,save_id,active,teacher_data,student_data=null,student_asset_ids=[],student_asset_signature=null,sync_ops=null},now=Date.now()){
  validateTeacherClassSaveArgs({teacherId,classId,save_id,active,base_revision,now,teacher_data,student_data});
  const db=primary(database);
  const revision=base_revision+1;
  const {signature:assetSignature,json:assetIdsJson}=await verifiedClassAssetSet(student_data,student_asset_ids,student_asset_signature);

  if(base_revision===0){
    if(sync_ops)throw invalidRequest('Cannot split a new class.');
    const {incomingCourse,active:nextActive}=await parseAndValidateIncomingClass({teacher_data,student_data,classId,now});
    validateClassDates(incomingCourse);
    return insertNewTeacherClass({db,teacherId,classId,revision,save_id,teacher_data,student_data,assetSignature,assetIdsJson,incomingCourse,active:nextActive,now});
  }

  const existing=await db.prepare(`
    SELECT b.teacher_revision,b.student_revision,b.active,b.last_save_id,
      b.student_data IS NOT NULL AS was_published,
      EXISTS(SELECT 1 FROM class_blob_assignment_restrictions WHERE class_id=b.class_id) AS has_restrictions,
      CASE WHEN b.teacher_revision=? THEN b.student_data IS NOT ? ELSE 0 END AS student_changed,
      CASE WHEN b.teacher_revision=? THEN b.teacher_data END AS teacher_data,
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
  if(!existing.teacher_data)throw invalidRequest('Cannot verify the original class.');
  const [{incomingCourse,studentCourse,active:nextActive},existingCourse]=await Promise.all([
    parseAndValidateIncomingClass({teacher_data,student_data,classId,now}),
    gunzipClassJson(existing.teacher_data).catch(()=>{
      throw Object.assign(new Error('Invalid gzip teacher class document'),{code:'INVALID_DOCUMENT',status:400});
    })
  ]);
  const teacherRefs=await mediaReferenceSet(incomingCourse);
  const startedIds=startedAssignmentIds(existing.activity_json);
  const {grants,deletedIds,protectedEditedIds,modifiedVersions,removedLessonIds}=await computeExistingClassDiffs({
    existingCourse,incomingCourse,studentCourse,sync_ops,existing,startedIds,now
  });
  return executeTeacherClassUpdate({
    db,teacherId,classId,base_revision,revision,save_id,teacher_data,student_data,
    assetSignature,assetIdsJson,incomingCourse,existing,studentRefs:teacherRefs,
    active:nextActive,grants,modifiedVersions,deletedIds,protectedEditedIds,removedLessonIds,startedIds,sync_ops,now
  });
}

async function runDeleteClassBatch({db,teacherId,classId,base_revision,revision,save_id,now}){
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
    db.prepare('DELETE FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=1').bind(classId,teacherId)
  ];
  const results=await db.batch(statements);
  const first=results&&results[0];
  const updated=(first&&first.meta?first.meta.changes:first&&first.changes)??0;
  if(updated===0){
    const latestStarted=await loadStartedAssignmentIds(db,classId);
    if(latestStarted.size>0){
      throw assignmentLocked([...latestStarted],'Cannot delete this class because students have started working on one or more assignments.');
    }
    throw changed();
  }
  return {class_id:classId,deleted:true,revision,save_id};
}

export async function deleteTeacherClass(database,teacherId,classId,{base_revision,save_id},now=Date.now()){
  if(!validId(teacherId)||!validId(classId)||!validId(save_id)||
    !Number.isSafeInteger(base_revision)||base_revision<1||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0)
    throw new TypeError('Invalid class deletion');

  const db=primary(database);
  const revision=base_revision+1;
  const existing=await db.prepare('SELECT teacher_id,teacher_revision,last_save_id FROM class_blobs WHERE class_id=?').bind(classId).first();
  if(!existing)return {class_id:classId,deleted:true,revision,save_id};
  if(existing.teacher_id!==teacherId||existing.teacher_revision!==base_revision)throw changed();

  const startedIds=await loadStartedAssignmentIds(db,classId);
  if(startedIds.size>0){
    throw assignmentLocked([...startedIds],'Cannot delete this class because students have started working on one or more assignments.');
  }
  try{
    return await runDeleteClassBatch({db,teacherId,classId,base_revision,revision,save_id,now});
  }catch(error){
    if(error&&(error.code==='WORKSPACE_CHANGED'||error.code==='ASSIGNMENT_LOCKED'))throw error;
    const head=await db.prepare('SELECT teacher_id FROM class_blobs WHERE class_id=?').bind(classId).first();
    if(!head)return {class_id:classId,deleted:true,revision,save_id};
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
}

async function inactivateSingleClassRow(db,row,now){
  try{
    const course=await gunzipClassJson(row.teacher_data);
    if(!isInactiveClass(course,now))return false;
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
    return Boolean((res&&res.meta?res.meta.changes:res&&res.changes)??0);
  }catch(error){
    console.warn('Class inactivation failed',row.class_id,(error&&error.message)||error);
    return false;
  }
}

export async function inactivateEndedClasses(database,now=Date.now(),{limit=50}={}){
  const db=primary(database);
  let updated=0,processed=0,cursor=null;
  while(updated<limit){
    const {results}=await db.prepare(`
      SELECT class_id,teacher_id,teacher_revision,student_revision,teacher_data,student_data
      FROM class_blobs
      WHERE active=1 AND marked_for_deletion=0 AND ends_at IS NOT NULL AND ends_at<=?
        ${cursor===null?'':'AND class_id>?'}
      ORDER BY class_id
      LIMIT ?
    `).bind(now,...(cursor===null?[]:[cursor]),limit-updated).all();
    if(!results||!results.length)break;
    for(const row of results){
      cursor=row.class_id;
      processed++;
      if(await inactivateSingleClassRow(db,row,now))updated++;
    }
  }
  return {processed,updated};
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
  const membershipStmt=db.prepare(`
    SELECT b.class_id,b.active,b.student_revision,b.updated_at,m.assignment_access_revision
      ${includeAssetRevisions?',b.assets_revision':''}
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    ORDER BY b.class_id
  `).bind(userId);
  let ownRevision=null,results;
  if(includeAssetRevisions){
    const [ownRes,memRes]=await runBatch(db,[
      db.prepare('SELECT own_assets_revision FROM teacher_sync_revisions WHERE teacher_id=?').bind(userId),
      membershipStmt
    ]);
    ownRevision=Number(ownRes?.results?.[0]?.own_assets_revision||0);
    results=memRes?.results;
  }else{
    ({results}=await membershipStmt.all());
  }
  const classes=(results||[]).map(row=>({
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    assignment_access_revision:Number(row.assignment_access_revision||0),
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
  const classStmt=db.prepare(`
      SELECT b.class_id,b.active,b.student_revision,b.student_data,b.updated_at,m.assignment_access_revision
      FROM class_blob_memberships m
      JOIN class_blobs b ON b.class_id=m.class_id
      WHERE m.user_id=? AND b.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    `).bind(userId,classId);
  const deniedStmt=db.prepare(`
      SELECT r.assignment_id
      FROM class_blob_assignment_restrictions r
      WHERE r.class_id=?
        AND NOT EXISTS (
          SELECT 1 FROM class_blob_assignment_grants g
          WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=?
        )
    `).bind(classId,userId);
  let classRes,deniedRes,accRes;
  try{
    [classRes,deniedRes,accRes]=await runBatch(db,[
      classStmt,
      deniedStmt,
      db.prepare(`
        SELECT assignment_id,max_attempts_mode,max_attempts,time_limit_mode,time_limit_seconds,continuous_recording_mode
        FROM class_blob_assignment_accommodations
        WHERE class_id=? AND user_id=?
      `).bind(classId,userId)
    ]);
  }catch(error){
    if(!isMissingAccommodationTable(error))throw error;
    [classRes,deniedRes]=await runBatch(db,[classStmt,deniedStmt]);
    accRes={results:[]};
  }
  const row=classRes?.results?.[0];
  if(!row)return null;
  const deniedIds=new Set((deniedRes?.results||[]).map(r=>r.assignment_id).filter(validId));
  const accommodationMap=new Map();
  for(const r of accRes?.results||[]){
    if(!validId(r.assignment_id))continue;
    accommodationMap.set(r.assignment_id,accommodationFromRow(r));
  }
  let data=new Uint8Array(row.student_data);
  if(deniedIds.size>0||accommodationMap.size>0){
    let course=await gunzipClassJson(data);
    if(deniedIds.size>0)course=filterDeniedAssignments(course,deniedIds);
    if(accommodationMap.size>0)course=applyStudentAccommodations(course,accommodationMap);
    data=await gzipClassJson(canonicalJson(course));
  }
  return {
    class_id:row.class_id,
    active:row.active,
    revision:row.student_revision,
    assignment_access_revision:Number(row.assignment_access_revision||0),
    updated_at:row.updated_at,
    data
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

async function loadUnrestrictedStudentAssets(db,userId,includeAssetRevisions){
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
          )),
          'class_access_revisions',json((
            SELECT json_group_array(json_array(m.class_id,m.assignment_access_revision))
            FROM class_blob_memberships m JOIN class_blobs b ON b.class_id=m.class_id
            WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
          ))
        )`:''}
    ORDER BY id
  `).bind(userId,userId,...(includeAssetRevisions?[userId,userId,userId]:[])).all();
  if(!includeAssetRevisions)return (results||[]).map(formatAssetRow);
  const snapshot=(results||[]).find(row=>row.revision_snapshot!=null);
  if(!snapshot)throw Error('Missing student asset revision snapshot');
  return {
    ...JSON.parse(snapshot.revision_snapshot),
    assets:(results||[]).filter(row=>row.revision_snapshot==null).map(formatAssetRow)
  };
}

function indexDeniedByClass(deniedRows){
  const deniedByClass=new Map();
  for(const row of deniedRows){
    let set=deniedByClass.get(row.class_id);
    if(!set){set=new Set();deniedByClass.set(row.class_id,set);}
    set.add(row.assignment_id);
  }
  return deniedByClass;
}

export async function loadEnrolledStudentAssets(database,userId,{includeAssetRevisions=false}={}){
  if(!validId(userId))throw new TypeError('Invalid user ID');
  const db=primary(database);
  const {results:deniedRows}=await db.prepare(`
    SELECT DISTINCT r.class_id, r.assignment_id
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    JOIN class_blob_assignment_restrictions r ON r.class_id=b.class_id
    WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
      AND NOT EXISTS (
        SELECT 1 FROM class_blob_assignment_grants g
        WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=m.user_id
      )
  `).bind(userId).all();

  if(!deniedRows||!deniedRows.length){
    return loadUnrestrictedStudentAssets(db,userId,includeAssetRevisions);
  }

  const deniedByClass=indexDeniedByClass(deniedRows);
  const restrictedJson=JSON.stringify([...deniedByClass.keys()]);
  const ownRevRow=includeAssetRevisions
    ?await db.prepare('SELECT own_assets_revision FROM teacher_sync_revisions WHERE teacher_id=?').bind(userId).first()
    :null;
  const ownRev=ownRevRow?Number(ownRevRow.own_assets_revision||0):0;
  const {results:classRows}=await db.prepare(`
    SELECT b.class_id,b.assets_revision,m.assignment_access_revision,
      CASE WHEN b.class_id IN (SELECT value FROM json_each(?)) THEN b.student_data ELSE NULL END AS student_data
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    ORDER BY b.class_id
  `).bind(restrictedJson,userId).all();

  const unrestrictedClassIds=[];
  const filteredAssetIds=new Set();
  const classAssetRevisions=[];
  const classAccessRevisions=[];
  for(const row of classRows||[]){
    classAssetRevisions.push([row.class_id,Number(row.assets_revision||0)]);
    classAccessRevisions.push([row.class_id,Number(row.assignment_access_revision||0)]);
    const deniedIds=deniedByClass.get(row.class_id);
    if(deniedIds&&row.student_data){
      const course=await gunzipClassJson(row.student_data);
      for(const assetId of collectStudentAssetIds(filterDeniedAssignments(course,deniedIds))){
        filteredAssetIds.add(assetId);
      }
    }else if(!deniedIds){
      unrestrictedClassIds.push(row.class_id);
    }
  }

  const unrestrictedJson=JSON.stringify(unrestrictedClassIds);
  const filteredAssetJson=JSON.stringify([...filteredAssetIds]);
  const {results}=await db.prepare(`
    SELECT v.id AS id,v.kind,v.filename,v.mime,v.size,v.metadata_json,v.archive_expires_at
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
        AND b.class_id IN (SELECT value FROM json_each(?))
      UNION
      SELECT ba.asset_id AS id
      FROM class_blob_memberships m
      JOIN class_blobs b ON b.class_id=m.class_id
      JOIN media_references ba ON ba.source_type='class' AND ba.source_id=b.class_id
      WHERE m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
        AND b.class_id IN (SELECT value FROM json_each(?))
        AND ba.asset_id IN (SELECT value FROM json_each(?))
    ) ids
    JOIN assets v ON v.id=ids.id
    WHERE v.archive_deleted_at IS NULL
      AND NOT EXISTS(
        SELECT 1 FROM media_workflows w
        WHERE w.asset_id=v.id AND w.asset_id IS NOT NULL AND w.status<>'committed'
      )
    ORDER BY v.id
  `).bind(userId,userId,unrestrictedJson,userId,restrictedJson,filteredAssetJson).all();

  const assets=(results||[]).map(formatAssetRow);
  if(!includeAssetRevisions)return assets;
  return {
    own_assets_revision:ownRev,
    class_asset_revisions:classAssetRevisions,
    class_access_revisions:classAccessRevisions,
    assets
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
    'SELECT class_id,active FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,teacherId).first();
  if(!owned)return null;
  const [activeRes,removedRes]=await db.batch([
    db.prepare(`
      SELECT m.id,m.email,u.display_name,m.user_id,m.created_at
      FROM class_blob_memberships m
      LEFT JOIN users u ON u.id=m.user_id
      WHERE m.class_id=?
      ORDER BY COALESCE(NULLIF(TRIM(u.display_name),''),m.email) COLLATE NOCASE ASC,m.created_at ASC
    `).bind(classId),
    db.prepare(`
      SELECT r.user_id,u.display_name,u.email
      FROM class_blob_invitation_removals r
      LEFT JOIN users u ON u.id=r.user_id
      WHERE r.class_id=?
      ORDER BY COALESCE(NULLIF(TRIM(u.display_name),''),COALESCE(u.email,r.user_id)) COLLATE NOCASE ASC
    `).bind(classId)
  ]);
  return {
    class_id:classId,
    editable:Number(owned.active)===1,
    members:(activeRes?.results||[]).map(row=>({
      id:row.id,
      email:row.email,
      display_name:row.display_name||null,
      user_id:row.user_id,
      created_at:row.created_at
    })),
    removed_members:(removedRes?.results||[]).map(row=>({
      user_id:row.user_id,
      display_name:row.display_name||null,
      email:row.email||null
    }))
  };
}

function normalizeMemberSelection(selection){
  if(Array.isArray(selection)){
    return {membershipIds:[...new Set(selection.filter(validId))],userIds:[]};
  }
  const obj=selection||{};
  return {
    membershipIds:[...new Set((obj.membership_ids||[]).filter(validId))],
    userIds:[...new Set((obj.user_ids||[]).filter(validId))]
  };
}

async function deleteSelectedMembers(db,classId,membershipIds,userIds){
  if(!membershipIds.length&&!userIds.length)return 0;
  const clauses=[];
  const params=[classId];
  if(membershipIds.length){
    clauses.push(`id IN (${membershipIds.map(()=>'?').join(',')})`);
    params.push(...membershipIds);
  }
  if(userIds.length){
    clauses.push(`user_id IN (${userIds.map(()=>'?').join(',')})`);
    params.push(...userIds);
  }
  const filterSql=`class_id=? AND (${clauses.join(' OR ')})`;
  const results=await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO class_blob_invitation_removals(class_id,user_id)
      SELECT class_id,user_id FROM class_blob_memberships
      WHERE ${filterSql}
    `).bind(...params),
    db.prepare(`DELETE FROM class_blob_memberships WHERE ${filterSql}`).bind(...params)
  ]);
  const del=results&&results[1];
  return (del&&del.meta?del.meta.changes:del&&del.changes)??0;
}

export async function removeTeacherClassMembers(database,teacherId,classId,selection){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const {membershipIds,userIds}=normalizeMemberSelection(selection);
  const db=primary(database);
  const owned=await db.prepare(
    'SELECT class_id,active FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,teacherId).first();
  if(!owned)return null;
  if(Number(owned.active)!==1)throw readOnlyError('This class has ended. Student access is read-only.');
  const removed=await deleteSelectedMembers(db,classId,membershipIds,userIds);
  const [latest,accessMap]=await Promise.all([
    loadTeacherClassMembers(db,teacherId,classId),
    loadTeacherClassAssignmentAccessMap(db,teacherId,{classId})
  ]);
  return {
    removed,
    editable:latest?latest.editable:true,
    members:(latest&&latest.members)||[],
    removed_members:(latest&&latest.removed_members)||[],
    assignment_access:accessMap.get(classId)||{}
  };
}

export async function restoreTeacherClassMembers(database,teacherId,classId,userIds,now=Date.now()){
  if(!validId(teacherId)||!validId(classId))throw new TypeError('Invalid teacher ID or class ID');
  const ids=[...new Set((userIds||[]).filter(validId))];
  const db=primary(database);
  const owned=await db.prepare(
    'SELECT class_id,active FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,teacherId).first();
  if(!owned)return null;
  if(Number(owned.active)!==1)throw readOnlyError('This class has ended. Student access is read-only.');
  let restored=0;
  if(ids.length){
    const placeholders=ids.map(()=>'?').join(',');
    const results=await db.batch([
      db.prepare(`
        INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at,assignment_access_revision)
        SELECT lower(hex(randomblob(16))),r.class_id,lower(trim(u.email)),r.user_id,?,?
        FROM class_blob_invitation_removals r
        JOIN users u ON u.id=r.user_id
        WHERE r.class_id=? AND r.user_id IN (${placeholders})
          AND u.email IS NOT NULL AND trim(u.email)<>''
        ON CONFLICT DO NOTHING
      `).bind(now,Math.max(1,now),classId,...ids),
      db.prepare(`
        DELETE FROM class_blob_invitation_removals
        WHERE class_id=? AND user_id IN (${placeholders})
          AND EXISTS(
            SELECT 1 FROM class_blob_memberships m
            WHERE m.class_id=class_blob_invitation_removals.class_id AND m.user_id=class_blob_invitation_removals.user_id
          )
      `).bind(classId,...ids)
    ]);
    const ins=results&&results[0];
    restored=(ins&&ins.meta?ins.meta.changes:ins&&ins.changes)??0;
  }
  const latest=await loadTeacherClassMembers(db,teacherId,classId);
  return {
    restored,
    editable:latest?latest.editable:true,
    members:(latest&&latest.members)||[],
    removed_members:(latest&&latest.removed_members)||[]
  };
}

export async function loadTeacherAssignmentAccess(database,teacherId,classId,assignmentId){
  if(!validId(teacherId)||!validId(classId)||!validId(assignmentId))throw new TypeError('Invalid assignment access lookup');
  const db=primary(database);
  const [headRes,membersRes]=await db.batch([
    db.prepare(`
      SELECT b.class_id,b.active,(b.student_data IS NOT NULL) AS published,
        EXISTS(SELECT 1 FROM assignment_response_blobs WHERE class_id=b.class_id AND assignment_id=?) AS retained,
        EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=b.class_id AND r.assignment_id=?) AS restricted
      FROM class_blobs b
      WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
    `).bind(assignmentId,assignmentId,classId,teacherId),
    db.prepare(`
      SELECT m.user_id,u.display_name,m.email,m.created_at,
        (g.user_id IS NOT NULL) AS granted,
        resp.started_at,resp.submitted_at,
        (resp.assignment_id IS NOT NULL) AS has_activity
      FROM class_blob_memberships m
      LEFT JOIN users u ON u.id=m.user_id
      LEFT JOIN class_blob_assignment_grants g ON g.class_id=m.class_id AND g.assignment_id=? AND g.user_id=m.user_id
      LEFT JOIN assignment_response_blobs resp ON resp.class_id=m.class_id AND resp.assignment_id=? AND resp.student_id=m.user_id
      WHERE m.class_id=?
      ORDER BY COALESCE(NULLIF(TRIM(u.display_name),''),m.email) COLLATE NOCASE ASC,m.created_at ASC
    `).bind(assignmentId,assignmentId,classId)
  ]);
  const head=headRes?.results?.[0];
  if(!head)return null;
  const restricted=Boolean(head.restricted);
  return {
    class_id:classId,
    assignment_id:assignmentId,
    mode:restricted?'selected':'all',
    hasRetainedWork:Boolean(head.retained),
    editable:Number(head.active)===1,
    published:Boolean(head.published),
    members:(membersRes?.results||[]).map(row=>({
      user_id:row.user_id,
      display_name:row.display_name||null,
      email:row.email,
      has_access:!restricted||Boolean(row.granted),
      has_activity:Boolean(row.has_activity),
      started_at:row.started_at??null,
      submitted_at:row.submitted_at??null
    }))
  };
}

async function applyAccessSetMode({db,classId,assignmentId,mode,wasRestricted,now}){
  if(mode==='all'){
    if(!wasRestricted)return;
    await db.batch([
      db.prepare(`
        UPDATE class_blob_memberships
        SET assignment_access_revision=assignment_access_revision+1
        WHERE class_id=?
          AND EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=class_blob_memberships.class_id AND r.assignment_id=?)
          AND NOT EXISTS(SELECT 1 FROM class_blob_assignment_grants g WHERE g.class_id=class_blob_memberships.class_id AND g.assignment_id=? AND g.user_id=class_blob_memberships.user_id)
      `).bind(classId,assignmentId,assignmentId),
      db.prepare('DELETE FROM class_blob_assignment_restrictions WHERE class_id=? AND assignment_id=?').bind(classId,assignmentId)
    ]);
    return;
  }
  if(mode!=='selected')throw invalidRequest('mode must be all or selected.');
  if(wasRestricted)return;
  await db.batch([
    db.prepare('INSERT INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES(?,?,?) ON CONFLICT DO NOTHING').bind(classId,assignmentId,now),
    db.prepare(`
      INSERT OR IGNORE INTO class_blob_assignment_grants(class_id,assignment_id,user_id,created_at)
      SELECT r.class_id,r.assignment_id,m.user_id,?
      FROM class_blob_assignment_restrictions r
      JOIN class_blob_memberships m ON m.class_id=r.class_id
      WHERE r.class_id=? AND r.assignment_id=? AND r.updated_at=?
    `).bind(now,classId,assignmentId,now)
  ]);
}

async function applyAccessGrant({db,classId,assignmentId,userId,wasRestricted,now}){
  if(!validId(userId))throw invalidRequest('user_id is required.');
  const member=await db.prepare('SELECT user_id FROM class_blob_memberships WHERE class_id=? AND user_id=?').bind(classId,userId).first();
  if(!member)throw invalidRequest('Student is not enrolled in this class.','NOT_FOUND',404);
  if(!wasRestricted)return;
  await db.batch([
    db.prepare(`
      UPDATE class_blob_memberships
      SET assignment_access_revision=assignment_access_revision+1
      WHERE class_id=? AND user_id=?
        AND NOT EXISTS(SELECT 1 FROM class_blob_assignment_grants g WHERE g.class_id=? AND g.assignment_id=? AND g.user_id=?)
    `).bind(classId,userId,classId,assignmentId,userId),
    db.prepare('INSERT OR IGNORE INTO class_blob_assignment_grants(class_id,assignment_id,user_id,created_at) VALUES(?,?,?,?)').bind(classId,assignmentId,userId,now)
  ]);
}

async function applyAccessRemove({db,classId,assignmentId,userId,wasRestricted,now}){
  if(!validId(userId))throw invalidRequest('user_id is required.');
  const member=await db.prepare('SELECT user_id FROM class_blob_memberships WHERE class_id=? AND user_id=?').bind(classId,userId).first();
  if(!member)throw invalidRequest('Student is not enrolled in this class.','NOT_FOUND',404);
  const statements=[
    db.prepare('INSERT OR IGNORE INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES(?,?,?)').bind(classId,assignmentId,now)
  ];
  if(!wasRestricted){
    statements.push(
      db.prepare(`
        INSERT OR IGNORE INTO class_blob_assignment_grants(class_id,assignment_id,user_id,created_at)
        SELECT r.class_id,r.assignment_id,m.user_id,?
        FROM class_blob_assignment_restrictions r
        JOIN class_blob_memberships m ON m.class_id=r.class_id
        WHERE r.class_id=? AND r.assignment_id=? AND r.updated_at=? AND m.user_id<>?
      `).bind(now,classId,assignmentId,now,userId)
    );
  }
  statements.push(
    db.prepare('UPDATE class_blob_memberships SET assignment_access_revision=assignment_access_revision+1 WHERE class_id=? AND user_id=?').bind(classId,userId),
    db.prepare('DELETE FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id=? AND user_id=?').bind(classId,assignmentId,userId),
    db.prepare('DELETE FROM assignment_response_blobs WHERE class_id=? AND assignment_id=? AND student_id=?').bind(classId,assignmentId,userId),
    db.prepare('DELETE FROM lesson_student_comment_blobs WHERE class_id=? AND lesson_id=? AND student_id=?').bind(classId,assignmentId,userId)
  );
  await db.batch(statements);
}

async function applyAccessRemoveAll({db,classId,assignmentId,now}){
  await db.batch([
    db.prepare(`
      UPDATE class_blob_memberships
      SET assignment_access_revision=assignment_access_revision+1
      WHERE class_id=?
        AND (
          NOT EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=? AND r.assignment_id=?)
          OR EXISTS(SELECT 1 FROM class_blob_assignment_grants g WHERE g.class_id=? AND g.assignment_id=? AND g.user_id=class_blob_memberships.user_id)
        )
    `).bind(classId,classId,assignmentId,classId,assignmentId),
    db.prepare('INSERT INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at) VALUES(?,?,?) ON CONFLICT(class_id,assignment_id) DO UPDATE SET updated_at=excluded.updated_at').bind(classId,assignmentId,now),
    db.prepare('DELETE FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id=?').bind(classId,assignmentId),
    db.prepare('DELETE FROM assignment_response_blobs WHERE class_id=? AND assignment_id=?').bind(classId,assignmentId),
    db.prepare('DELETE FROM lesson_student_comment_blobs WHERE class_id=? AND lesson_id=?').bind(classId,assignmentId)
  ]);
}

export async function mutateTeacherAssignmentAccess(database,teacherId,classId,assignmentId,body,now=Date.now()){
  if(!validId(teacherId)||!validId(classId)||!validId(assignmentId))throw new TypeError('Invalid assignment access mutation');
  const db=primary(database);
  const owned=await db.prepare(`
    SELECT class_id,active,teacher_data,
      EXISTS(SELECT 1 FROM class_blob_assignment_restrictions WHERE class_id=class_blobs.class_id AND assignment_id=?) AS was_restricted
    FROM class_blobs
    WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0
  `).bind(assignmentId,classId,teacherId).first();
  if(!owned)return null;
  if(Number(owned.active)!==1)throw readOnlyError('This class has ended. Assignment student access is read-only.');
  let course;
  try{course=owned.teacher_data?await gunzipClassJson(owned.teacher_data):null;}catch{course=null;}
  if(!assignmentExistsInCourse(course,assignmentId)){
    throw invalidRequest('Assignment not found in this class.','NOT_FOUND',404);
  }
  const action=body&&body.action;
  const wasRestricted=Boolean(owned.was_restricted);
  if(action==='set_mode')await applyAccessSetMode({db,classId,assignmentId,mode:body.mode,wasRestricted,now});
  else if(action==='grant')await applyAccessGrant({db,classId,assignmentId,userId:body.user_id,wasRestricted,now});
  else if(action==='remove')await applyAccessRemove({db,classId,assignmentId,userId:body.user_id,wasRestricted,now});
  else if(action==='remove_all')await applyAccessRemoveAll({db,classId,assignmentId,now});
  else throw invalidRequest('Unsupported assignment access action.');

  const [accessState,activityRes,accessMap]=await Promise.all([
    loadTeacherAssignmentAccess(db,teacherId,classId,assignmentId),
    loadTeacherClassAssignmentActivity(db,teacherId,classId),
    loadTeacherClassAssignmentAccessMap(db,teacherId,{classId})
  ]);
  const activity={};
  for(const row of (activityRes&&activityRes.assignments)||[]){
    activity[row.assignment_id]={students_started:row.students_started,students_submitted:row.students_submitted};
  }
  return {
    ...accessState,
    activity,
    assignment_access:accessMap.get(classId)||{}
  };
}

async function buildTeacherAssignmentAccommodationsResponse(db,classId,assignmentId,head,item){
  const isQuiz=isCanonicalQuizAssignment(item);
  const defaults=item.assessment?.type==='submission'?item.assessment:defaultAssessment('submission');
  const restricted=Boolean(head.restricted);
  const {results}=await db.prepare(`
    SELECT m.user_id,u.display_name,m.email,m.created_at,
      (g.user_id IS NOT NULL) AS granted,
      acc.max_attempts_mode,acc.max_attempts,acc.time_limit_mode,acc.time_limit_seconds,acc.continuous_recording_mode,
      (SELECT COUNT(*) FROM class_blob_assignment_attempts att
        WHERE att.class_id=m.class_id AND att.assignment_id=? AND att.student_id=m.user_id) AS attempts_used,
      (resp.submitted_at IS NOT NULL) AS has_submission
    FROM class_blob_memberships m
    LEFT JOIN users u ON u.id=m.user_id
    LEFT JOIN class_blob_assignment_grants g ON g.class_id=m.class_id AND g.assignment_id=? AND g.user_id=m.user_id
    LEFT JOIN class_blob_assignment_accommodations acc ON acc.class_id=m.class_id AND acc.assignment_id=? AND acc.user_id=m.user_id
    LEFT JOIN assignment_response_blobs resp ON resp.class_id=m.class_id AND resp.assignment_id=? AND resp.student_id=m.user_id
    WHERE m.class_id=?
    ORDER BY COALESCE(NULLIF(TRIM(u.display_name),''),m.email) COLLATE NOCASE ASC,m.created_at ASC
  `).bind(assignmentId,assignmentId,assignmentId,assignmentId,classId).all();
  return {
    class_id:classId,
    assignment_id:assignmentId,
    editable:Number(head.active)===1&&!isQuiz,
    is_quiz:isQuiz,
    published:Boolean(head.published),
    defaults,
    members:(results||[]).map(row=>{
      const accommodation=accommodationFromRow(row);
      return {
        user_id:row.user_id,
        display_name:row.display_name||null,
        email:row.email,
        has_access:!restricted||Boolean(row.granted),
        attempts_used:Number(row.attempts_used||0),
        has_submission:Boolean(row.has_submission),
        accommodation,
        effective_assessment:isQuiz?defaults:resolveEffectiveAssessment(defaults,accommodation)
      };
    })
  };
}

export async function loadTeacherAssignmentAccommodations(database,teacherId,classId,assignmentId){
  if(!validId(teacherId)||!validId(classId)||!validId(assignmentId))throw new TypeError('Invalid assignment accommodations lookup');
  const db=primary(database);
  const head=await db.prepare(`
    SELECT b.class_id,b.active,b.teacher_data,(b.student_data IS NOT NULL) AS published,
      EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=b.class_id AND r.assignment_id=?) AS restricted
    FROM class_blobs b
    WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
  `).bind(assignmentId,classId,teacherId).first();
  if(!head)return null;
  let course;
  try{course=head.teacher_data?await gunzipClassJson(head.teacher_data):null;}catch{course=null;}
  const item=findAssignmentInCourse(course,assignmentId);
  if(!item)throw invalidRequest('Assignment not found in this class.','NOT_FOUND',404);
  return buildTeacherAssignmentAccommodationsResponse(db,classId,assignmentId,head,item);
}

function buildAccommodationWriteStmt(db,{classId,assignmentId,userId,validated,now}){
  if(isDefaultAccommodation(validated)){
    return db.prepare(
      'DELETE FROM class_blob_assignment_accommodations WHERE class_id=? AND assignment_id=? AND user_id=?'
    ).bind(classId,assignmentId,userId);
  }
  return db.prepare(`
      INSERT INTO class_blob_assignment_accommodations(
        class_id,assignment_id,user_id,
        max_attempts_mode,max_attempts,time_limit_mode,time_limit_seconds,continuous_recording_mode,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(class_id,assignment_id,user_id) DO UPDATE SET
        max_attempts_mode=excluded.max_attempts_mode,
        max_attempts=excluded.max_attempts,
        time_limit_mode=excluded.time_limit_mode,
        time_limit_seconds=excluded.time_limit_seconds,
        continuous_recording_mode=excluded.continuous_recording_mode,
        updated_at=excluded.updated_at
    `).bind(
    classId,assignmentId,userId,
    validated.max_attempts_mode,validated.max_attempts,
    validated.time_limit_mode,validated.time_limit_seconds,
    validated.continuous_recording_mode,now
  );
}

async function decodeEditableAccommodationItem(owned,assignmentId){
  if(Number(owned.active)!==1)throw readOnlyError('This class has ended. Student accommodations are read-only.');
  let course;
  try{course=owned.teacher_data?await gunzipClassJson(owned.teacher_data):null;}catch{course=null;}
  const item=findAssignmentInCourse(course,assignmentId);
  if(!item)throw invalidRequest('Assignment not found in this class.','NOT_FOUND',404);
  if(isCanonicalQuizAssignment(item)){
    throw invalidRequest('Recording accommodations do not apply to video quizzes.');
  }
  return item;
}

export async function saveTeacherAssignmentAccommodation(database,teacherId,/** @type {any} */ params={},now=Date.now()){
  const {classId,assignmentId,userId,body}=params||{};
  if(!validId(teacherId)||!validId(classId)||!validId(assignmentId)||!validId(userId)){
    throw new TypeError('Invalid assignment accommodation update');
  }
  const db=primary(database);
  const [ownedRes,memberRes]=await runBatch(db,[
    db.prepare(`
      SELECT b.class_id,b.active,b.teacher_data,(b.student_data IS NOT NULL) AS published,
        EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=b.class_id AND r.assignment_id=?) AS restricted
      FROM class_blobs b
      WHERE b.class_id=? AND b.teacher_id=? AND b.marked_for_deletion=0
    `).bind(assignmentId,classId,teacherId),
    db.prepare(
      'SELECT user_id FROM class_blob_memberships WHERE class_id=? AND user_id=?'
    ).bind(classId,userId)
  ]);
  const owned=ownedRes?.results?.[0];
  if(!owned)return null;
  const item=await decodeEditableAccommodationItem(owned,assignmentId);
  if(!memberRes?.results?.[0])throw invalidRequest('Student is not enrolled in this class.','NOT_FOUND',404);

  let validated;
  try{validated=validateAccommodation(body);}
  catch(error){throw invalidRequest(error.message||'Invalid accommodation settings.');}

  const writeStmt=buildAccommodationWriteStmt(db,{classId,assignmentId,userId,validated,now});
  await db.batch([
    writeStmt,
    db.prepare(
      'UPDATE class_blob_memberships SET assignment_access_revision=assignment_access_revision+1 WHERE class_id=? AND user_id=?'
    ).bind(classId,userId)
  ]);

  return buildTeacherAssignmentAccommodationsResponse(db,classId,assignmentId,owned,item);
}
