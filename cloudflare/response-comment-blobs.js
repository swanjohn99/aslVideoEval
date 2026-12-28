import {mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {validateVideoFeedback,publicVideoFeedback} from '../shared/classes-data/video-feedback.js';
import {normalizeCommentRichText,commentPlainText,commentAttachments,publishedCommentAttachmentIds} from '../shared/classes-data/comment-rich-text.js';
// Strictly single-writer per-participant compressed blob persistence in D1:
// - assignment_response_blobs (submitted_data | teacher_feedback_data | published_feedback_data)
// - lesson_teacher_comment_blobs (teacher_comments_data + comments_private)
// - lesson_student_comment_blobs (student_comments_data | teacher_replies_data)
// See docs/student-response-and-lesson-comment-blobs.md.
import {readBounded} from '../shared/classes-data/workspace-binary-limits.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {isPublished} from '../shared/classes-data/model.js';
import {participationWindow,scheduleStatus} from '../shared/classes-data/scheduling.js';
import {hasStudentAssignmentAccess} from './class-blobs.js';
import {RAW_DB} from './d1-metrics.js';
import {defaultAccommodation,resolveEffectiveAssessment} from '../shared/classes-data/accommodations.js';

const TIME_LIMIT_TOLERANCE_SECONDS=2;
const isMissingLimitTable=e=>/no such table:\s*class_blob_assignment_(accommodations|attempts)/i.test(String(e?.message||''));

const MAX_COMPRESSED_BLOB_BYTES=512*1024;
const MAX_JSON_BLOB_BYTES=2*1024*1024;
const MAX_CLASS_JSON_BYTES=10*1024*1024;
const MAX_WRITTEN_CHARS=20_000;
const MAX_COMMENT_CHARS=5_000;
const MAX_COMMENTS_PER_BLOB=500;
const MAX_QUIZ_ANSWERS=200;

const primary=db=>db.withSession?.('first-primary')??db;
const validId=v=>typeof v==='string'&&v.length>0&&v.length<=128;
const validRev=v=>Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
const err=(code,message,status=400,extra={})=>Object.assign(new Error(message),{code,status,...extra});

async function gzipJson(value){
  const raw=new TextEncoder().encode(JSON.stringify(value));
  if(raw.byteLength>MAX_JSON_BLOB_BYTES)throw err('PAYLOAD_TOO_LARGE','Payload exceeds size limit.',413);
  return readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_COMPRESSED_BLOB_BYTES);
}

async function gunzipJson(blob,fallback=null,maxBytes=MAX_JSON_BLOB_BYTES){
  if(blob===null||blob===undefined)return fallback;
  const bytes=blob instanceof Uint8Array?blob:new Uint8Array(blob);
  if(!bytes.byteLength)return fallback;
  const raw=await readBounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),maxBytes);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
}

async function isClassTeacher(db,userId,classId){
  const row=await db.prepare(
    'SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0'
  ).bind(classId,userId).first();
  return Boolean(row);
}

// Recheck authorization in the same SQL statement as the write: the class
// revision pins the document validated by the Worker, and membership or
// assignment access can change independently of the document.
const studentWriteGuard=`EXISTS (
  SELECT 1 FROM class_blob_memberships m
  JOIN class_blobs b ON b.class_id=m.class_id
  WHERE m.class_id=? AND m.user_id=? AND b.teacher_revision=?
    AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    AND NOT EXISTS (
      SELECT 1 FROM class_blob_assignment_restrictions r
      WHERE r.class_id=m.class_id AND r.assignment_id=?
        AND NOT EXISTS (
          SELECT 1 FROM class_blob_assignment_grants g
          WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=m.user_id
        )
    )
)`;
const participationConflict=()=>err('REVISION_CONFLICT','Class participation or submission changed concurrently. Your local draft is preserved.',409);

async function loadStudentAssignmentContext(db,studentId,classId,assignmentId=null,requestId=null,assignmentVersion=null,expectedRevision=null){
  // Keep the standalone start path small; save loads response and enrollment
  // together. Skip the teacher BLOB for replay/conflict paths.
  const accessSql=assignmentId===null
    ?'1 AS assignment_accessible'
    :`(
      NOT EXISTS(SELECT 1 FROM class_blob_assignment_restrictions ar WHERE ar.class_id=m.class_id AND ar.assignment_id=?)
      OR EXISTS(SELECT 1 FROM class_blob_assignment_grants ag WHERE ag.class_id=m.class_id AND ag.assignment_id=? AND ag.user_id=m.user_id)
    ) AS assignment_accessible`;
  const accessParams=assignmentId===null?[]:[assignmentId,assignmentId];
  const row=requestId===null
    ?await db.prepare(`
      SELECT b.teacher_data,b.teacher_revision AS class_revision,
        ${accessSql}
      FROM class_blob_memberships m
      JOIN class_blobs b ON b.class_id=m.class_id
      WHERE m.class_id=? AND m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    `).bind(...accessParams,classId,studentId).first()
    :await db.prepare(`
      SELECT b.teacher_revision AS class_revision,
        ${accessSql},
        CASE WHEN r.assignment_id IS NULL OR (
          r.class_id=b.class_id AND r.locked=0
          AND r.last_student_request_id IS NOT ?
          AND r.assignment_version=? AND r.student_revision=?
        ) THEN b.teacher_data ELSE NULL END AS teacher_data,
        r.assignment_id,r.student_id,r.class_id,r.assignment_version,r.started_at,
        r.submitted_at,r.student_revision,r.last_student_request_id,r.locked,r.submitted_data
      FROM class_blob_memberships m
      JOIN class_blobs b ON b.class_id=m.class_id
      LEFT JOIN assignment_response_blobs r ON r.assignment_id=? AND r.student_id=m.user_id
      WHERE m.class_id=? AND m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
    `).bind(...accessParams,requestId,assignmentVersion,expectedRevision,assignmentId,classId,studentId).first();
  if(!row)throw err('FORBIDDEN','You are not enrolled in this published class.',403);
  return row;
}

function validateAssignmentParticipation(course,assignmentId,assignmentVersion,now,assignmentAccessible=true){
  let matchedUnit=null;
  let matchedItem=null;
  for(const unit of Array.isArray(course?.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='assignment'&&item.id===assignmentId){
        matchedUnit=unit;
        matchedItem=item;
        break;
      }
    }
    if(matchedItem)break;
  }
  if(!matchedUnit||!matchedItem||!isPublished(course,matchedUnit,matchedItem)){
    throw err('ASSIGNMENT_NOT_FOUND','This published assignment is unavailable.',404);
  }
  if(!assignmentAccessible){
    throw err('NOT_ELIGIBLE','You are not eligible to submit this assignment.',403);
  }
  const status=scheduleStatus(participationWindow(course,matchedUnit,matchedItem),now);
  if(status==='upcoming'){
    throw err('PARTICIPATION_NOT_OPEN','This assignment is not open for participation yet.',403);
  }
  if(status==='closed'){
    throw err('PARTICIPATION_CLOSED','This assignment is closed for new submissions.',403);
  }
  if(matchedItem.definition_revision&&assignmentVersion!==matchedItem.definition_revision){
    throw err('VERSION_MISMATCH','This assignment was updated. Your local draft is preserved so you can review and copy your work.',409,{
      server_assignment_version:matchedItem.definition_revision
    });
  }
  return matchedItem;
}

async function resolveUserNames(db,userIds){
  const ids=[...new Set(userIds.filter(validId))];
  const map=new Map();
  for(let i=0;i<ids.length;i+=80){
    const slice=ids.slice(i,i+80);
    const placeholders=slice.map(()=>'?').join(',');
    const {results}=await db.prepare(`SELECT id,display_name FROM users WHERE id IN (${placeholders})`).bind(...slice).all();
    for(const row of results||[])map.set(row.id,row.display_name||'Student');
  }
  return map;
}

function linkedLibrarySourceIds(matchedItem){
  const mode=matchedItem?.source?.mode||matchedItem?.reuse_mode||null;
  const directLinked=mode==='link'||(mode!=='copy'&&Boolean(matchedItem?.library_id));
  const ids=new Set();
  if(directLinked&&validId(matchedItem?.library_id))ids.add(matchedItem.library_id);
  if(Array.isArray(matchedItem?.source_chain)){
    for(const sourceId of matchedItem.source_chain){
      if(validId(sourceId))ids.add(sourceId);
    }
  }
  return [...ids];
}

async function assertLinkedSourcesLive(db,matchedItem){
  if(matchedItem?.source_deleted===true){
    throw err('ASSIGNMENT_SOURCE_DELETED','This assignment is no longer available to start.',409);
  }
  const ids=linkedLibrarySourceIds(matchedItem);
  if(!ids.length)return ids;
  const placeholders=ids.map(()=>'?').join(',');
  const row=await db.prepare(
    `SELECT COUNT(*) AS n FROM library_blobs WHERE entry_id IN (${placeholders})`
  ).bind(...ids).first();
  if(Number(row?.n||0)<ids.length){
    throw err('ASSIGNMENT_SOURCE_DELETED','This assignment is no longer available to start.',409);
  }
  return ids;
}

async function loadStudentAccommodation(db,classId,assignmentId,studentId){
  try{
    const row=await db.prepare(`
      SELECT max_attempts_mode,max_attempts,time_limit_mode,time_limit_seconds,continuous_recording_mode
      FROM class_blob_assignment_accommodations
      WHERE class_id=? AND assignment_id=? AND user_id=?
    `).bind(classId,assignmentId,studentId).first();
    if(!row)return defaultAccommodation();
    return {
      max_attempts_mode:row.max_attempts_mode,
      max_attempts:row.max_attempts??null,
      time_limit_mode:row.time_limit_mode,
      time_limit_seconds:row.time_limit_seconds??null,
      continuous_recording_mode:row.continuous_recording_mode
    };
  }catch(e){
    if(isMissingLimitTable(e))return defaultAccommodation();
    throw e;
  }
}

async function loadEffectiveAssessmentForStudent(db,classId,assignmentId,studentId,matchedItem){
  const acc=await loadStudentAccommodation(db,classId,assignmentId,studentId);
  return resolveEffectiveAssessment(matchedItem?.assessment,acc);
}

async function loadAssetDurationSeconds(db,assetId){
  if(!validId(assetId))return null;
  try{
    const row=await db.prepare('SELECT metadata_json FROM assets WHERE id=?').bind(assetId).first();
    if(!row?.metadata_json)return null;
    const meta=JSON.parse(row.metadata_json);
    const dur=Number(meta?.duration);
    return Number.isFinite(dur)&&dur>0?dur:null;
  }catch{return null;}
}

async function loadAttemptRows(db,classId,assignmentId,studentId){
  try{
    const {results}=await db.prepare(`
      SELECT id,attempt_number,status,asset_id,effective_time_limit_seconds,
             effective_continuous_recording,effective_max_attempts,started_at,submitted_at
      FROM class_blob_assignment_attempts
      WHERE class_id=? AND assignment_id=? AND student_id=?
      ORDER BY attempt_number ASC
    `).bind(classId,assignmentId,studentId).all();
    return {available:true,rows:results||[]};
  }catch(e){
    if(isMissingLimitTable(e))return {available:false,rows:[]};
    throw e;
  }
}

function buildSourceGuard(liveSourceIds){
  if(!liveSourceIds.length)return {sql:'',args:[]};
  return {
    sql:` AND (SELECT COUNT(*) FROM library_blobs WHERE entry_id IN (${liveSourceIds.map(()=>'?').join(',')}))=?`,
    args:[...liveSourceIds,liveSourceIds.length]
  };
}

async function assertVideoLimitCompliance(db,effective,assetId,recordingSource){
  if(effective.continuous_recording&&recordingSource==='uploaded'){
    throw err('CONTINUOUS_RECORDING_REQUIRED','This assignment requires continuous camera recording. Video uploads are not allowed.',400);
  }
  if(effective.timed_recording&&effective.time_limit_seconds!==null){
    const duration=await loadAssetDurationSeconds(db,assetId);
    if(duration!==null&&duration>effective.time_limit_seconds+TIME_LIMIT_TOLERANCE_SECONDS){
      throw err('TIME_LIMIT_EXCEEDED',`This recording exceeds your ${effective.time_limit_seconds}-second time limit.`,400);
    }
  }
}

function assertAttemptsRemaining(effective,attemptsUsed){
  if(effective.max_attempts!==null&&attemptsUsed>=effective.max_attempts){
    throw err(
      'ATTEMPT_LIMIT_REACHED',
      `You have used all ${effective.max_attempts} allowed recording attempt${effective.max_attempts===1?'':'s'} for this assignment.`,
      409
    );
  }
}

function findExplicitAttempt(rows,attemptId,assetId){
  const target=rows.find(r=>r.id===attemptId);
  if(!target){
    throw err('ATTEMPT_NOT_FOUND','The recording attempt could not be found.',404);
  }
  if(target.status==='submitted'&&target.asset_id&&target.asset_id!==assetId){
    throw err('ATTEMPT_ALREADY_USED','This recording attempt has already been submitted.',409);
  }
  return target;
}

function completeAttemptStatement(db,{classId,assignmentId,studentId,attemptId,assetId,now}){
  return db.prepare(`
    UPDATE class_blob_assignment_attempts
    SET status='submitted',asset_id=?,submitted_at=?
    WHERE id=? AND class_id=? AND assignment_id=? AND student_id=?
  `).bind(assetId,now,attemptId,classId,assignmentId,studentId);
}

function insertSubmittedAttemptStatement(db,{classId,assignmentId,studentId,attemptNumber,assetId,effective,now}){
  const newAttemptId=crypto.randomUUID();
  return db.prepare(`
    INSERT INTO class_blob_assignment_attempts(
      id,class_id,assignment_id,student_id,attempt_number,status,asset_id,
      effective_time_limit_seconds,effective_continuous_recording,effective_max_attempts,started_at,submitted_at
    ) VALUES(?,?,?,?,?,'submitted',?,?,?,?,?,?)
  `).bind(
    newAttemptId,classId,assignmentId,studentId,attemptNumber,assetId,
    effective.timed_recording?effective.time_limit_seconds:null,
    effective.continuous_recording?1:0,
    effective.max_attempts,
    now,now
  );
}

async function enforceAndRecordVideoLimits(db,{classId,assignmentId,studentId,matchedItem,assetId,recordingSource,attemptId=null,now}){
  const effective=await loadEffectiveAssessmentForStudent(db,classId,assignmentId,studentId,matchedItem);
  if(effective.type!=='submission')return {effective,attemptStmt:null};

  await assertVideoLimitCompliance(db,effective,assetId,recordingSource);

  const {available,rows}=await loadAttemptRows(db,classId,assignmentId,studentId);
  if(!available)return {effective,attemptStmt:null};

  if(validId(attemptId)){
    findExplicitAttempt(rows,attemptId,assetId);
    return {
      effective,
      attemptStmt:completeAttemptStatement(db,{classId,assignmentId,studentId,attemptId,assetId,now})
    };
  }

  // If the student already claimed an open attempt, complete the latest open one.
  const openAttempt=[...rows].reverse().find(r=>r.status==='started');
  if(openAttempt){
    return {
      effective,
      attemptStmt:completeAttemptStatement(db,{classId,assignmentId,studentId,attemptId:openAttempt.id,assetId,now})
    };
  }

  const attemptsUsed=rows.length;
  assertAttemptsRemaining(effective,attemptsUsed);

  // Record attempt history when a limit is configured or a camera/video submission is accepted.
  return {
    effective,
    attemptStmt:insertSubmittedAttemptStatement(db,{
      classId,assignmentId,studentId,attemptNumber:attemptsUsed+1,assetId,effective,now
    })
  };
}

export async function loadStudentAssignmentAttempts(database,studentId,assignmentId,classId){
  if(!validId(studentId)||!validId(assignmentId)||!validId(classId)){
    throw err('INVALID_REQUEST','Invalid student attempt query.',400);
  }
  const db=primary(database);
  const context=await loadStudentAssignmentContext(db,studentId,classId,assignmentId,null);
  if(!context.assignment_accessible){
    throw err('NOT_ELIGIBLE','You are not eligible to access this assignment.',403);
  }
  const course=await gunzipJson(context.teacher_data,null,MAX_CLASS_JSON_BYTES);
  let matchedItem=null;
  for(const unit of Array.isArray(course?.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='assignment'&&item.id===assignmentId){matchedItem=item;break;}
    }
    if(matchedItem)break;
  }
  if(!matchedItem)throw err('ASSIGNMENT_NOT_FOUND','Assignment not found.',404);
  const [effective,{rows}]=await Promise.all([
    loadEffectiveAssessmentForStudent(db,classId,assignmentId,studentId,matchedItem),
    loadAttemptRows(db,classId,assignmentId,studentId)
  ]);
  return {
    class_id:classId,
    assignment_id:assignmentId,
    attempts_used:rows.length,
    attempts:rows.map(r=>({
      id:r.id,
      attempt_number:r.attempt_number,
      status:r.status,
      asset_id:r.asset_id??null,
      started_at:r.started_at,
      submitted_at:r.submitted_at??null
    })),
    effective_assessment:effective
  };
}

async function verifyAttemptStartEligibility(db,{studentId,assignmentId,assignmentVersion,matchedItem}){
  if(matchedItem.assessment?.type==='quiz'){
    throw err('INVALID_REQUEST','Recording attempts do not apply to video quizzes.',400);
  }
  const priorResp=await db.prepare(
    'SELECT locked,assignment_version FROM assignment_response_blobs WHERE assignment_id=? AND student_id=?'
  ).bind(assignmentId,studentId).first();
  if(priorResp?.locked){
    throw err('SUBMISSION_LOCKED','Your teacher has started evaluating or locked this assignment.',409);
  }
  if(priorResp&&priorResp.assignment_version!==assignmentVersion){
    throw err('VERSION_MISMATCH','This assignment was updated. Refresh before starting a new attempt.',409,{
      server_assignment_version:priorResp.assignment_version
    });
  }
  return priorResp?[]:assertLinkedSourcesLive(db,matchedItem);
}

async function insertStartedAttemptBatch(db,context,{classId,assignmentId,studentId,assignmentVersion,attemptId,attemptNumber,effective,liveSourceIds,now}){
  const {sql:sourceGuardSql,args:sourceGuardArgs}=buildSourceGuard(liveSourceIds);
  const [insertAttempt]=await db.batch([
    db.prepare(`
      INSERT INTO class_blob_assignment_attempts(
        id,class_id,assignment_id,student_id,attempt_number,status,asset_id,
        effective_time_limit_seconds,effective_continuous_recording,effective_max_attempts,started_at,submitted_at
      ) SELECT ?,?,?,?,?, 'started', NULL, ?, ?, ?, ?, NULL
      WHERE ${studentWriteGuard}${sourceGuardSql}
    `).bind(
      attemptId,classId,assignmentId,studentId,attemptNumber,
      effective.timed_recording?effective.time_limit_seconds:null,
      effective.continuous_recording?1:0,
      effective.max_attempts,
      now,
      classId,studentId,context.class_revision,assignmentId,...sourceGuardArgs
    ),
    db.prepare(`
      INSERT OR IGNORE INTO assignment_response_blobs(
        assignment_id,student_id,class_id,assignment_version,
        started_at,submitted_at,student_revision,teacher_revision,
        published_at,locked,submitted_data,teacher_feedback_data,published_feedback_data,updated_at
      ) SELECT ?,?,?,?,?,NULL,0,0,NULL,0,NULL,NULL,NULL,?
      WHERE ${studentWriteGuard}${sourceGuardSql}
    `).bind(
      assignmentId,studentId,classId,assignmentVersion,now,now,
      classId,studentId,context.class_revision,assignmentId,...sourceGuardArgs
    )
  ]);
  return Boolean(insertAttempt?.meta?.changes);
}

export async function startStudentAssignmentAttempt(database,studentId,assignmentId,{class_id,assignment_version},now=Date.now()){
  if(!validId(studentId)||!validId(assignmentId)||!validId(class_id)||!validId(assignment_version)){
    throw err('INVALID_REQUEST','Invalid attempt start parameters.',400);
  }
  const db=primary(database);
  const context=await loadStudentAssignmentContext(db,studentId,class_id,assignmentId,null);
  const matchedItem=validateAssignmentParticipation(
    await gunzipJson(context.teacher_data,null,MAX_CLASS_JSON_BYTES),
    assignmentId,assignment_version,now,Boolean(context.assignment_accessible)
  );
  const liveSourceIds=await verifyAttemptStartEligibility(db,{
    studentId,assignmentId,assignmentVersion:assignment_version,matchedItem
  });

  const effective=await loadEffectiveAssessmentForStudent(db,class_id,assignmentId,studentId,matchedItem);
  const {rows}=await loadAttemptRows(db,class_id,assignmentId,studentId);
  const attemptsUsed=rows.length;
  assertAttemptsRemaining(effective,attemptsUsed);

  const attemptId=crypto.randomUUID();
  const nextNumber=attemptsUsed+1;
  const inserted=await insertStartedAttemptBatch(db,context,{
    classId:class_id,
    assignmentId,
    studentId,
    assignmentVersion:assignment_version,
    attemptId,
    attemptNumber:nextNumber,
    effective,
    liveSourceIds,
    now
  });

  if(!inserted){
    if(liveSourceIds.length)await assertLinkedSourcesLive(db,matchedItem);
    throw participationConflict();
  }

  return {
    attempt:{
      id:attemptId,
      attempt_number:nextNumber,
      status:'started',
      asset_id:null,
      started_at:now,
      submitted_at:null
    },
    attempts_used:nextNumber,
    effective_assessment:effective
  };
}

// ============================================================================
// 1. Assignment Response & Teacher Feedback Blobs (assignment_response_blobs)
// ============================================================================

export async function markAssignmentStarted(database,studentId,{assignment_id,class_id,assignment_version},now=Date.now()){
  if(!validId(studentId)||!validId(assignment_id)||!validId(class_id)||!validId(assignment_version)){
    throw err('INVALID_REQUEST','Invalid assignment start parameters.',400);
  }
  const db=primary(database);
  const context=await loadStudentAssignmentContext(db,studentId,class_id,assignment_id,null);
  const matchedItem=validateAssignmentParticipation(
    await gunzipJson(context.teacher_data,null,MAX_CLASS_JSON_BYTES),
    assignment_id,assignment_version,now,Boolean(context.assignment_accessible)
  );
  let liveSourceIds=[];
  const candidateIds=linkedLibrarySourceIds(matchedItem);
  if(matchedItem.source_deleted===true||candidateIds.length>0){
    const prior=await db.prepare(
      'SELECT 1 FROM assignment_response_blobs WHERE assignment_id=? AND student_id=?'
    ).bind(assignment_id,studentId).first();
    if(!prior){
      liveSourceIds=await assertLinkedSourcesLive(db,matchedItem);
    }
  }
  const sourceGuardSql=liveSourceIds.length
    ?` AND (SELECT COUNT(*) FROM library_blobs WHERE entry_id IN (${liveSourceIds.map(()=>'?').join(',')}))=?`
    :'';
  const sourceGuardArgs=liveSourceIds.length?[...liveSourceIds,liveSourceIds.length]:[];
  await db.prepare(`
    INSERT OR IGNORE INTO assignment_response_blobs(
      assignment_id,student_id,class_id,assignment_version,
      started_at,submitted_at,student_revision,teacher_revision,
      published_at,locked,submitted_data,teacher_feedback_data,published_feedback_data,updated_at
    ) SELECT ?,?,?,?,?,NULL,0,0,NULL,0,NULL,NULL,NULL,?
    WHERE ${studentWriteGuard}${sourceGuardSql}
  `).bind(assignment_id,studentId,class_id,assignment_version,now,now,class_id,studentId,context.class_revision,assignment_id,...sourceGuardArgs).run();

  const row=await db.prepare(`
    SELECT assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,
           student_revision,published_feedback_revision AS teacher_revision,published_feedback_revision,published_at,locked,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=? AND class_id=? AND ${studentWriteGuard}
  `).bind(assignment_id,studentId,class_id,class_id,studentId,context.class_revision,assignment_id).first();
  if(!row){
    if(liveSourceIds.length||matchedItem.source_deleted===true){
      await assertLinkedSourcesLive(db,matchedItem);
    }
    throw participationConflict();
  }
  if(row.assignment_version!==assignment_version){
    throw err('VERSION_MISMATCH','This assignment was updated. Your local draft is preserved.',409,{
      server_assignment_version:row.assignment_version
    });
  }
  return row;
}

export async function loadStudentResponseSyncRevision(database,studentId){
  if(!validId(studentId))throw err('INVALID_REQUEST','Invalid student ID.',400);
  const row=await primary(database).prepare(
    'SELECT revision FROM student_response_sync_revisions WHERE student_id=?'
  ).bind(studentId).first();
  return Number(row?.revision||0);
}

export async function loadStudentResponseRevisions(database,studentId,{class_id=null}={}){
  if(!validId(studentId))throw err('INVALID_REQUEST','Invalid student ID.',400);
  if(class_id!==null&&!validId(class_id))throw err('INVALID_REQUEST','Invalid class ID.',400);
  const db=primary(database);
  // Zero BLOB reads. Students retain access to their own response metadata even if unenrolled.
  const sql=class_id
    ?`SELECT assignment_id,class_id,assignment_version,started_at,submitted_at,
             student_revision,published_feedback_revision AS teacher_revision,published_feedback_revision,published_at,locked,updated_at
      FROM assignment_response_blobs WHERE student_id=? AND class_id=? ORDER BY assignment_id`
    :`SELECT assignment_id,class_id,assignment_version,started_at,submitted_at,
             student_revision,published_feedback_revision AS teacher_revision,published_feedback_revision,published_at,locked,updated_at
      FROM assignment_response_blobs WHERE student_id=? ORDER BY assignment_id`;
  const {results}=await (class_id?db.prepare(sql).bind(studentId,class_id):db.prepare(sql).bind(studentId)).all();
  return (results||[]).map(row=>({
    assignment_id:row.assignment_id,
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at??null,
    student_revision:row.student_revision,
    teacher_revision:row.teacher_revision, // Legacy student clients compare this field.
    published_feedback_revision:row.published_feedback_revision,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    updated_at:row.updated_at
  }));
}

export async function loadStudentResponse(database,studentId,assignmentId){
  if(!validId(studentId)||!validId(assignmentId))throw err('INVALID_REQUEST','Invalid student or assignment ID.',400);
  const db=primary(database);
  // Never select teacher_feedback_data for student reads.
  // Retained even after class removal per business-rules.md.
  const row=await db.prepare(`
    SELECT assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,
           student_revision,published_feedback_revision AS teacher_revision,published_feedback_revision,published_at,locked,
           submitted_data,published_feedback_data,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!row)return null;
  const [submitted_data,published_feedback_data]=await Promise.all([
    gunzipJson(row.submitted_data,null),
    gunzipJson(row.published_feedback_data,null)
  ]);
  return {
    assignment_id:row.assignment_id,
    student_id:row.student_id,
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at??null,
    student_revision:row.student_revision,
    teacher_revision:row.teacher_revision, // Legacy student clients compare this field.
    published_feedback_revision:row.published_feedback_revision,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    submitted_data,
    published_feedback_data,
    updated_at:row.updated_at
  };
}

function findQuizQuestionInfo(matchedItem,questionId){
  if(!matchedItem||!questionId)return null;
  for(const c of Array.isArray(matchedItem.comments)?matchedItem.comments:[]){
    if(c?.id===questionId&&(c.comment_kind==='question'||c.question)){
      const prompt=String(c.question?.prompt||c.body||'').trim();
      const choices=Array.isArray(c.question?.choices)?c.question.choices:null;
      return {prompt,choices};
    }
  }
  for(const q of Array.isArray(matchedItem.assessment?.questions)?matchedItem.assessment.questions:[]){
    if(q?.id===questionId){
      const prompt=String(q.question||q.prompt||'').trim();
      const choices=Array.isArray(q.choices)?q.choices:null;
      return {prompt,choices};
    }
  }
  for(const q of Array.isArray(matchedItem.assignment?.questions)?matchedItem.assignment.questions:[]){
    if(q?.id===questionId){
      const prompt=String(q.prompt||'').trim();
      const choices=Array.isArray(q.options)?q.options:null;
      return {prompt,choices};
    }
  }
  return null;
}

function applyStudentPatch(current,patch,now,matchedItem=null){
  const next=current&&typeof current==='object'?structuredClone(current):{};
  if(!patch||typeof patch!=='object'||Array.isArray(patch)){
    throw err('INVALID_REQUEST','Submission payload is required.',400);
  }
  let applied=false;

  if(patch.written!==undefined){
    if(!patch.written||typeof patch.written.text!=='string'||!patch.written.text.trim()||patch.written.text.length>MAX_WRITTEN_CHARS){
      throw err('INVALID_REQUEST',`Written response must be between 1 and ${MAX_WRITTEN_CHARS} characters.`,400);
    }
    next.written={
      text:patch.written.text,
      submitted_at:now
    };
    applied=true;
  }

  if(patch.video!==undefined){
    if(!patch.video||!validId(patch.video.asset_id)){
      throw err('INVALID_REQUEST','Video submission requires a valid asset_id.',400);
    }
    const source=patch.video.recording_source==='camera'||patch.video.recording_source==='recorded'
      ?'camera'
      :'uploaded';
    next.video={
      asset_id:patch.video.asset_id,
      submitted_at:now,
      recording_source:source
    };
    applied=true;
  }

  if(patch.quiz!==undefined){
    if(!patch.quiz||typeof patch.quiz!=='object'){
      throw err('INVALID_REQUEST','Invalid quiz checkpoint payload.',400);
    }
    const existingAnswers=Array.isArray(next.quiz?.answers)?[...next.quiz.answers]:[];
    const incoming=Array.isArray(patch.quiz.answers)
      ?patch.quiz.answers
      :(patch.quiz.question_id?[{question_id:patch.quiz.question_id,answer:patch.quiz.answer}]:[]);
    if(!incoming.length){
      throw err('INVALID_REQUEST','At least one quiz checkpoint answer is required.',400);
    }
    const byId=new Map(existingAnswers.map(a=>[a.question_id,a]));
    for(const item of incoming){
      if(!validId(item?.question_id)||typeof item?.answer!=='string'||!item.answer.trim()||item.answer.length>3000){
        throw err('INVALID_REQUEST','Invalid quiz checkpoint answer.',400);
      }
      const prior=byId.get(item.question_id);
      if(prior){
        // Checkpoint answers lock once submitted; re-sending an identical answer
        // during offline batch sync is a no-op, while changing a locked answer is rejected.
        if(prior.answer!==item.answer.trim()){
          throw err('CHECKPOINT_LOCKED','This quiz checkpoint has already been submitted and locked.',409);
        }
        continue;
      }
      if(existingAnswers.length>=MAX_QUIZ_ANSWERS){
        throw err('INVALID_REQUEST','Too many quiz answers.',400);
      }
      const answerText=item.answer.trim();
      const entry={
        question_id:item.question_id,
        answer:answerText,
        answered_at:Number.isSafeInteger(item.answered_at)?item.answered_at:now
      };
      const qInfo=findQuizQuestionInfo(matchedItem,item.question_id);
      if(qInfo){
        if(qInfo.prompt)entry.question_prompt=qInfo.prompt;
        if(Array.isArray(qInfo.choices)){
          const idx=/^\d+$/.test(answerText)?Number(answerText):-1;
          if(idx>=0&&idx<qInfo.choices.length)entry.selected_choice_text=String(qInfo.choices[idx]);
          else if(qInfo.choices.includes(answerText))entry.selected_choice_text=answerText;
        }
      }
      existingAnswers.push(entry);
      byId.set(entry.question_id,entry);
    }
    next.quiz={
      answers:existingAnswers,
      completed:Boolean(patch.quiz.completed||next.quiz?.completed)
    };
    applied=true;
  }

  if(!applied){
    throw err('INVALID_REQUEST','Submission must include written, video, or quiz data.',400);
  }
  return next;
}

async function prepareVideoAttemptStatement(db,{classId,assignmentId,studentId,matchedItem,patch,nextData,now}){
  if(patch.video===undefined)return null;
  const enforced=await enforceAndRecordVideoLimits(db,{
    classId,
    assignmentId,
    studentId,
    matchedItem,
    assetId:nextData.video.asset_id,
    recordingSource:nextData.video.recording_source,
    attemptId:patch.video.attempt_id??null,
    now
  });
  return enforced.attemptStmt;
}

async function runAttemptStatement(stmt){
  if(stmt)await stmt.run();
}

export async function saveStudentResponse(
  database,
  studentId,
  assignmentId,
  {class_id,assignment_version,expected_student_revision,client_request_id,patch},
  now=Date.now()
){
  if(!validId(studentId)||!validId(assignmentId)||!validId(class_id)||!validId(assignment_version)||
     !validRev(expected_student_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid student submission request.',400);
  }
  const db=primary(database);
  const context=await loadStudentAssignmentContext(db,studentId,class_id,assignmentId,
    client_request_id,assignment_version,expected_student_revision);
  const existing=context.assignment_id===null?null:context;
  if(existing&&existing.class_id!==class_id){
    throw err('FORBIDDEN','This response does not belong to this class.',403);
  }

  // Idempotent retry of the exact latest accepted student request.
  if(existing&&existing.last_student_request_id===client_request_id){
    return {
      assignment_id:existing.assignment_id,
      student_id:existing.student_id,
      class_id:existing.class_id,
      assignment_version:existing.assignment_version,
      started_at:existing.started_at,
      submitted_at:existing.submitted_at,
      student_revision:existing.student_revision,
      locked:Boolean(existing.locked),
      submitted_data:await gunzipJson(existing.submitted_data,null),
      replayed:true
    };
  }

  if(existing?.locked){
    throw err('SUBMISSION_LOCKED','Your teacher has started evaluating or locked this assignment. Your local draft is preserved.',409);
  }
  if(existing&&existing.assignment_version!==assignment_version){
    throw err('VERSION_MISMATCH','This assignment was updated. Your local draft is preserved so you can review and copy your work.',409,{
      server_assignment_version:existing.assignment_version
    });
  }
  const currentRev=existing?.student_revision??0;
  if(expected_student_revision!==currentRev){
    throw err('REVISION_CONFLICT','A newer submission was saved from another device or tab. Your local draft is preserved.',409,{
      student_revision:currentRev
    });
  }

  const matchedItem=validateAssignmentParticipation(
    await gunzipJson(context.teacher_data,null,MAX_CLASS_JSON_BYTES),
    assignmentId,assignment_version,now,Boolean(context.assignment_accessible)
  );
  let liveSourceIds=[];
  if(!existing){
    liveSourceIds=await assertLinkedSourcesLive(db,matchedItem);
  }

  const currentData=existing?await gunzipJson(existing.submitted_data,null):null;
  const nextData=applyStudentPatch(currentData,patch,now,matchedItem);
  const attemptStmt=await prepareVideoAttemptStatement(db,{
    classId:class_id,assignmentId,studentId,matchedItem,patch,nextData,now
  });
  const compressed=await gzipJson(nextData);
  const refs=await mediaReferenceSet(nextData);
  const nextRevision=currentRev+1;

  if(!existing){
    const {sql:sourceGuardSql,args:sourceGuardArgs}=buildSourceGuard(liveSourceIds);
    const inserted=await db.prepare(`
      INSERT INTO assignment_response_blobs(
        assignment_id,student_id,class_id,assignment_version,
        started_at,submitted_at,student_revision,teacher_revision,
        last_student_request_id,published_at,locked,
        submitted_data,teacher_feedback_data,published_feedback_data,updated_at,asset_set_signature,asset_set_pending_ids
      ) SELECT ?,?,?,?,?,?,1,0,?,NULL,0,?,NULL,NULL,?,?,?
      WHERE ${studentWriteGuard}${sourceGuardSql}
      ON CONFLICT(assignment_id,student_id) DO NOTHING
    `).bind(assignmentId,studentId,class_id,assignment_version,now,now,client_request_id,compressed,now,refs.signature,refs.json,
      class_id,studentId,context.class_revision,assignmentId,...sourceGuardArgs).run();
    if(!inserted?.meta?.changes){
      if(liveSourceIds.length)await assertLinkedSourcesLive(db,matchedItem);
      // A simultaneous first save may have succeeded. Recheck current enrollment
      // before acknowledging it, without applying the new-save deadline checks.
      const raced=await loadStudentAssignmentContext(db,studentId,class_id,assignmentId,
        client_request_id,assignment_version,expected_student_revision);
      if(raced.assignment_id!==null&&raced.class_id!==class_id){
        throw err('FORBIDDEN','This response does not belong to this class.',403);
      }
      if(raced.assignment_id!==null&&raced.last_student_request_id===client_request_id){
        return {
          assignment_id:assignmentId,student_id:studentId,class_id,
          assignment_version:raced.assignment_version,started_at:raced.started_at,
          submitted_at:raced.submitted_at,student_revision:raced.student_revision,
          locked:Boolean(raced.locked),submitted_data:await gunzipJson(raced.submitted_data,null),replayed:true
        };
      }
      throw participationConflict();
    }
  }else{
    const result=await db.prepare(`
      UPDATE assignment_response_blobs
      SET submitted_data=?,submitted_at=?,student_revision=?,last_student_request_id=?,updated_at=?,
          asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE assignment_id=? AND student_id=? AND class_id=? AND assignment_version=?
        AND student_revision=? AND locked=0 AND ${studentWriteGuard}
    `).bind(compressed,now,nextRevision,client_request_id,now,...referenceUpdateParams(refs),assignmentId,studentId,class_id,assignment_version,currentRev,
      class_id,studentId,context.class_revision,assignmentId).run();
    if(!result?.meta?.changes){
      throw participationConflict();
    }
  }
  await runAttemptStatement(attemptStmt);

  return {
    assignment_id:assignmentId,
    student_id:studentId,
    class_id,
    assignment_version,
    started_at:existing?.started_at??now,
    submitted_at:now,
    student_revision:nextRevision,
    locked:false,
    submitted_data:nextData,
    replayed:false
  };
}

export async function loadTeacherAssignmentResponses(database,teacherId,assignmentId,classId){
  if(!validId(teacherId)||!validId(assignmentId)||!validId(classId)){
    throw err('INVALID_REQUEST','Invalid teacher assignment query.',400);
  }
  const db=primary(database);
  if(!await isClassTeacher(db,teacherId,classId)){
    throw err('FORBIDDEN','Only the class teacher can view student responses.',403);
  }
  // Zero BLOB reads for inbox/review list.
  const {results}=await db.prepare(`
    SELECT assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,
           student_revision,teacher_revision,published_at,locked,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND class_id=?
    ORDER BY COALESCE(submitted_at,started_at) DESC, student_id ASC
  `).bind(assignmentId,classId).all();
  const names=await resolveUserNames(db,(results||[]).map(r=>r.student_id));
  return (results||[]).map(row=>({
    assignment_id:row.assignment_id,
    student_id:row.student_id,
    student_name:names.get(row.student_id)||'Student',
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at??null,
    student_revision:row.student_revision,
    teacher_revision:row.teacher_revision,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    updated_at:row.updated_at
  }));
}

export async function loadTeacherStudentResponse(database,teacherId,assignmentId,studentId){
  if(!validId(teacherId)||!validId(assignmentId)||!validId(studentId)){
    throw err('INVALID_REQUEST','Invalid teacher student response query.',400);
  }
  const db=primary(database);
  const row=await db.prepare(`
    SELECT assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,
           student_revision,teacher_revision,published_at,locked,
           submitted_data,teacher_feedback_data,published_feedback_data,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!row)return null;
  if(!await isClassTeacher(db,teacherId,row.class_id)){
    throw err('FORBIDDEN','Only the class teacher can view this response.',403);
  }
  const [submitted_data,teacher_feedback_data,published_feedback_data]=await Promise.all([
    gunzipJson(row.submitted_data,null),
    gunzipJson(row.teacher_feedback_data,null),
    gunzipJson(row.published_feedback_data,null)
  ]);
  return {
    assignment_id:row.assignment_id,
    student_id:row.student_id,
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at??null,
    student_revision:row.student_revision,
    teacher_revision:row.teacher_revision,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    submitted_data,
    teacher_feedback_data,
    published_feedback_data,
    updated_at:row.updated_at
  };
}

export async function saveTeacherFeedback(
  database,
  teacherId,
  assignmentId,
  studentId,
  {expected_teacher_revision,client_request_id,teacher_feedback=null,published_feedback=null,publish=false,lock=true},
  now=Date.now()
){
  if(!validId(teacherId)||!validId(assignmentId)||!validId(studentId)||
     !validRev(expected_teacher_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid teacher feedback request.',400);
  }
  const db=primary(database);
  const existing=await db.prepare(`
    SELECT assignment_id,student_id,class_id,teacher_revision,last_teacher_request_id,
           published_at,locked,teacher_feedback_data,published_feedback_data
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!existing)throw err('NOT_FOUND','Student response not found.',404);
  if(!await isClassTeacher(db,teacherId,existing.class_id)){
    throw err('FORBIDDEN','Only the class teacher can evaluate this response.',403);
  }
  if(existing.last_teacher_request_id===client_request_id){
    return {
      assignment_id:existing.assignment_id,
      student_id:existing.student_id,
      teacher_revision:existing.teacher_revision,
      published_at:existing.published_at??null,
      locked:Boolean(existing.locked),
      replayed:true
    };
  }
  if(expected_teacher_revision!==existing.teacher_revision){
    throw err('REVISION_CONFLICT','Feedback was updated in another tab or device.',409,{
      teacher_revision:existing.teacher_revision
    });
  }
  const nextRevision=existing.teacher_revision+1;
  const nextTeacherBlob=teacher_feedback!==null?await gzipJson(teacher_feedback):existing.teacher_feedback_data;
  const nextPublishedBlob=publish
    ?await gzipJson(published_feedback!==null?published_feedback:teacher_feedback)
    :existing.published_feedback_data;
  const nextPublishedAt=publish?(existing.published_at??now):existing.published_at;
  const nextLocked=lock||publish||teacher_feedback!==null?1:existing.locked;

  // Draft writes do not touch the published snapshot at all. On publication,
  // use the teacher's next monotonic version as a student-visible token only
  // when the published bytes change (safe for clients from before the rollout).
  const publishedSet=publish?`published_feedback_data=?,published_at=?,
        published_feedback_revision=CASE WHEN published_feedback_data IS NOT ?
          THEN MAX(published_feedback_revision+1,teacher_revision+1)
          ELSE published_feedback_revision END,`:'';
  const publishedParams=publish?[nextPublishedBlob,nextPublishedAt,nextPublishedBlob]:[];
  const teacherRefs=teacher_feedback!==null?await mediaReferenceSet(teacher_feedback):null;
  const publishedRefs=publish?await mediaReferenceSet(published_feedback!==null?published_feedback:teacher_feedback):null;
  const refSet=(teacherRefs?'teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END,':'')+
    (publishedRefs?'published_asset_set_signature=?,published_asset_set_pending_ids=CASE WHEN published_asset_set_signature IS NOT ? THEN ? ELSE NULL END,':'');
  const refParams=[...(teacherRefs?referenceUpdateParams(teacherRefs):[]),...(publishedRefs?referenceUpdateParams(publishedRefs):[])];
  const result=await db.prepare(`
    UPDATE assignment_response_blobs
    SET teacher_feedback_data=?,${publishedSet}${refSet}
        locked=?,teacher_revision=?,last_teacher_request_id=?,updated_at=?
    WHERE assignment_id=? AND student_id=? AND teacher_revision=?
  `).bind(
    nextTeacherBlob,...publishedParams,...refParams,
    nextLocked,nextRevision,client_request_id,now,
    assignmentId,studentId,existing.teacher_revision
  ).run();
  if(!result?.meta?.changes){
    throw err('REVISION_CONFLICT','Feedback changed concurrently.',409);
  }
  return {
    assignment_id:assignmentId,
    student_id:studentId,
    teacher_revision:nextRevision,
    published_at:nextPublishedAt??null,
    locked:Boolean(nextLocked),
    replayed:false
  };
}

// ============================================================================
// 2. Lesson Comment Blobs (lesson_teacher_comment_blobs & lesson_student_comment_blobs)
// ============================================================================

function sanitizeQuestionForStudent(question){
  if(!question||typeof question!=='object')return null;
  const {correct_choice:_omit,correct_answer:_omit2,...safe}=question;
  return safe;
}

function validateCommentArray(items,{requireTarget=false,allowFeedback=false}={}){
  if(!Array.isArray(items)||items.length>MAX_COMMENTS_PER_BLOB){
    throw err('INVALID_REQUEST','Invalid comments array.',400);
  }
  return items.map(item=>{
    if(!item||typeof item!=='object'||!validId(item.id)){
      throw err('INVALID_REQUEST','Each comment requires a valid id.',400);
    }
    let rich_text;
    if(item.rich_text!==undefined){
      try{rich_text=normalizeCommentRichText(item.rich_text);}
      catch(e){throw err('INVALID_REQUEST',e.message,400);}
    }
    const rawBody=rich_text?commentPlainText(rich_text).trim():typeof item.body==='string'?item.body.trim():'';
    const asset_id=item.asset_id?String(item.asset_id):null;
    if(asset_id&&!validId(asset_id))throw err('INVALID_REQUEST','Invalid comment asset_id.',400);
    const hasCustomText=Boolean(rawBody&&rawBody!=='Video comment')||commentAttachments(rich_text).length>0;
    if(asset_id&&hasCustomText){
      throw err('INVALID_REQUEST','Video and text comments must be stored separately.',400);
    }
    const body=asset_id?'':rawBody;
    if(asset_id)rich_text=undefined;
    const comment_kind=item.comment_kind==='question'||item.comment_kind==='video'||item.comment_kind==='text'
      ?item.comment_kind
      :(asset_id?'video':'text');
    const question=comment_kind==='question'&&item.question&&typeof item.question==='object'?item.question:null;
    if(!body&&!asset_id&&!question)throw err('INVALID_REQUEST','Each comment must include text, a video, or a question.',400);
    if(body.length>MAX_COMMENT_CHARS)throw err('INVALID_REQUEST',`Comment exceeds ${MAX_COMMENT_CHARS} characters.`,400);
    const timestamp=item.timestamp===null||item.timestamp===undefined?null:Number(item.timestamp);
    if(timestamp!==null&&(!Number.isFinite(timestamp)||timestamp<0)){
      throw err('INVALID_REQUEST','Invalid comment timestamp.',400);
    }
    const status=item.status==='draft'?'draft':'published';
    const created_at=Number.isSafeInteger(item.created_at)?item.created_at:Date.now();
    const parent_comment_id=item.parent_comment_id?String(item.parent_comment_id):null;
    if(parent_comment_id&&!validId(parent_comment_id))throw err('INVALID_REQUEST','Invalid parent_comment_id.',400);
    if(requireTarget){
      if(!validId(item.target_comment_id))throw err('INVALID_REQUEST','Teacher replies require target_comment_id.',400);
      return {
        id:item.id,
        target_comment_id:item.target_comment_id,
        timestamp,
        body,
        ...(rich_text?{rich_text}:{}),
        asset_id,
        status,
        created_at
      };
    }
    let feedback;
    if(allowFeedback&&item.feedback!==undefined){
      if(!asset_id)throw err('INVALID_REQUEST','Feedback requires a video.',400);
      try{feedback=validateVideoFeedback(item.feedback);}catch(e){throw err('INVALID_REQUEST',e.message,400);}
    }
    return {
      ...(feedback!==undefined?{feedback}:{}),
      id:item.id,
      timestamp,
      parent_comment_id,
      ...(typeof item.instruction==='boolean'?{instruction:item.instruction}:{}),
      comment_kind,
      ...(question?{question}:{}),
      body,
      ...(rich_text?{rich_text}:{}),
      asset_id,
      status,
      created_at
    };
  });
}

// Validate ownership, immutable file metadata and readiness once per save.
async function validateCommentAttachments(db,authorId,items){
  const nodes=items.flatMap(item=>commentAttachments(item.rich_text));
  if(!nodes.length)return '[]';
  const ids=[...new Set(nodes.map(n=>n.id))];
  if(ids.length>100)throw err('INVALID_REQUEST','A comment thread supports up to 100 distinct attached files.',400);
  const rows=new Map();
  for(let offset=0;offset<ids.length;offset+=80){
    const part=ids.slice(offset,offset+80);
    const result=await db.prepare('SELECT id,filename,size FROM rich_text_attachments WHERE owner_id=? AND ready=1 AND id IN ('+part.map(()=>'?').join(',')+')').bind(authorId,...part).all();
    for(const row of result.results||[])rows.set(row.id,row);
  }
  for(const node of nodes){
    const row=rows.get(node.id);
    if(!row||row.filename!==node.name||row.size!==node.size)
      throw err('ATTACHMENT_NOT_READY','An attachment is unavailable, unauthorized or still uploading.',409);
  }
  return JSON.stringify(publishedCommentAttachmentIds(items));
}

// Legacy rows are reply arrays; new rows retain two independent collections
// in the existing teacher-owned compressed document. Never convert between them.
function teacherThreadData(raw){
  return Array.isArray(raw)?{replies:raw,evaluations:[]}:{replies:raw?.replies||[],evaluations:raw?.evaluations||[]};
}
function visibleEvaluations(entries,isTeacher){
  return isTeacher?entries:entries.map(({target_comment_id,feedback})=>({target_comment_id,feedback:publicVideoFeedback(feedback)})).filter(x=>x.feedback.length);
}
function filterVisibleComments(items,{isAuthor,stripQuizKeys=false}={}){
  return (Array.isArray(items)?items:[])
    .filter(item=>isAuthor||(item?.status??'published')!=='draft')
    .map(item=>{
      const normalized={...item,status:item?.status==='draft'?'draft':'published'};
      if(!isAuthor&&normalized.feedback!==undefined)normalized.feedback=publicVideoFeedback(normalized.feedback);
      if(stripQuizKeys&&normalized.question){
        normalized.question=sanitizeQuestionForStudent(normalized.question);
      }
      return normalized;
    });
}

// Stable across draft-only saves, teacher replies, and array reordering.
async function publishedCommentMetadata(items){
  const visible=filterVisibleComments(items,{isAuthor:false}).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(visible))));
  return {count:visible.length,signature:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
}

export async function setStudentThreadReview(database,teacherId,lessonId,studentId,{class_id,expected_student_revision,done},now=Date.now()){
  if(!validId(teacherId)||!validId(lessonId)||!validId(studentId)||!validId(class_id)||
     !validRev(expected_student_revision)||typeof done!=='boolean'){
    throw err('INVALID_REQUEST','Invalid student thread review.',400);
  }
  const db=primary(database);
  if(!await isClassTeacher(db,teacherId,class_id))throw err('FORBIDDEN','Only the class teacher can review this thread.',403);
  const result=await db.prepare(`
    UPDATE lesson_student_comment_blobs
    SET reviewed_at=?
    WHERE class_id=? AND lesson_id=? AND student_id=? AND student_revision=? AND published_comment_count>0
  `).bind(done?now:null,class_id,lessonId,studentId,expected_student_revision).run();
  if(!result?.meta?.changes)throw err('REVISION_CONFLICT','Student activity changed. Refresh comments and review again.',409);
  return {student_id:studentId,student_revision:expected_student_revision,reviewed_at:done?now:null};
}

const STUDENT_CLASS_VISIBILITY_CACHE=new WeakMap();
const MAX_CACHED_STUDENT_CLASSES=200;

function visibilityCacheFor(cacheKey){
  if(!cacheKey||typeof cacheKey!=='object')return null;
  let state=STUDENT_CLASS_VISIBILITY_CACHE.get(cacheKey);
  if(!state){
    state={entries:new Map(),latestByClass:new Map()};
    STUDENT_CLASS_VISIBILITY_CACHE.set(cacheKey,state);
  }
  return state;
}

function getCachedVisibility(state,key){
  if(!state||!state.entries.has(key))return null;
  const entry=state.entries.get(key);
  state.entries.delete(key);
  state.entries.set(key,entry);
  return entry;
}

function peekLatestVisibility(state,classId){
  if(!state)return null;
  const rev=state.latestByClass.get(classId);
  if(!Number.isSafeInteger(rev)||rev<=0)return null;
  const entry=getCachedVisibility(state,`${classId}:${rev}`);
  if(!entry){
    state.latestByClass.delete(classId);
    return null;
  }
  return {revision:rev,items:entry};
}

function setCachedVisibility(state,classId,revision,items){
  if(!state||!Number.isSafeInteger(revision)||revision<=0)return;
  const key=`${classId}:${revision}`;
  if(state.entries.has(key))state.entries.delete(key);
  else if(state.entries.size>=MAX_CACHED_STUDENT_CLASSES){
    const oldest=state.entries.keys().next().value;
    if(oldest!==undefined)state.entries.delete(oldest);
  }
  state.entries.set(key,items);
  state.latestByClass.set(classId,revision);
}

function buildVisibilityMap(course){
  const items=new Map();
  for(const unit of course?.units||[]){
    for(const item of unit.items||[]){
      if(item?.id&&isPublished(course,unit,item)){
        items.set(item.id,{
          assignment:item.type==='assignment',
          commentsPrivate:Boolean(item.comments_private)
        });
      }
    }
  }
  return items;
}

export async function authorizeLessonReader(db,userId,classId,lessonId,{cacheKey}={}){
  const cache=visibilityCacheFor(cacheKey??db?.[RAW_DB]??db);
  const resolveFound=async(found,teacherId)=>{
    if(!found)throw err('FORBIDDEN','You do not have access to this lesson.',403);
    if(found.assignment&&!(await hasStudentAssignmentAccess(db,userId,classId,lessonId))){
      throw err('FORBIDDEN','You do not have access to this lesson.',403);
    }
    return {isTeacher:false,assignment:found.assignment,commentsPrivate:found.commentsPrivate,teacherId};
  };
  const cachedLatest=peekLatestVisibility(cache,classId);
  if(cachedLatest){
    const row=await db.prepare(`
      SELECT b.teacher_id,b.student_revision
      FROM class_blobs b
      LEFT JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=? AND b.teacher_id<>?
      WHERE b.class_id=? AND b.marked_for_deletion=0
        AND (b.teacher_id=? OR (m.user_id IS NOT NULL AND b.student_data IS NOT NULL))
    `).bind(userId,userId,classId,userId).first();
    if(row?.teacher_id===userId)return {isTeacher:true,assignment:false,commentsPrivate:false,teacherId:row.teacher_id};
    if(!row)throw err('FORBIDDEN','You do not have access to this lesson.',403);
    if(row.student_revision===cachedLatest.revision){
      return resolveFound(cachedLatest.items.get(lessonId),row.teacher_id);
    }
    const existingForRev=getCachedVisibility(cache,`${classId}:${row.student_revision}`);
    if(existingForRev){
      cache.latestByClass.set(classId,row.student_revision);
      return resolveFound(existingForRev.get(lessonId),row.teacher_id);
    }
    const blobRow=await db.prepare(`
      SELECT student_data FROM class_blobs
      WHERE class_id=? AND student_revision=? AND marked_for_deletion=0 AND student_data IS NOT NULL
    `).bind(classId,row.student_revision).first();
    if(!blobRow?.student_data)throw err('FORBIDDEN','You do not have access to this lesson.',403);
    const course=await gunzipJson(blobRow.student_data,null,MAX_CLASS_JSON_BYTES);
    const items=buildVisibilityMap(course);
    setCachedVisibility(cache,classId,row.student_revision,items);
    return resolveFound(items.get(lessonId),row.teacher_id);
  }
  const row=await db.prepare(`
    SELECT b.teacher_id,b.student_revision,CASE WHEN b.teacher_id=? THEN NULL ELSE b.student_data END AS student_data
    FROM class_blobs b
    LEFT JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=? AND b.teacher_id<>?
    WHERE b.class_id=? AND b.marked_for_deletion=0
      AND (b.teacher_id=? OR (m.user_id IS NOT NULL AND b.student_data IS NOT NULL))
  `).bind(userId,userId,userId,classId,userId).first();
  if(row?.teacher_id===userId)return {isTeacher:true,assignment:false,commentsPrivate:false,teacherId:row.teacher_id};
  if(row){
    const course=await gunzipJson(row.student_data,null,MAX_CLASS_JSON_BYTES);
    const items=buildVisibilityMap(course);
    setCachedVisibility(cache,classId,row.student_revision,items);
    return resolveFound(items.get(lessonId),row.teacher_id);
  }
  throw err('FORBIDDEN','You do not have access to this lesson.',403);
}

// This fallback authorizes only the student's own assignment thread. Never
// use it for lesson content, broadcast comments, other students or writes.
async function authorizeThreadReader(db,userId,classId,lessonId,options){
  try{
    return await authorizeLessonReader(db,userId,classId,lessonId,options);
  }catch(error){
    if(error?.status!==403)throw error;
    const retained=await db.prepare(`
      SELECT b.teacher_id FROM class_blob_invitation_removals r
      JOIN class_blobs b ON b.class_id=r.class_id AND b.marked_for_deletion=0
      JOIN assignment_response_blobs a ON a.class_id=r.class_id AND a.student_id=r.user_id
      JOIN lesson_student_comment_blobs s ON s.class_id=a.class_id AND s.lesson_id=a.assignment_id AND s.student_id=a.student_id
      WHERE r.class_id=? AND r.user_id=? AND a.assignment_id=?
        AND NOT EXISTS (SELECT 1 FROM class_blob_memberships m WHERE m.class_id=r.class_id AND m.user_id=r.user_id)
    `).bind(classId,userId,lessonId).first();
    if(!retained)throw error;
    return {isTeacher:false,assignment:true,teacherId:retained.teacher_id,ownThreadOnly:true};
  }
}

function loadBroadcast(db,lessonId,classId,ownThreadOnly,includeTeacher){
  if(ownThreadOnly)return null;
  return db.prepare(
    'SELECT teacher_id,revision,comments_private,updated_at'+(includeTeacher?',teacher_comments_data':'')+' FROM lesson_teacher_comment_blobs WHERE lesson_id=? AND class_id=?'
  ).bind(lessonId,classId).first();
}

async function canReadVideoRow(db,userId,row,cacheKey,returnedFeedback){
  if(row.teacher_id===userId)return true;
  const reader=returnedFeedback?authorizeThreadReader:authorizeLessonReader;
  try{
    const access=await reader(db,userId,row.class_id,row.lesson_id,{cacheKey});
    const privateThread=access.assignment||access.commentsPrivate||Boolean(row.comments_private);
    return row.scope==='teacher'||!privateThread||row.student_id===userId;
  }catch(error){
    if(error?.status!==403)throw error;
    return false;
  }
}

// The normal asset index contains class/library media, not discussion videos.
// On an index miss, inspect only threads authored by the asset owner in classes
// the viewer can read. Existing compressed comments need no migration or re-save.
export async function canReadCommentVideo(database,userId,asset,{allowExpired=false}={}){
  const cacheKey=database?.[RAW_DB]||database;
  const db=primary(database);
  const candidates=(await db.prepare(`
    SELECT s.class_id,s.lesson_id,s.student_id,b.teacher_id,
           COALESCE(t.comments_private,0) AS comments_private,
           'student' AS scope,s.student_comments_data AS data
    FROM lesson_student_comment_blobs s
    JOIN class_blobs b ON b.class_id=s.class_id AND b.marked_for_deletion=0
    LEFT JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=?
    LEFT JOIN lesson_teacher_comment_blobs t ON t.class_id=s.class_id AND t.lesson_id=s.lesson_id
    WHERE (? OR EXISTS(SELECT 1 FROM media_references live WHERE live.asset_id=? AND live.source_type='lesson_student_comment' AND live.source_id=json_array(s.lesson_id,s.student_id) AND live.retired_at IS NULL AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))) AND s.student_id=? AND s.student_comments_data IS NOT NULL
      AND (b.teacher_id=? OR (m.user_id IS NOT NULL AND b.student_data IS NOT NULL))
    UNION ALL
    SELECT t.class_id,t.lesson_id,NULL,b.teacher_id,t.comments_private,
           'teacher',t.teacher_comments_data
    FROM lesson_teacher_comment_blobs t
    JOIN class_blobs b ON b.class_id=t.class_id AND b.teacher_id=t.teacher_id AND b.marked_for_deletion=0
    JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=?
    WHERE (? OR EXISTS(SELECT 1 FROM media_references live WHERE live.asset_id=? AND live.source_type='lesson_teacher_comment' AND live.source_id=t.lesson_id AND live.retired_at IS NULL AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))) AND b.teacher_id=? AND b.student_data IS NOT NULL AND t.teacher_comments_data IS NOT NULL
    UNION ALL
    SELECT s.class_id,s.lesson_id,s.student_id,b.teacher_id,
           COALESCE(t.comments_private,0),'reply',s.teacher_replies_data
    FROM lesson_student_comment_blobs s
    JOIN class_blobs b ON b.class_id=s.class_id AND b.marked_for_deletion=0
    LEFT JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=?
    LEFT JOIN lesson_teacher_comment_blobs t ON t.class_id=s.class_id AND t.lesson_id=s.lesson_id
    WHERE (? OR EXISTS(SELECT 1 FROM media_references live WHERE live.asset_id=? AND live.source_type='lesson_teacher_reply' AND live.source_id=json_array(s.lesson_id,s.student_id) AND live.retired_at IS NULL AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))) AND b.teacher_id=? AND s.teacher_replies_data IS NOT NULL
      AND ((m.user_id IS NOT NULL AND b.student_data IS NOT NULL) OR s.student_id=?)
  `).bind(userId,allowExpired?1:0,asset.id,asset.owner_id,userId,userId,allowExpired?1:0,asset.id,asset.owner_id,userId,allowExpired?1:0,asset.id,asset.owner_id,userId).all()).results||[];
  for(const row of candidates){
    const raw=await gunzipJson(row.data,[]);
    const teacherData=row.scope==='reply'?teacherThreadData(raw):null;
    const comments=filterVisibleComments(teacherData?teacherData.replies:raw,{isAuthor:false});
    const evaluationClip=teacherData&&row.student_id===userId&&visibleEvaluations(teacherData.evaluations,false).some(e=>e.feedback.some(f=>f.clips.some(c=>c.asset_id===asset.id)));
    const comment=comments.find(item=>item.asset_id===asset.id||item.feedback?.some(f=>f.clips.some(c=>c.asset_id===asset.id)));
    if(!evaluationClip&&!comment)continue;
    // Only identified feedback in the viewer's own thread can outlive enrollment.
    // Unidentified legacy media still needs normal lesson access.
    const returnedFeedback=evaluationClip||(teacherData&&row.student_id===userId&&validId(comment.id));
    if(await canReadVideoRow(db,userId,row,cacheKey,returnedFeedback))return true;
  }
  return false;
}

async function assignmentReviewLocked(db,assignmentId,studentId){
  return Boolean(await db.prepare('SELECT 1 FROM assignment_response_blobs WHERE assignment_id=? AND student_id=? AND locked=1').bind(assignmentId,studentId).first());
}

const reviewLockedError=()=>err('SUBMISSION_LOCKED','Your teacher has started working on your submission. Your local draft is preserved.',409);
const commentReviewGuard='NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE assignment_id=? AND student_id=? AND locked=1)';

export async function loadLessonCommentRevisions(database,userId,lessonId,classId,{forcePrivate=false}={}){
  if(!validId(userId)||!validId(lessonId)||!validId(classId)){
    throw err('INVALID_REQUEST','Invalid lesson comment revision query.',400);
  }
  const cacheKey=database?.[RAW_DB]||database;
  const db=primary(database);
  const {isTeacher,assignment,ownThreadOnly,commentsPrivate:itemCommentsPrivate}=await authorizeThreadReader(db,userId,classId,lessonId,{cacheKey});

  const teacherMeta=await loadBroadcast(db,lessonId,classId,ownThreadOnly,false);
  const commentsPrivate=Boolean(assignment||forcePrivate||itemCommentsPrivate||teacherMeta?.comments_private);

  // Privacy is purely a read-scope check on the exact same storage layout.
  const studentRows=isTeacher||!commentsPrivate
    ?(await db.prepare(`
        SELECT student_id,student_revision,teacher_revision,updated_at,reviewed_at
        FROM lesson_student_comment_blobs
        WHERE lesson_id=? AND class_id=?
        ORDER BY student_id
      `).bind(lessonId,classId).all()).results||[]
    :(await db.prepare(`
        SELECT student_id,student_revision,teacher_revision,updated_at
        FROM lesson_student_comment_blobs
        WHERE lesson_id=? AND class_id=? AND student_id=?
      `).bind(lessonId,classId,userId).all()).results||[];

  return {
    lesson_id:lessonId,
    class_id:classId,
    comments_private:commentsPrivate,
    locked:!isTeacher&&assignment?await assignmentReviewLocked(db,lessonId,userId):false,
    teacher_revision:teacherMeta?.revision??0,
    student_revisions:studentRows.map(r=>({
      student_id:r.student_id,
      student_revision:r.student_revision,
      teacher_revision:r.teacher_revision,
      updated_at:r.updated_at,
      ...(isTeacher?{reviewed_at:r.reviewed_at??null}:{})
    }))
  };
}

export async function loadLessonComments(database,userId,lessonId,classId,{forcePrivate=false,studentIds=null,includeTeacher=true}={}){
  if(!validId(userId)||!validId(lessonId)||!validId(classId)){
    throw err('INVALID_REQUEST','Invalid lesson comments query.',400);
  }
  const cacheKey=database?.[RAW_DB]||database;
  const db=primary(database);
  const {isTeacher,assignment,ownThreadOnly,commentsPrivate:itemCommentsPrivate,teacherId:classTeacherId}=await authorizeThreadReader(db,userId,classId,lessonId,{cacheKey});

  if(studentIds!==null&&(!Array.isArray(studentIds)||studentIds.length>50||studentIds.some(id=>!validId(id))))throw err('INVALID_REQUEST','Invalid student thread selection.',400);
  const teacherRow=await loadBroadcast(db,lessonId,classId,ownThreadOnly,includeTeacher);
  const commentsPrivate=Boolean(assignment||forcePrivate||itemCommentsPrivate||teacherRow?.comments_private);

  // Restrict rows in SQL, not after loading compressed private documents.
  const allowedIds=studentIds===null?null:[...new Set(studentIds)].filter(id=>isTeacher||!commentsPrivate||id===userId);
  const restricted=!isTeacher&&commentsPrivate;
  const clause=allowedIds===null?'':' AND student_id IN ('+allowedIds.map(()=>'?').join(',')+')';
  const studentRows=allowedIds?.length===0?[]:(await db.prepare(
    'SELECT student_id,student_revision,teacher_revision,student_comments_data,teacher_replies_data,updated_at'+
    (isTeacher?',published_comment_count,reviewed_at':'')+
    ' FROM lesson_student_comment_blobs WHERE lesson_id=? AND class_id=?'+
    (restricted?' AND student_id=?':'')+clause+' ORDER BY student_id'
  ).bind(lessonId,classId,...(restricted?[userId]:[]),...(allowedIds||[])).all()).results||[];

  const teacherId=teacherRow?.teacher_id||classTeacherId;
  const userNames=await resolveUserNames(db,[teacherId,...studentRows.map(r=>r.student_id)]);

  const rawTeacherComments=includeTeacher&&teacherRow?await gunzipJson(teacherRow.teacher_comments_data,[]):[];
  const teacherComments=filterVisibleComments(rawTeacherComments,{isAuthor:isTeacher,stripQuizKeys:!isTeacher});
  const backfill=[];
  const studentThreads=await Promise.all(studentRows.map(async row=>{
    const rawStudentComments=await gunzipJson(row.student_comments_data,[]);
    const teacherData=teacherThreadData(await gunzipJson(row.teacher_replies_data,[]));
    if(isTeacher&&row.published_comment_count==null){
      const meta=await publishedCommentMetadata(rawStudentComments);
      backfill.push(db.prepare(`UPDATE lesson_student_comment_blobs SET published_comment_count=?,published_comment_signature=?
        WHERE class_id=? AND lesson_id=? AND student_id=? AND student_revision=? AND published_comment_count IS NULL`)
        .bind(meta.count,meta.signature,classId,lessonId,row.student_id,row.student_revision));
    }
    return {
      student_id:row.student_id,
      student_name:userNames.get(row.student_id)||'Student',
      student_revision:row.student_revision,
      teacher_revision:row.teacher_revision,
      ...(isTeacher?{reviewed_at:row.reviewed_at??null}:{}),
      comments:filterVisibleComments(rawStudentComments,{isAuthor:!isTeacher&&row.student_id===userId}),
      teacher_replies:filterVisibleComments(teacherData.replies,{isAuthor:isTeacher}),
      teacher_evaluations:isTeacher||row.student_id===userId?visibleEvaluations(teacherData.evaluations,isTeacher):[]
    };
  }));
  // Lazy one-time migration using the BLOBs already loaded for the teacher.
  // The revision guard prevents overwriting a newer student save.
  if(backfill.length)await db.batch(backfill);

  return {
    lesson_id:lessonId,
    class_id:classId,
    comments_private:commentsPrivate,
    locked:!isTeacher&&assignment?await assignmentReviewLocked(db,lessonId,userId):false,
    teacher_id:teacherId,
    teacher_name:teacherId?(userNames.get(teacherId)||'Teacher'):'Teacher',
    teacher_revision:teacherRow?.revision??0,
    teacher_comments:teacherComments,
    student_threads:studentThreads
  };
}

async function verifyStudentCommentParticipation(db,studentId,classId,lessonId,now=Date.now()){
  const row=await db.prepare(`
    SELECT b.teacher_data,b.teacher_revision AS class_revision
    FROM class_blob_memberships m
    JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.class_id=? AND m.user_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
  `).bind(classId,studentId).first();
  if(!row){
    throw err('FORBIDDEN','You are not enrolled in this published class.',403);
  }
  let course=null;
  try{course=await gunzipJson(row.teacher_data,null,MAX_CLASS_JSON_BYTES);}catch{
    throw err('FORBIDDEN','Published class data is unavailable.',403);
  }
  if(!course||typeof course!=='object')throw err('FORBIDDEN','Published class data is unavailable.',403);
  if(course.publication_state!=='published'){
    throw err('FORBIDDEN','This class is not published.',403);
  }
  let matchedUnit=null,matchedItem=null;
  for(const unit of Array.isArray(course.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.id===lessonId){matchedUnit=unit;matchedItem=item;break;}
    }
    if(matchedItem)break;
  }
  if(matchedUnit&&matchedItem){
    if(!isPublished(course,matchedUnit,matchedItem)){
      throw err('FORBIDDEN','This published item is unavailable.',403);
    }
    if(matchedItem.type==='assignment'&&!(await hasStudentAssignmentAccess(db,studentId,classId,lessonId)))
      throw err('NOT_ELIGIBLE','You are not eligible to submit this assignment.',403);
    const status=scheduleStatus(participationWindow(course,matchedUnit,matchedItem),now);
    if(status==='upcoming'){
      throw err('PARTICIPATION_NOT_OPEN','Participation is not open yet.',403);
    }
    if(status==='closed')throw err('PARTICIPATION_CLOSED','This item is closed for participation.',403);
  }else{
    throw err('FORBIDDEN','This published item is unavailable.',403);
  }
  return {classRevision:row.class_revision,assignment:matchedItem.type==='assignment'?matchedItem:null};
}

async function studentThreadForSave(db,lessonId,studentId,assignment){
  const questionIds=new Set((assignment?.comments??[])
    .filter(c=>validId(c.id)&&c.comment_kind==='question'&&c.status!=='draft'&&c.timestamp!=null&&Number.isFinite(Number(c.timestamp)))
    .map(c=>c.id));
  const existing=await db.prepare(
    'SELECT class_id,student_revision,last_student_request_id'+(questionIds.size?',student_comments_data':'')+
    ' FROM lesson_student_comment_blobs WHERE lesson_id=? AND student_id=?'
  ).bind(lessonId,studentId).first();
  return {existing,questionIds};
}

// The player treats each published reply to a timed question as its answer.
// A whole-thread save may reorder comments, but must preserve that reply.
async function protectCheckpointAnswers(questionIds,existing,comments){
  if(!questionIds.size)return;
  const locked=()=>err('CHECKPOINT_LOCKED','This quiz checkpoint has already been submitted and locked.',409);
  const isAnswer=c=>c.status!=='draft'&&questionIds.has(c.parent_comment_id);
  const answers=new Map();
  const idCounts=new Map();
  for(const comment of comments){
    idCounts.set(comment.id,(idCounts.get(comment.id)??0)+1);
    if(!isAnswer(comment))continue;
    if(answers.has(comment.parent_comment_id))throw locked();
    answers.set(comment.parent_comment_id,comment);
  }
  for(const answer of answers.values()){
    if(idCounts.get(answer.id)>1)throw locked();
  }
  for(const prior of await gunzipJson(existing?.student_comments_data,[])){
    if(!isAnswer(prior))continue;
    const next=answers.get(prior.parent_comment_id);
    if(!next||canonicalJson(next)!==canonicalJson(prior))throw locked();
  }
}

async function collectCommentAttemptStatements(db,{classId,lessonId,studentId,assignment,existing,rawComments,validated,now}){
  if(!assignment)return [];
  const priorComments=existing?await gunzipJson(existing.student_comments_data,[]):[];
  const priorAssetIds=new Set((Array.isArray(priorComments)?priorComments:[]).map(c=>c?.asset_id).filter(Boolean));
  const rawById=new Map((Array.isArray(rawComments)?rawComments:[]).filter(c=>c?.id).map(c=>[c.id,c]));
  const attemptStmts=[];
  for(const c of validated){
    if(!c?.asset_id||priorAssetIds.has(c.asset_id))continue;
    const raw=rawById.get(c.id);
    const rawSource=raw?.recording_source;
    const enforced=await enforceAndRecordVideoLimits(db,{
      classId,
      assignmentId:lessonId,
      studentId,
      matchedItem:assignment,
      assetId:c.asset_id,
      recordingSource:rawSource==='camera'||rawSource==='recorded'?'camera':'uploaded',
      attemptId:raw?.attempt_id??null,
      now
    });
    if(enforced.attemptStmt)attemptStmts.push(enforced.attemptStmt);
  }
  return attemptStmts;
}

async function commitAttemptStatements(db,attemptStmts){
  if(attemptStmts.length)await db.batch(attemptStmts);
}

export async function saveStudentLessonComments(
  database,
  studentId,
  lessonId,
  {class_id,assignment_version,expected_student_revision,client_request_id,comments},
  now=Date.now()
){
  if(!validId(studentId)||!validId(lessonId)||!validId(class_id)||
     !validRev(expected_student_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid student comment save request.',400);
  }
  const db=primary(database);
  const {classRevision,assignment}=await verifyStudentCommentParticipation(db,studentId,class_id,lessonId,now);
  if(assignment&&(!assignment_version||assignment_version!==assignment.definition_revision))
    throw err('VERSION_MISMATCH','The assignment changed. Keep your work and contact your teacher.',409);
  const validated=validateCommentArray(comments,{requireTarget:false});
  const attachmentIds=await validateCommentAttachments(db,studentId,validated);

  const {existing,questionIds}=await studentThreadForSave(db,lessonId,studentId,assignment);
  if(existing&&existing.class_id!==class_id)throw err('FORBIDDEN','This comment thread does not belong to this class.',403);
  if(existing&&existing.last_student_request_id===client_request_id){
    return {lesson_id:lessonId,student_id:studentId,student_revision:existing.student_revision,replayed:true};
  }
  if(await assignmentReviewLocked(db,lessonId,studentId))throw reviewLockedError();
  const currentRev=existing?.student_revision??0;
  if(expected_student_revision!==currentRev){
    throw err('REVISION_CONFLICT','Your comments were updated on another device. Refresh and retry.',409,{
      student_revision:currentRev
    });
  }
  await protectCheckpointAnswers(questionIds,existing,validated);
  const attemptStmts=await collectCommentAttemptStatements(db,{
    classId:class_id,lessonId,studentId,assignment,existing,rawComments:comments,validated,now
  });
  const compressed=await gzipJson(validated);
  const refs=await mediaReferenceSet(validated);
  const published=await publishedCommentMetadata(validated);
  const nextRevision=currentRev+1;
  let sources=[];
  if(assignment&&!existing&&(assignment.source_deleted||linkedLibrarySourceIds(assignment).length)){
    const prior=await db.prepare('SELECT 1 FROM assignment_response_blobs WHERE assignment_id=? AND student_id=?')
      .bind(lessonId,studentId).first();
    if(!prior)sources=await assertLinkedSourcesLive(db,assignment);
  }
  const liveGuard=sources.length?' AND (SELECT COUNT(*) FROM library_blobs WHERE entry_id IN (SELECT value FROM json_each(?)))=?':'';
  const liveArgs=sources.length?[JSON.stringify(sources),sources.length]:[];
  const write=async statement=>{
    if(!assignment||!validated.length)return statement.run();
    const start=db.prepare(`
      INSERT OR IGNORE INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,updated_at)
      SELECT lesson_id,student_id,class_id,?,?,? FROM lesson_student_comment_blobs
      WHERE lesson_id=? AND student_id=? AND class_id=? AND last_student_request_id=? AND student_revision=?
    `).bind(assignment_version,now,now,lessonId,studentId,class_id,client_request_id,nextRevision);
    return (await db.batch([statement,start]))[0];
  };

  if(!existing){
    const result=await write(db.prepare(`
      INSERT INTO lesson_student_comment_blobs(
        lesson_id,student_id,class_id,student_revision,teacher_revision,
        last_student_request_id,student_comments_data,teacher_replies_data,updated_at,published_comment_count,published_comment_signature,student_attachment_ids,asset_set_signature,asset_set_pending_ids
      ) SELECT ?,?,?,1,0,?,?,NULL,?,?,?,?,?,?
      WHERE ${studentWriteGuard} AND ${commentReviewGuard}${liveGuard}
      ON CONFLICT(lesson_id,student_id) DO NOTHING
    `).bind(lessonId,studentId,class_id,client_request_id,compressed,now,published.count,published.signature,attachmentIds,refs.signature,refs.json,
      class_id,studentId,classRevision,lessonId,lessonId,studentId,...liveArgs));
    if(!result?.meta?.changes){
      if(await assignmentReviewLocked(db,lessonId,studentId))throw reviewLockedError();
      throw participationConflict();
    }
  }else{
    const result=await write(db.prepare(`
      UPDATE lesson_student_comment_blobs
      SET student_comments_data=?,student_revision=?,last_student_request_id=?,updated_at=?,
        reviewed_at=CASE WHEN published_comment_signature=? THEN reviewed_at ELSE NULL END,
        published_comment_count=?,published_comment_signature=?,student_attachment_ids=?,
        asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE lesson_id=? AND student_id=? AND class_id=? AND student_revision=? AND ${studentWriteGuard} AND ${commentReviewGuard}
    `).bind(compressed,nextRevision,client_request_id,now,published.signature,published.count,published.signature,attachmentIds,...referenceUpdateParams(refs),lessonId,studentId,class_id,currentRev,
      class_id,studentId,classRevision,lessonId,lessonId,studentId));
    if(!result?.meta?.changes){
      if(await assignmentReviewLocked(db,lessonId,studentId))throw reviewLockedError();
      throw err('REVISION_CONFLICT','Comments changed concurrently.',409);
    }
  }
  await commitAttemptStatements(db,attemptStmts);
  return {lesson_id:lessonId,student_id:studentId,student_revision:nextRevision,comments:validated,replayed:false};
}

export async function saveTeacherLessonComments(
  database,
  teacherId,
  lessonId,
  {class_id,expected_revision,client_request_id,comments,comments_private=undefined},
  now=Date.now()
){
  if(!validId(teacherId)||!validId(lessonId)||!validId(class_id)||
     !validRev(expected_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid teacher comment save request.',400);
  }
  const db=primary(database);
  if(!await isClassTeacher(db,teacherId,class_id)){
    throw err('FORBIDDEN','Only the class teacher can post class-wide lesson comments.',403);
  }
  const validated=validateCommentArray(comments,{allowFeedback:true});
  const attachmentIds=await validateCommentAttachments(db,teacherId,validated);

  const existing=await db.prepare(
    'SELECT revision,last_request_id,comments_private FROM lesson_teacher_comment_blobs WHERE lesson_id=?'
  ).bind(lessonId).first();
  if(existing&&existing.last_request_id===client_request_id){
    return {lesson_id:lessonId,revision:existing.revision,comments_private:Boolean(existing.comments_private),replayed:true};
  }
  const currentRev=existing?.revision??0;
  if(expected_revision!==currentRev){
    throw err('REVISION_CONFLICT','Teacher comments were updated on another device.',409,{revision:currentRev});
  }
  const nextPrivate=comments_private===undefined?(existing?.comments_private??0):(comments_private?1:0);
  const compressed=await gzipJson(validated);
  const refs=await mediaReferenceSet(validated);
  const nextRevision=currentRev+1;

  if(!existing){
    await db.prepare(`
      INSERT INTO lesson_teacher_comment_blobs(
        lesson_id,class_id,teacher_id,revision,last_request_id,comments_private,teacher_comments_data,updated_at,published_attachment_ids,asset_set_signature,asset_set_pending_ids
      ) VALUES(?,?,?,1,?,?,?,?,?,?,?)
    `).bind(lessonId,class_id,teacherId,client_request_id,nextPrivate,compressed,now,attachmentIds,refs.signature,refs.json).run();
  }else{
    const result=await db.prepare(`
      UPDATE lesson_teacher_comment_blobs
      SET teacher_comments_data=?,revision=?,last_request_id=?,comments_private=?,updated_at=?,published_attachment_ids=?,
          asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE lesson_id=? AND teacher_id=? AND revision=?
    `).bind(compressed,nextRevision,client_request_id,nextPrivate,now,attachmentIds,...referenceUpdateParams(refs),lessonId,teacherId,currentRev).run();
    if(!result?.meta?.changes)throw err('REVISION_CONFLICT','Teacher comments changed concurrently.',409);
  }
  return {lesson_id:lessonId,revision:nextRevision,comments_private:Boolean(nextPrivate),comments:validated,replayed:false};
}

export async function saveTeacherLessonReplies(
  database,
  teacherId,
  lessonId,
  studentId,
  {class_id,expected_teacher_revision,client_request_id,replies,evaluation},
  now=Date.now()
){
  if(!validId(teacherId)||!validId(lessonId)||!validId(studentId)||!validId(class_id)||
     !validRev(expected_teacher_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid teacher reply save request.',400);
  }
  const db=primary(database);
  const owned=await db.prepare('SELECT teacher_data FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0').bind(class_id,teacherId).first();
  if(!owned){
    throw err('FORBIDDEN','Only the class teacher can attach replies to student comments.',403);
  }
  const course=await gunzipJson(owned.teacher_data,null,MAX_CLASS_JSON_BYTES);
  const assignment=(course?.units||[]).flatMap(unit=>unit.items||[]).find(item=>item.id===lessonId&&item.type==='assignment');
  const evaluating=evaluation!==undefined;
  const validated=evaluating?null:validateCommentArray(replies,{requireTarget:true});
  const attachmentIds=evaluating?null:await validateCommentAttachments(db,teacherId,validated);

  const existing=await db.prepare(
    'SELECT teacher_revision,last_teacher_request_id,teacher_replies_data'+(evaluating?',student_comments_data,student_revision':'')+' FROM lesson_student_comment_blobs WHERE lesson_id=? AND student_id=? AND class_id=?'
  ).bind(lessonId,studentId,class_id).first();
  if(!existing)throw err('NOT_FOUND','Student comment thread not found.',404);
  if(existing.last_teacher_request_id===client_request_id){
    return {lesson_id:lessonId,student_id:studentId,teacher_revision:existing.teacher_revision,replayed:true};
  }
  if(expected_teacher_revision!==existing.teacher_revision){
    throw err('REVISION_CONFLICT','Teacher replies were updated on another device.',409,{
      teacher_revision:existing.teacher_revision
    });
  }
  const stored=teacherThreadData(await gunzipJson(existing.teacher_replies_data,[]));
  if(evaluating){
    const target=evaluation?.target_comment_id;
    if(!validId(target))throw err('INVALID_REQUEST','A feedback video comment ID is required.',400);
    try{validateVideoFeedback(evaluation.feedback);}catch(e){throw err('INVALID_REQUEST',e.message,400);}
    const studentComments=await gunzipJson(existing.student_comments_data,[]);
    if(!studentComments.some(c=>c.id===target&&c.asset_id&&c.status!=='draft'))
      throw err('NOT_FOUND','Student video not found.',404);
    for(const entry of evaluation.feedback){
      if(!entry.note?.trim()&&!entry.private_note?.trim()&&!entry.clips.length)
        throw err('INVALID_REQUEST','Empty evaluation entry.',400);
    }
    const clipIds=[...new Set(evaluation.feedback.flatMap(f=>f.clips.map(c=>c.asset_id)))];
    if(clipIds.length){
      const ownedClips=await db.prepare('SELECT id FROM assets WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))').bind(teacherId,JSON.stringify(clipIds)).all();
      if((ownedClips.results||[]).length!==clipIds.length)throw err('FORBIDDEN','Feedback clip unavailable.',403);
    }
    stored.evaluations=stored.evaluations.filter(e=>e.target_comment_id!==target);
    if(evaluation.feedback.length)stored.evaluations.push({target_comment_id:target,feedback:evaluation.feedback});
  }else stored.replies=validated;
  const compressed=await gzipJson(stored.evaluations.length?stored:stored.replies);
  const refs=await mediaReferenceSet(stored);
  const nextRevision=existing.teacher_revision+1;
  const save=db.prepare(`
    UPDATE lesson_student_comment_blobs
    SET teacher_replies_data=?,teacher_revision=?,last_teacher_request_id=?,updated_at=?,reply_attachment_ids=COALESCE(?,reply_attachment_ids),
        teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END
    WHERE lesson_id=? AND student_id=? AND class_id=? AND teacher_revision=? ${evaluating?'AND student_revision=?':''}
  `).bind(compressed,nextRevision,client_request_id,now,attachmentIds,...referenceUpdateParams(refs),lessonId,studentId,class_id,existing.teacher_revision,...(evaluating?[existing.student_revision]:[]));
  // A nonempty assignment reply save and its permanent lock commit together.
  // The request/revision predicate prevents a failed optimistic save from locking.
  const result=assignment&&(evaluating?evaluation.feedback.length:validated.length)
    ?(await db.batch([save,db.prepare(`
      INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,locked,updated_at)
      SELECT lesson_id,student_id,class_id,?,updated_at,1,? FROM lesson_student_comment_blobs
      WHERE lesson_id=? AND student_id=? AND class_id=? AND teacher_revision=? AND last_teacher_request_id=?
      ON CONFLICT(assignment_id,student_id) DO UPDATE SET locked=1,updated_at=excluded.updated_at
      WHERE assignment_response_blobs.class_id=excluded.class_id AND assignment_response_blobs.locked=0
    `).bind(String(assignment.definition_revision||assignment.version||'v1'),now,lessonId,studentId,class_id,nextRevision,client_request_id)]))[0]
    :await save.run();
  if(!result?.meta?.changes)throw err('REVISION_CONFLICT','Teacher replies changed concurrently.',409);

  return {lesson_id:lessonId,student_id:studentId,teacher_revision:nextRevision,...(evaluating?{teacher_evaluations:stored.evaluations}:{replies:validated}),replayed:false};
}

export async function setLessonCommentPrivacy(database,teacherId,lessonId,classId,commentsPrivate,now=Date.now()){
  if(!validId(teacherId)||!validId(lessonId)||!validId(classId)||typeof commentsPrivate!=='boolean'){
    throw err('INVALID_REQUEST','Invalid lesson privacy request.',400);
  }
  const db=primary(database);
  if(!await isClassTeacher(db,teacherId,classId)){
    throw err('FORBIDDEN','Only the class teacher can change lesson comment privacy.',403);
  }
  const flag=commentsPrivate?1:0;
  const existing=await db.prepare('SELECT revision FROM lesson_teacher_comment_blobs WHERE lesson_id=?').bind(lessonId).first();
  if(!existing){
    const empty=await gzipJson([]);
    await db.prepare(`
      INSERT INTO lesson_teacher_comment_blobs(
        lesson_id,class_id,teacher_id,revision,comments_private,teacher_comments_data,updated_at
      ) VALUES(?,?,?,0,?,?,?)
    `).bind(lessonId,classId,teacherId,flag,empty,now).run();
  }else{
    await db.prepare(
      'UPDATE lesson_teacher_comment_blobs SET comments_private=?,updated_at=? WHERE lesson_id=? AND teacher_id=?'
    ).bind(flag,now,lessonId,teacherId).run();
  }
  return {lesson_id:lessonId,class_id:classId,comments_private:commentsPrivate};
}
