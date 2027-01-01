import {mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {commentAttachments,publishedCommentAttachmentIds} from '../shared/classes-data/comment-rich-text.js';
import {
  RECORD_SCHEMA_VERSION,
  responsePlacementContent,
  collectContentAssetIds,
  collectRecordAssetIds,
  isCanonicalQuizAssignment,
  nextRecordUpdatedAt,
  projectAnnotationForStudent,
  projectCommentForStudent,
  resolveVideoPlacement,
  validateAnnotation,
  validateAnnotationTarget,
  validateComment
} from '../shared/classes-data/studio-records.js';
import {assertStudioActionAllowed,evaluateStudioPolicy} from '../shared/classes-data/studio-policy.js';
import {
  computeQuizCorrectness,
  evaluateQuizCompletion,
  validateQuizAnswer
} from '../shared/classes-data/quiz-submission.js';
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
const MAX_COMMENTS_PER_BLOB=500;
const MAX_ANNOTATIONS_PER_BLOB=500;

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

function findCourseItem(course,itemId,type=null){
  for(const unit of Array.isArray(course?.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.id===itemId&&(!type||item.type===type))return {matchedUnit:unit,matchedItem:item};
    }
  }
  return {matchedUnit:null,matchedItem:null};
}

async function loadClassAssignmentItem(db,classId,assignmentId){
  const classRow=await db.prepare(
    'SELECT teacher_data FROM class_blobs WHERE class_id=? AND marked_for_deletion=0'
  ).bind(classId).first();
  if(!classRow?.teacher_data)return null;
  const course=await gunzipJson(classRow.teacher_data,null,MAX_CLASS_JSON_BYTES);
  return findCourseItem(course,assignmentId,'assignment').matchedItem;
}

async function isQuizAssignmentInClass(db,classId,assignmentId){
  const item=await loadClassAssignmentItem(db,classId,assignmentId);
  return Boolean(item&&isCanonicalQuizAssignment(item));
}

async function loadQuizCorrectnessForResponse(db,classId,assignmentId,{submittedAt,submittedData,matchedItem=null}){
  if(submittedAt==null)return null;
  const answers=Array.isArray(submittedData?.quizAnswers)?submittedData.quizAnswers:[];
  if(!answers.length)return null;
  const item=matchedItem||await loadClassAssignmentItem(db,classId,assignmentId);
  if(!item||!isCanonicalQuizAssignment(item))return null;
  return computeQuizCorrectness(item,answers);
}

function validateAssignmentParticipation(course,assignmentId,assignmentVersion,now,assignmentAccessible){
  const {matchedUnit,matchedItem}=findCourseItem(course,assignmentId,'assignment');
  const itemPublished=Boolean(matchedUnit&&matchedItem&&isPublished(course,matchedUnit,matchedItem));
  const windowStatus=itemPublished?scheduleStatus(participationWindow(course,matchedUnit,matchedItem),now):'closed';
  const policy=evaluateStudioPolicy({
    role:'student',
    mode:'participation',
    itemType:'assignment',
    isPublished:itemPublished,
    hasAccess:Boolean(assignmentAccessible),
    accessCode:'NOT_ELIGIBLE',
    participationOpen:windowStatus==='open',
    participationReason:windowStatus==='upcoming'
      ?'This assignment is not open for participation yet.'
      :'This assignment is closed for new submissions.',
    participationCode:windowStatus==='upcoming'?'PARTICIPATION_NOT_OPEN':'PARTICIPATION_CLOSED',
    assignmentLockedForStudent:false
  });
  assertStudioActionAllowed(policy,'addWrittenSubmission');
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
  if(isCanonicalQuizAssignment(matchedItem)){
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
           student_revision,last_student_request_id,published_feedback_revision AS teacher_revision,published_feedback_revision,published_at,locked,
           submitted_data,published_feedback_data,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!row)return null;
  const [submitted_data,published_feedback_data]=await Promise.all([
    gunzipJson(row.submitted_data,null),
    gunzipJson(row.published_feedback_data,null)
  ]);
  const quiz_correctness=await loadQuizCorrectnessForResponse(
    db,row.class_id,row.assignment_id,{submittedAt:row.submitted_at,submittedData:submitted_data}
  );
  return {
    assignment_id:row.assignment_id,
    student_id:row.student_id,
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at??null,
    student_revision:row.student_revision,
    last_student_request_id:row.last_student_request_id??null,
    teacher_revision:row.teacher_revision, // Legacy student clients compare this field.
    published_feedback_revision:row.published_feedback_revision,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    submitted_data,
    ...(quiz_correctness!==null?{quiz_correctness}:{}),
    published_feedback_data,
    updated_at:row.updated_at
  };
}

function emptySubmissionDocument(){
  return {schemaVersion:RECORD_SCHEMA_VERSION,comments:[]};
}

function emptyFeedbackDocument(){
  return {schemaVersion:RECORD_SCHEMA_VERSION,comments:[],annotations:[]};
}

function readSubmissionDocument(raw){
  if(!raw||typeof raw!=='object'||raw.schemaVersion!==RECORD_SCHEMA_VERSION||!Array.isArray(raw.comments)){
    return emptySubmissionDocument();
  }
  return {
    schemaVersion:RECORD_SCHEMA_VERSION,
    comments:raw.comments,
    ...(Array.isArray(raw.quizAnswers)&&raw.quizAnswers.length?{quizAnswers:raw.quizAnswers}:{})
  };
}

function readFeedbackDocument(raw){
  if(!raw||typeof raw!=='object'||raw.schemaVersion!==RECORD_SCHEMA_VERSION){
    return emptyFeedbackDocument();
  }
  return {
    schemaVersion:RECORD_SCHEMA_VERSION,
    comments:Array.isArray(raw.comments)?raw.comments:[],
    annotations:Array.isArray(raw.annotations)?raw.annotations:[]
  };
}

function applyQuizPatchOperations(patch,matchedItem,nextQuizAnswers,now){
  let explicitQuizSubmit=false;
  let applied=false;
  if(patch.submitQuiz!==undefined){
    if(patch.submitQuiz!==true)throw err('INVALID_REQUEST','Invalid quiz submission payload.',400);
    if(patch.quizAnswer!==undefined||patch.appendComment!==undefined||patch.updateComment!==undefined||patch.deleteCommentId!==undefined){
      throw err('INVALID_REQUEST','Explicit quiz submission cannot be combined with other patch operations.',400);
    }
    const completion=evaluateQuizCompletion(matchedItem,nextQuizAnswers);
    if(!completion.isComplete){
      throw err('QUIZ_INCOMPLETE','Answer every required question before submitting this quiz.',400,{
        missing_question_ids:completion.missingQuestionIds
      });
    }
    explicitQuizSubmit=true;
    applied=true;
  }
  if(patch.quizAnswer!==undefined){
    const validatedAnswer=validateQuizAnswer(patch.quizAnswer,matchedItem,now);
    if(nextQuizAnswers.some(a=>a&&a.questionId===validatedAnswer.questionId)){
      throw err('QUIZ_ANSWER_LOCKED','This quiz question has already been answered and cannot be changed.',409);
    }
    nextQuizAnswers.push(validatedAnswer);
    applied=true;
  }
  return {explicitQuizSubmit,applied};
}

function applyAppendStudentComment(patch,{owner,studentId,nextComments,now}){
  const raw=patch.appendComment;
  if(!raw||typeof raw!=='object'||Array.isArray(raw)){
    throw err('INVALID_REQUEST','Invalid submission comment.',400);
  }
  const createdAt=Number.isSafeInteger(raw.createdAt)?raw.createdAt:now;
  const candidate={
    ...raw,
    owner,
    authorId:studentId,
    authorRole:'student',
    status:raw.status==='draft'?'draft':'published',
    createdAt,
    updatedAt:nextRecordUpdatedAt({createdAt},now)
  };
  let validated;
  try{
    validated=validateComment(candidate,{expectedOwner:owner,allowedPurposes:['writtenSubmission','videoSubmission']});
  }catch(e){
    throw err('INVALID_REQUEST',e.message,400);
  }
  if(nextComments.some(c=>c.id===validated.id)){
    throw err('INVALID_REQUEST','Duplicate submission entry ID.',409);
  }
  let videoSubmission=null;
  if(validated.purpose==='videoSubmission'){
    const newInstanceId=validated.content.videos[0].instanceId;
    if(resolveVideoPlacement(nextComments,newInstanceId)){
      throw err('INVALID_REQUEST','Each video submission requires a distinct videoInstanceId.',400);
    }
    videoSubmission={
      assetId:validated.content.videos[0].assetId,
      recordingSource:patch.recordingSource==='camera'?'camera':'uploaded',
      attemptId:patch.attemptId??null
    };
  }
  if(nextComments.length>=MAX_COMMENTS_PER_BLOB){
    throw err('INVALID_REQUEST','Submission comment limit reached.',400);
  }
  nextComments.push(validated);
  return videoSubmission;
}

function applyUpdateStudentComment(patch,{owner,studentId,nextComments,now}){
  const raw=patch.updateComment;
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!validId(raw.id)){
    throw err('INVALID_REQUEST','Invalid submission comment update.',400);
  }
  const idx=nextComments.findIndex(c=>c.id===raw.id);
  if(idx===-1)throw err('NOT_FOUND','Submission entry not found.',404);
  const existing=nextComments[idx];
  const candidate={
    ...existing,
    ...raw,
    id:existing.id,
    owner,
    authorId:studentId,
    authorRole:'student',
    purpose:existing.purpose,
    status:raw.status==='draft'?'draft':'published',
    createdAt:existing.createdAt,
    updatedAt:nextRecordUpdatedAt(existing,now)
  };
  let validated;
  try{
    validated=validateComment(candidate,{expectedOwner:owner,allowedPurposes:['writtenSubmission','videoSubmission']});
  }catch(e){
    throw err('INVALID_REQUEST',e.message,400);
  }
  let videoSubmission=null;
  if(validated.purpose==='videoSubmission'){
    const prevAssetId=(existing.content&&existing.content.videos&&existing.content.videos[0]&&existing.content.videos[0].assetId)||null;
    const nextAssetId=validated.content.videos[0].assetId;
    if(nextAssetId!==prevAssetId){
      videoSubmission={
        assetId:nextAssetId,
        recordingSource:patch.recordingSource==='camera'?'camera':'uploaded',
        attemptId:patch.attemptId??null
      };
    }
  }
  nextComments[idx]=validated;
  return videoSubmission;
}

function applyDeleteStudentComment(deleteCommentId,nextComments){
  if(!validId(deleteCommentId))throw err('INVALID_REQUEST','Invalid comment ID.',400);
  const idx=nextComments.findIndex(c=>c.id===deleteCommentId);
  if(idx===-1)throw err('NOT_FOUND','Comment not found.',404);
  if(nextComments[idx].status!=='draft'){
    throw err('FORBIDDEN','Published submissions cannot be deleted.',403);
  }
  nextComments.splice(idx,1);
}

function applyStudentPatch(current,patch,now,{classId,assignmentId,studentId,matchedItem=null}){
  if(!patch||typeof patch!=='object'||Array.isArray(patch)){
    throw err('INVALID_REQUEST','Submission payload is required.',400);
  }
  if(patch.quiz!==undefined){
    throw err('INVALID_REQUEST','Legacy quiz submission payloads are not supported; submit answers using patch.quizAnswer and finalize with patch.submitQuiz.',400);
  }
  const doc=readSubmissionDocument(current);
  const nextComments=structuredClone(doc.comments);
  const nextQuizAnswers=structuredClone('quizAnswers' in doc&&Array.isArray(doc.quizAnswers)?doc.quizAnswers:[]);
  const owner={scope:'class',classId,itemId:assignmentId,studentId};

  const quizRes=applyQuizPatchOperations(patch,matchedItem,nextQuizAnswers,now);
  let videoSubmission=null;
  let applied=quizRes.applied;
  if(patch.appendComment!==undefined){
    videoSubmission=applyAppendStudentComment(patch,{owner,studentId,nextComments,now});
    applied=true;
  }
  if(patch.updateComment!==undefined){
    const updatedVideo=applyUpdateStudentComment(patch,{owner,studentId,nextComments,now});
    if(updatedVideo)videoSubmission=updatedVideo;
    applied=true;
  }
  if(patch.deleteCommentId!==undefined){
    applyDeleteStudentComment(patch.deleteCommentId,nextComments);
    applied=true;
  }
  if(!applied){
    throw err('INVALID_REQUEST','Submission must include a canonical appendComment, updateComment, deleteCommentId, quizAnswer, or submitQuiz operation.',400);
  }
  return {
    nextData:{
      schemaVersion:RECORD_SCHEMA_VERSION,
      comments:nextComments,
      ...(nextQuizAnswers.length?{quizAnswers:nextQuizAnswers}:{})
    },
    videoSubmission,
    explicitQuizSubmit:quizRes.explicitQuizSubmit
  };
}

async function prepareVideoAttemptStatement(db,{classId,assignmentId,studentId,matchedItem,videoSubmission,now}){
  if(!videoSubmission)return null;
  const enforced=await enforceAndRecordVideoLimits(db,{
    classId,
    assignmentId,
    studentId,
    matchedItem,
    assetId:videoSubmission.assetId,
    recordingSource:videoSubmission.recordingSource,
    attemptId:videoSubmission.attemptId,
    now
  });
  return enforced.attemptStmt;
}

async function runAttemptStatement(stmt){
  if(stmt)await stmt.run();
}

async function replayStudentResponseRow(db,row,matchedItem=null){
  const submitted_data=await gunzipJson(row.submitted_data,null);
  const quiz_correctness=await loadQuizCorrectnessForResponse(
    db,row.class_id,row.assignment_id,{submittedAt:row.submitted_at,submittedData:submitted_data,matchedItem}
  );
  return {
    assignment_id:row.assignment_id,
    student_id:row.student_id,
    class_id:row.class_id,
    assignment_version:row.assignment_version,
    started_at:row.started_at,
    submitted_at:row.submitted_at,
    student_revision:row.student_revision,
    locked:Boolean(row.locked),
    submitted_data,
    ...(quiz_correctness!==null?{quiz_correctness}:{}),
    replayed:true
  };
}

function assertStudentPatchPolicyAllowed({matchedItem,existing,patch}){
  const isQuizAssignment=isCanonicalQuizAssignment(matchedItem);
  const quizAlreadySubmitted=Boolean(isQuizAssignment&&existing&&existing.submitted_at!=null);
  const studentPolicy=evaluateStudioPolicy({
    role:'student',
    mode:'participation',
    itemType:'assignment',
    isPublished:true,
    hasAccess:true,
    participationOpen:true,
    assignmentLockedForStudent:Boolean(existing&&existing.locked),
    isQuizAssignment,
    quizSubmitted:quizAlreadySubmitted
  });
  if(!patch||typeof patch!=='object'||Array.isArray(patch))return isQuizAssignment;
  if(patch.quizAnswer!==undefined)assertStudioActionAllowed(studentPolicy,'answerQuizQuestion');
  if(patch.submitQuiz!==undefined)assertStudioActionAllowed(studentPolicy,'submitQuiz');
  if(patch.appendComment!==undefined||patch.updateComment!==undefined||patch.deleteCommentId!==undefined){
    assertStudioActionAllowed(studentPolicy,'addWrittenSubmission');
  }
  return isQuizAssignment;
}

async function checkStudentResponsePreconditions(db,{existing,class_id,assignmentId,assignment_version,expected_student_revision,client_request_id,patch}){
  if(existing&&existing.class_id!==class_id){
    throw err('FORBIDDEN','This response does not belong to this class.',403);
  }
  if(existing&&existing.last_student_request_id===client_request_id){
    return replayStudentResponseRow(db,existing);
  }
  if(existing&&existing.locked){
    assertStudioActionAllowed(evaluateStudioPolicy({
      role:'student',mode:'participation',itemType:'assignment',isPublished:true,hasAccess:true,assignmentLockedForStudent:true
    }),'addWrittenSubmission');
  }
  if(existing&&existing.assignment_version!==assignment_version){
    throw err('VERSION_MISMATCH','This assignment was updated. Your local draft is preserved so you can review and copy your work.',409,{
      server_assignment_version:existing.assignment_version
    });
  }
  const isSubmitQuiz=Boolean(existing&&existing.submitted_at!=null&&patch&&typeof patch==='object'&&!Array.isArray(patch)&&patch.submitQuiz===true);
  if(isSubmitQuiz&&await isQuizAssignmentInClass(db,class_id,assignmentId)){
    return replayStudentResponseRow(db,existing);
  }
  const currentRev=(existing&&existing.student_revision)??0;
  if(expected_student_revision!==currentRev){
    throw err('REVISION_CONFLICT','A newer submission was saved from another device or tab. Your local draft is preserved.',409,{
      student_revision:currentRev
    });
  }
  return null;
}

async function insertFirstStudentResponseRow({
  db,assignmentId,studentId,class_id,assignment_version,now,submittedAt,
  client_request_id,compressed,refs,context,liveSourceIds,matchedItem,expected_student_revision
}){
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
  `).bind(assignmentId,studentId,class_id,assignment_version,now,submittedAt,client_request_id,compressed,now,refs.signature,refs.json,
    class_id,studentId,context.class_revision,assignmentId,...sourceGuardArgs).run();
  if(inserted&&inserted.meta&&inserted.meta.changes)return null;
  if(liveSourceIds.length)await assertLinkedSourcesLive(db,matchedItem);
  const raced=await loadStudentAssignmentContext(db,studentId,class_id,assignmentId,
    client_request_id,assignment_version,expected_student_revision);
  if(raced.assignment_id!==null&&raced.class_id!==class_id){
    throw err('FORBIDDEN','This response does not belong to this class.',403);
  }
  if(raced.assignment_id!==null&&raced.last_student_request_id===client_request_id){
    return replayStudentResponseRow(db,raced,matchedItem);
  }
  throw participationConflict();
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
  const replayed=await checkStudentResponsePreconditions(db,{
    existing,class_id,assignmentId,assignment_version,expected_student_revision,client_request_id,patch
  });
  if(replayed)return replayed;

  const currentRev=(existing&&existing.student_revision)??0;
  const matchedItem=validateAssignmentParticipation(
    await gunzipJson(context.teacher_data,null,MAX_CLASS_JSON_BYTES),
    assignmentId,assignment_version,now,Boolean(context.assignment_accessible)
  );
  const liveSourceIds=existing?[]:await assertLinkedSourcesLive(db,matchedItem);
  const isQuizAssignment=assertStudentPatchPolicyAllowed({matchedItem,existing,patch});

  const currentData=existing?await gunzipJson(existing.submitted_data,null):null;
  const {nextData,videoSubmission,explicitQuizSubmit}=applyStudentPatch(currentData,patch,now,{
    classId:class_id,assignmentId,studentId,matchedItem
  });
  const existingSub=existing?existing.submitted_at:null;
  const submittedAt=isQuizAssignment?(explicitQuizSubmit?(existingSub??now):(existingSub??null)):now;
  await validateCanonicalAttachments(db,studentId,nextData.comments);
  const attemptStmt=await prepareVideoAttemptStatement(db,{
    classId:class_id,assignmentId,studentId,matchedItem,videoSubmission,now
  });
  const compressed=await gzipJson(nextData);
  const refs=await mediaReferenceSet(nextData);
  const nextRevision=currentRev+1;

  if(!existing){
    const racedReplay=await insertFirstStudentResponseRow({
      db,assignmentId,studentId,class_id,assignment_version,now,submittedAt,
      client_request_id,compressed,refs,context,liveSourceIds,matchedItem,expected_student_revision
    });
    if(racedReplay)return racedReplay;
  }else{
    const result=await db.prepare(`
      UPDATE assignment_response_blobs
      SET submitted_data=?,submitted_at=?,student_revision=?,last_student_request_id=?,updated_at=?,
          asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE assignment_id=? AND student_id=? AND class_id=? AND assignment_version=?
        AND student_revision=? AND locked=0 AND ${studentWriteGuard}
    `).bind(compressed,submittedAt,nextRevision,client_request_id,now,...referenceUpdateParams(refs),assignmentId,studentId,class_id,assignment_version,currentRev,
      class_id,studentId,context.class_revision,assignmentId).run();
    if(!(result&&result.meta&&result.meta.changes))throw participationConflict();
  }
  await runAttemptStatement(attemptStmt);

  const quiz_correctness=isQuizAssignment&&submittedAt!=null
    ?computeQuizCorrectness(matchedItem,nextData.quizAnswers)
    :null;
  return {
    assignment_id:assignmentId,
    student_id:studentId,
    class_id,
    assignment_version,
    started_at:(existing&&existing.started_at)??now,
    submitted_at:submittedAt,
    student_revision:nextRevision,
    locked:false,
    submitted_data:nextData,
    ...(quiz_correctness!==null?{quiz_correctness}:{}),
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
  const isQuiz=await isQuizAssignmentInClass(db,classId,assignmentId);
  const visibilitySql=isQuiz?' AND submitted_at IS NOT NULL':'';
  // Zero response BLOB reads for inbox/review list.
  const {results}=await db.prepare(`
    SELECT assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,
           student_revision,teacher_revision,last_teacher_request_id,published_at,locked,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND class_id=?${visibilitySql}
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
    last_teacher_request_id:row.last_teacher_request_id??null,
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
           student_revision,teacher_revision,last_teacher_request_id,published_at,locked,
           submitted_data,teacher_feedback_data,published_feedback_data,updated_at
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!row)return null;
  if(!await isClassTeacher(db,teacherId,row.class_id)){
    throw err('FORBIDDEN','Only the class teacher can view this response.',403);
  }
  if(row.submitted_at==null&&await isQuizAssignmentInClass(db,row.class_id,assignmentId)){
    return null;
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
    last_teacher_request_id:row.last_teacher_request_id??null,
    published_at:row.published_at??null,
    locked:Boolean(row.locked),
    submitted_data,
    teacher_feedback_data,
    published_feedback_data,
    updated_at:row.updated_at
  };
}

function validateQuizQuestionFeedbackTarget(validated,quizItem,seenQuestionIds){
  if(!validated.questionId){
    throw err('INVALID_REQUEST','Quiz feedback annotations must target a published written quiz question.',400);
  }
  const annotations=Array.isArray(quizItem?.annotations)?quizItem.annotations:[];
  const questionAnn=annotations.find(a=>a&&a.id===validated.questionId&&a.purpose==='quizQuestion'&&a.status==='published');
  if(!questionAnn||!questionAnn.question){
    throw err('INVALID_REQUEST','Quiz feedback must reference a published quiz question on this assignment.',400);
  }
  if(questionAnn.question.format!=='written'){
    throw err('INVALID_REQUEST','Multiple-choice quiz questions are automatically evaluated and do not accept manual timed feedback.',400);
  }
  if(validated.videoInstanceId!==questionAnn.videoInstanceId||validated.timestampMs!==questionAnn.timestampMs){
    throw err('INVALID_REQUEST','Quiz feedback timestamps are fixed and inherited from the instructional video question.',400);
  }
  if(seenQuestionIds.has(validated.questionId)){
    throw err('INVALID_REQUEST','Duplicate feedback annotation for the same quiz question.',400);
  }
  seenQuestionIds.add(validated.questionId);
}

function validateFeedbackAnnotations(rawAnnotations,submittedComments,{owner,teacherId,now,shouldPublishRecord,quizItem=null}){
  const annotations=[];
  const seenAnnotations=new Set();
  const seenQuestionIds=new Set();
  for(const raw of rawAnnotations){
    const createdAt=Number.isSafeInteger(raw?.createdAt)?raw.createdAt:now;
    const candidate={
      ...raw,
      owner,
      authorId:teacherId,
      authorRole:'teacher',
      purpose:'timedFeedback',
      status:shouldPublishRecord(raw)?'published':'draft',
      createdAt,
      updatedAt:nextRecordUpdatedAt({createdAt,updatedAt:raw?.updatedAt},now)
    };
    let validated;
    try{
      validated=validateAnnotation(candidate,{expectedOwner:owner,allowedPurposes:['timedFeedback']});
      if(quizItem){
        validateQuizQuestionFeedbackTarget(validated,quizItem,seenQuestionIds);
      }else{
        if(validated.questionId){
          throw new Error('Quiz questionId feedback is only valid on video quiz assignments.');
        }
        validateAnnotationTarget(validated,submittedComments);
      }
    }catch(e){
      if(e?.code&&e?.status)throw e;
      throw err('INVALID_REQUEST',e.message,400);
    }
    if(seenAnnotations.has(validated.id))throw err('INVALID_REQUEST','Duplicate timedFeedback Annotation ID.',400);
    seenAnnotations.add(validated.id);
    annotations.push(validated);
  }
  return annotations;
}

async function validateTeacherFeedbackPayload(db,{teacherId,classId,assignmentId,studentId,submittedDoc,feedbackInput,publish,publishAll=false,publishIds=null,quizItem=null,now}){
  if(!feedbackInput||typeof feedbackInput!=='object'||Array.isArray(feedbackInput)){
    throw err('INVALID_REQUEST','Canonical teacher feedback payload is required.',400);
  }
  const publishIdSet=Array.isArray(publishIds)&&publishIds.length?new Set(publishIds):null;
  const shouldPublishRecord=raw=>raw?.status==='published'||(publish&&(publishAll||publishIdSet?.has(raw?.id)));
  const owner={scope:'class',classId,itemId:assignmentId,studentId};
  const submittedComments=submittedDoc.comments.filter(c=>c.status==='published');
  const rawAnnotations=Array.isArray(feedbackInput.annotations)?feedbackInput.annotations:[];
  if(rawAnnotations.length>MAX_ANNOTATIONS_PER_BLOB){
    throw err('INVALID_REQUEST','Feedback exceeds maximum record count.',400);
  }
  const annotations=validateFeedbackAnnotations(rawAnnotations,submittedComments,{owner,teacherId,now,shouldPublishRecord,quizItem});
  const clipAssetIds=[...new Set(annotations.flatMap(a=>a.content.videos.map(v=>v.assetId)))];
  if(clipAssetIds.length){
    const ownedClips=await db.prepare(
      'SELECT id FROM assets WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))'
    ).bind(teacherId,JSON.stringify(clipAssetIds)).all();
    if((ownedClips.results||[]).length!==clipAssetIds.length){
      throw err('FORBIDDEN','Feedback clip unavailable.',403);
    }
  }
  await validateCanonicalAttachments(db,teacherId,annotations);

  const teacherDoc={schemaVersion:RECORD_SCHEMA_VERSION,comments:[],annotations};
  const publishedDoc={
    schemaVersion:RECORD_SCHEMA_VERSION,
    comments:[],
    annotations:annotations.map(a=>projectAnnotationForStudent(a)).filter(Boolean)
  };
  return {teacherDoc,publishedDoc};
}

// Resolve only the current teacher's sources. Never trust client-supplied
// content for a live link. A removed source leaves an independent snapshot.
async function resolveFeedbackSources(db,teacherId,doc){
  const rows=doc?.annotations;
  if(!Array.isArray(rows)||rows.length>MAX_ANNOTATIONS_PER_BLOB)return null;
  const ids=[...new Set(rows.map(a=>a?.responseLibraryId).filter(Boolean))];
  if(!ids.length)return null;
  if(ids.some(id=>!validId(id)))throw err('INVALID_REQUEST','Invalid feedback link.',400);
  const sources=await db.prepare(`
    SELECT entry_id,revision,data FROM library_blobs
    WHERE owner_id=? AND library_type='response' AND entry_id IN (SELECT value FROM json_each(?))
  `).bind(teacherId,JSON.stringify(ids)).all();
  const revisions=Object.create(null);
  const entries=new Map();
  for(const row of sources.results){
    entries.set(row.entry_id,await gunzipJson(row.data));
    revisions[row.entry_id]=row.revision;
  }
  for(const annotation of rows){
    const id=annotation?.responseLibraryId;
    if(!id)continue;
    if(!entries.has(id)){delete annotation.responseLibraryId;continue;}
    try{annotation.content=responsePlacementContent(entries.get(id),annotation.id);}
    catch{throw err('INVALID_REQUEST','Check the linked Feedback Library entry.',400);}
  }
  return entries.size?JSON.stringify(revisions):null;
}

// A stale revision is itself the retry queue. Reuse the normal authorization,
// media ownership, publish projection and optimistic concurrency checks.
export async function refreshLinkedFeedback(database,owner=null,source=null){
  const db=primary(database);
  const batch=await db.prepare(`
    SELECT r.assignment_id,r.student_id,r.teacher_revision,b.teacher_id
    FROM assignment_response_blobs r JOIN class_blobs b ON b.class_id=r.class_id
    WHERE r.feedback_library_links IS NOT NULL AND b.marked_for_deletion=0
      AND (? IS NULL OR b.teacher_id=?)
      AND EXISTS (
        SELECT 1 FROM json_each(r.feedback_library_links) link
        LEFT JOIN library_blobs src ON src.entry_id=link.key AND src.owner_id=b.teacher_id AND src.library_type='response'
        WHERE (? IS NULL OR link.key=?) AND (src.revision IS NULL OR src.revision>link.value)
      )
    ORDER BY random() LIMIT 6
  `).bind(owner,owner,source,source).all();
  for(const row of batch.results){
    try{
      await saveTeacherFeedback(database,row.teacher_id,row.assignment_id,row.student_id,{
        expected_teacher_revision:row.teacher_revision,client_request_id:crypto.randomUUID()
      });
    }catch(error){
      console.warn('Linked feedback refresh deferred',error.code||error.name);
    }
  }
}

async function replayTeacherFeedbackRow(existing){
  const [teacher_feedback_data,published_feedback_data]=await Promise.all([
    gunzipJson(existing.teacher_feedback_data,null),
    gunzipJson(existing.published_feedback_data,null)
  ]);
  return {
    assignment_id:existing.assignment_id,
    student_id:existing.student_id,
    teacher_revision:existing.teacher_revision,
    last_teacher_request_id:existing.last_teacher_request_id,
    published_at:existing.published_at??null,
    locked:Boolean(existing.locked),
    teacher_feedback_data,
    ...(published_feedback_data?{published_feedback_data}:{}),
    replayed:true
  };
}

async function resolveEvaluatedQuizItem(db,existing,assignmentId,submittedDoc){
  const hasAnswers='quizAnswers' in submittedDoc&&Array.isArray(submittedDoc.quizAnswers)&&submittedDoc.quizAnswers.length>0;
  if(existing.submitted_at!=null&&!hasAnswers)return null;
  const matched=await loadClassAssignmentItem(db,existing.class_id,assignmentId);
  const quizItem=matched&&isCanonicalQuizAssignment(matched)?matched:null;
  if(existing.submitted_at==null&&quizItem){
    throw err('QUIZ_NOT_SUBMITTED','Cannot evaluate or lock a quiz before the student submits it.',409);
  }
  return quizItem;
}

export async function saveTeacherFeedback(
  database,
  teacherId,
  assignmentId,
  studentId,
  {expected_teacher_revision,client_request_id,teacher_feedback=null,publish=false,publish_all=false,publish_ids=null},
  now=Date.now()
){
  if(!validId(teacherId)||!validId(assignmentId)||!validId(studentId)||
     !validRev(expected_teacher_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid teacher feedback request.',400);
  }
  const db=primary(database);
  const existing=await db.prepare(`
    SELECT assignment_id,student_id,class_id,submitted_at,teacher_revision,last_teacher_request_id,
           published_at,locked,submitted_data,teacher_feedback_data,published_feedback_data
    FROM assignment_response_blobs
    WHERE assignment_id=? AND student_id=?
  `).bind(assignmentId,studentId).first();
  if(!existing)throw err('NOT_FOUND','Student response not found.',404);
  const hasTeacherAccess=await isClassTeacher(db,teacherId,existing.class_id);
  assertStudioActionAllowed(evaluateStudioPolicy({
    role:'teacher',mode:'evaluation',itemType:'assignment',isPublished:true,hasAccess:hasTeacherAccess
  }),'saveFeedbackDraft');
  const submittedDoc=readSubmissionDocument(await gunzipJson(existing.submitted_data,null));
  const quizItem=await resolveEvaluatedQuizItem(db,existing,assignmentId,submittedDoc);
  if(existing.last_teacher_request_id===client_request_id)return replayTeacherFeedbackRow(existing);
  if(expected_teacher_revision!==existing.teacher_revision){
    throw err('REVISION_CONFLICT','Feedback was updated in another tab or device.',409,{
      teacher_revision:existing.teacher_revision
    });
  }

  const incoming=teacher_feedback!==null
    ?teacher_feedback
    :readFeedbackDocument(await gunzipJson(existing.teacher_feedback_data,null));
  const libraryLinks=await resolveFeedbackSources(db,teacherId,incoming);
  const {teacherDoc,publishedDoc}=await validateTeacherFeedbackPayload(db,{
    teacherId,classId:existing.class_id,assignmentId,studentId,submittedDoc,
    feedbackInput:incoming,publish:Boolean(publish),publishAll:Boolean(publish_all),
    publishIds:Array.isArray(publish_ids)?publish_ids:null,quizItem,now
  });
  if(publish){
    assertStudioActionAllowed(evaluateStudioPolicy({
      role:'teacher',mode:'evaluation',itemType:'assignment',isPublished:true,
      hasAccess:hasTeacherAccess,hasPublishableFeedback:publishedDoc.annotations.length>0
    }),'publishFeedback');
  }

  const nextRevision=existing.teacher_revision+1;
  const nextTeacherBlob=await gzipJson(teacherDoc);
  const existingPublishedDoc=existing.published_feedback_data!==null
    ?readFeedbackDocument(await gunzipJson(existing.published_feedback_data,null))
    :null;
  const publishedProjectionChanged=existingPublishedDoc!==null&&
    canonicalJson(publishedDoc)!==canonicalJson(existingPublishedDoc);
  const updatePublished=Boolean(publish||publishedProjectionChanged);
  const nextPublishedBlob=updatePublished?await gzipJson(publishedDoc):existing.published_feedback_data;
  const nextPublishedAt=publish?(existing.published_at??now):existing.published_at;
  // Meaningful feedback locks student editing permanently; empty saves never lock; deletion never unlocks.
  const nextLocked=existing.locked||teacherDoc.annotations.length>0?1:0;

  const publishedSet=updatePublished?`published_feedback_data=?,published_at=?,
        published_feedback_revision=CASE WHEN published_feedback_data IS NOT ?
          THEN MAX(published_feedback_revision+1,teacher_revision+1)
          ELSE published_feedback_revision END,`:'';
  const publishedParams=updatePublished?[nextPublishedBlob,nextPublishedAt,nextPublishedBlob]:[];
  const teacherRefs=await mediaReferenceSet(teacherDoc);
  const publishedRefs=updatePublished?await mediaReferenceSet(publishedDoc):null;
  const refSet='teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END,'+
    (publishedRefs?'published_asset_set_signature=?,published_asset_set_pending_ids=CASE WHEN published_asset_set_signature IS NOT ? THEN ? ELSE NULL END,':'');
  const refParams=[...referenceUpdateParams(teacherRefs),...(publishedRefs?referenceUpdateParams(publishedRefs):[])];
  const result=await db.prepare(`
    UPDATE assignment_response_blobs
    SET teacher_feedback_data=?,feedback_library_links=?,${publishedSet}${refSet}
        locked=?,teacher_revision=?,last_teacher_request_id=?,updated_at=?
    WHERE assignment_id=? AND student_id=? AND teacher_revision=?
  `).bind(
    nextTeacherBlob,libraryLinks,...publishedParams,...refParams,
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
    teacher_feedback_data:teacherDoc,
    ...(updatePublished?{published_feedback_data:publishedDoc}:{}),
    replayed:false
  };
}

// ============================================================================
// 2. Lesson Comment Blobs (lesson_teacher_comment_blobs & lesson_student_comment_blobs)
// ============================================================================

function readLessonCommentsDoc(raw){
  if(raw&&typeof raw==='object'&&raw.schemaVersion===RECORD_SCHEMA_VERSION&&Array.isArray(raw.comments)){
    return raw.comments;
  }
  return [];
}

function validateCanonicalLessonComments(items,{expectedOwner,authorId,authorRole,requireParentIn=null,now=Date.now()}){
  if(!Array.isArray(items)||items.length>MAX_COMMENTS_PER_BLOB){
    throw err('INVALID_REQUEST','Invalid comments array.',400);
  }
  const seen=new Set();
  return items.map(raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw)){
      throw err('INVALID_REQUEST','Each comment must be a canonical Comment object.',400);
    }
    const createdAt=Number.isSafeInteger(raw.createdAt)?raw.createdAt:now;
    const candidate={
      ...raw,
      owner:expectedOwner,
      authorId,
      authorRole,
      purpose:'discussion',
      status:raw.status==='draft'?'draft':'published',
      createdAt,
      updatedAt:Number.isSafeInteger(raw.updatedAt)?raw.updatedAt:nextRecordUpdatedAt({createdAt},now)
    };
    let validated;
    try{
      validated=validateComment(candidate,{expectedOwner,allowedPurposes:['discussion']});
    }catch(e){
      throw err('INVALID_REQUEST',e.message,400);
    }
    if(seen.has(validated.id))throw err('INVALID_REQUEST','Duplicate Comment ID.',400);
    seen.add(validated.id);
    if(requireParentIn!==null&&(!validated.parentId||!requireParentIn.has(validated.parentId))){
      throw err('INVALID_REQUEST','Teacher lesson reply must reference an existing student comment.',400);
    }
    return validated;
  });
}

async function validateCanonicalAttachments(db,authorId,records){
  const nodes=records.flatMap(record=>commentAttachments(record?.content?.richText));
  if(!nodes.length)return '[]';
  const ids=[...new Set(nodes.map(n=>n.id))];
  if(ids.length>100)throw err('INVALID_REQUEST','A thread supports up to 100 distinct attached files.',400);
  const rows=new Map();
  for(let offset=0;offset<ids.length;offset+=80){
    const part=ids.slice(offset,offset+80);
    const result=await db.prepare(
      'SELECT id,filename,size FROM rich_text_attachments WHERE owner_id=? AND ready=1 AND id IN ('+part.map(()=>'?').join(',')+')'
    ).bind(authorId,...part).all();
    for(const row of result.results||[])rows.set(row.id,row);
  }
  for(const node of nodes){
    const row=rows.get(node.id);
    if(!row||row.filename!==node.name||row.size!==node.size){
      throw err('ATTACHMENT_NOT_READY','An attachment is unavailable, unauthorized or still uploading.',409);
    }
  }
  return JSON.stringify(publishedCommentAttachmentIds(records.map(r=>({status:r.status,rich_text:r.content?.richText}))));
}

function filterVisibleLessonComments(items,{isAuthor=false,viewerId=null}={}){
  return (Array.isArray(items)?items:[])
    .filter(item=>item&&(isAuthor||item.status==='published'||(viewerId!=null&&item.authorId===viewerId)))
    .map(item=>isAuthor?item:projectCommentForStudent(item,{viewerStudentId:viewerId}))
    .filter(Boolean);
}

async function publishedCommentMetadata(items){
  const visible=(Array.isArray(items)?items:[])
    .filter(item=>item&&item.status==='published')
    .sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(visible)));
  return {count:visible.length,signature:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
}

export async function setStudentThreadReview(database,teacherId,lessonId,studentId,{class_id,expected_student_revision,expected_response_revision,done},now=Date.now()){
  if(!validId(teacherId)||!validId(lessonId)||!validId(studentId)||!validId(class_id)||
     !validRev(expected_student_revision)||(expected_response_revision!==undefined&&!validRev(expected_response_revision))||typeof done!=='boolean'){
    throw err('INVALID_REQUEST','Invalid student thread review.',400);
  }
  const db=primary(database);
  if(!await isClassTeacher(db,teacherId,class_id))throw err('FORBIDDEN','Only the class teacher can review this thread.',403);
  // A submitted response can exist without a comment thread. Only create
  // teacher-owned metadata, with both student revisions guarded in this write.
  const signature=(await publishedCommentMetadata([])).signature;
  const result=await db.prepare(`
    INSERT INTO lesson_student_comment_blobs
      (class_id,lesson_id,student_id,student_revision,teacher_revision,updated_at,published_comment_count,published_comment_signature,reviewed_at)
    SELECT target.class_id,target.item,target.student,0,0,?,0,?,?
    FROM (SELECT ? AS class_id,? AS item,? AS student) target
    LEFT JOIN lesson_student_comment_blobs t ON t.class_id=target.class_id AND t.lesson_id=target.item AND t.student_id=target.student
    LEFT JOIN assignment_response_blobs r ON r.class_id=target.class_id AND r.assignment_id=target.item AND r.student_id=target.student
    WHERE coalesce(t.student_revision,0)=? AND (t.published_comment_count>0 OR r.submitted_at IS NOT NULL)
      AND ((? IS NULL AND r.submitted_at IS NULL) OR coalesce(r.student_revision,0)=?)
    ON CONFLICT(lesson_id,student_id) DO UPDATE SET reviewed_at=excluded.reviewed_at
      WHERE lesson_student_comment_blobs.class_id=excluded.class_id
  `).bind(now,signature,done?now:null,class_id,lessonId,studentId,expected_student_revision,
    expected_response_revision??null,expected_response_revision??null).run();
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
    const commentJoin=options?.requireCommentBlob===false
      ?''
      :'JOIN lesson_student_comment_blobs s ON s.class_id=a.class_id AND s.lesson_id=a.assignment_id AND s.student_id=a.student_id';
    const retained=await db.prepare(`
      SELECT b.teacher_id FROM class_blob_invitation_removals r
      JOIN class_blobs b ON b.class_id=r.class_id AND b.marked_for_deletion=0
      JOIN assignment_response_blobs a ON a.class_id=r.class_id AND a.student_id=r.user_id
      ${commentJoin}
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
    'SELECT teacher_id,revision,comments_private,updated_at'+(includeTeacher?',last_request_id,teacher_comments_data':'')+' FROM lesson_teacher_comment_blobs WHERE lesson_id=? AND class_id=?'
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

// Authorize canonical assignment response and published teacher feedback videos
// using existing media_references scopes and blob-level published status checks.
export async function canReadAssignmentVideo(database,userId,asset,{allowExpired=false}={}){
  const cacheKey=database?.[RAW_DB]||database;
  const db=primary(database);
  const candidates=(await db.prepare(`
    SELECT r.class_id,r.assignment_id,r.student_id,b.teacher_id,
           'submission' AS scope,r.submitted_data AS data
    FROM assignment_response_blobs r
    JOIN class_blobs b ON b.class_id=r.class_id AND b.marked_for_deletion=0
    WHERE (? OR EXISTS(
            SELECT 1 FROM media_references live
            WHERE live.asset_id=?
              AND live.source_type='assignment_response'
              AND live.source_id=json_array(r.assignment_id,r.student_id)
              AND live.retired_at IS NULL
              AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
          ))
      AND r.student_id=? AND b.teacher_id=? AND r.submitted_data IS NOT NULL
    UNION ALL
    SELECT r.class_id,r.assignment_id,r.student_id,b.teacher_id,
           'feedback' AS scope,r.published_feedback_data AS data
    FROM assignment_response_blobs r
    JOIN class_blobs b ON b.class_id=r.class_id AND b.marked_for_deletion=0
    WHERE (? OR EXISTS(
            SELECT 1 FROM media_references live
            WHERE live.asset_id=?
              AND live.source_type='assignment_published_feedback'
              AND live.source_id=json_array(r.assignment_id,r.student_id)
              AND live.retired_at IS NULL
              AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
          ))
      AND r.student_id=? AND b.teacher_id=? AND r.published_feedback_data IS NOT NULL
  `).bind(
    allowExpired?1:0,asset.id,asset.owner_id,userId,
    allowExpired?1:0,asset.id,userId,asset.owner_id
  ).all()).results||[];
  for(const row of candidates){
    const raw=await gunzipJson(row.data,null);
    if(row.scope==='submission'){
      const doc=readSubmissionDocument(raw);
      if(collectRecordAssetIds(doc.comments,{publishedOnly:true}).includes(asset.id))return true;
      continue;
    }
    const doc=readFeedbackDocument(raw);
    if(!collectRecordAssetIds([...doc.comments,...doc.annotations],{publishedOnly:true}).includes(asset.id))continue;
    try{
      await authorizeThreadReader(db,userId,row.class_id,row.assignment_id,{cacheKey,requireCommentBlob:false});
      return true;
    }catch(error){
      if(error?.status!==403)throw error;
    }
  }
  return false;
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
    const raw=await gunzipJson(row.data,null);
    const comments=filterVisibleLessonComments(readLessonCommentsDoc(raw),{isAuthor:false});
    const matched=comments.find(item=>collectContentAssetIds(item.content).has(asset.id));
    if(!matched)continue;
    const returnedFeedback=row.scope==='reply'&&row.student_id===userId&&validId(matched.id);
    if(await canReadVideoRow(db,userId,row,cacheKey,returnedFeedback))return true;
  }
  return false;
}

async function assignmentReviewLocked(db,assignmentId,studentId){
  return Boolean(await db.prepare('SELECT 1 FROM assignment_response_blobs WHERE assignment_id=? AND student_id=? AND locked=1').bind(assignmentId,studentId).first());
}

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

async function loadAuthorizedStudentCommentRows({db,lessonId,classId,isTeacher,commentsPrivate,userId,studentIds}){
  const allowedIds=studentIds===null?null:[...new Set(studentIds)].filter(id=>isTeacher||!commentsPrivate||id===userId);
  if(allowedIds&&allowedIds.length===0)return [];
  const restricted=!isTeacher&&commentsPrivate;
  const clause=allowedIds===null?'':' AND student_id IN ('+allowedIds.map(()=>'?').join(',')+')';
  const res=await db.prepare(
    'SELECT student_id,student_revision,teacher_revision,last_student_request_id,last_teacher_request_id,student_comments_data,teacher_replies_data,updated_at'+
    (isTeacher?',published_comment_count,reviewed_at':'')+
    ' FROM lesson_student_comment_blobs WHERE lesson_id=? AND class_id=?'+
    (restricted?' AND student_id=?':'')+clause+' ORDER BY student_id'
  ).bind(lessonId,classId,...(restricted?[userId]:[]),...(allowedIds||[])).all();
  return res.results||[];
}

async function projectStudentCommentThread({row,db,userNames,isTeacher,userId,classId,lessonId,backfill}){
  const rawStudentComments=readLessonCommentsDoc(await gunzipJson(row.student_comments_data,null));
  const rawReplies=readLessonCommentsDoc(await gunzipJson(row.teacher_replies_data,null));
  if(isTeacher&&row.published_comment_count==null){
    const meta=await publishedCommentMetadata(rawStudentComments);
    backfill.push(db.prepare(`UPDATE lesson_student_comment_blobs SET published_comment_count=?,published_comment_signature=?
      WHERE class_id=? AND lesson_id=? AND student_id=? AND student_revision=? AND published_comment_count IS NULL`)
      .bind(meta.count,meta.signature,classId,lessonId,row.student_id,row.student_revision));
  }
  const optional={};
  if(!isTeacher&&row.student_id===userId&&row.last_student_request_id)optional.last_student_request_id=row.last_student_request_id;
  if(isTeacher&&row.last_teacher_request_id)optional.last_teacher_request_id=row.last_teacher_request_id;
  if(isTeacher)optional.reviewed_at=row.reviewed_at??null;
  return {
    student_id:row.student_id,
    student_name:userNames.get(row.student_id)||'Student',
    student_revision:row.student_revision,
    teacher_revision:row.teacher_revision,
    ...optional,
    comments:filterVisibleLessonComments(rawStudentComments,{isAuthor:!isTeacher&&row.student_id===userId,viewerId:userId}),
    replies:filterVisibleLessonComments(rawReplies,{isAuthor:isTeacher})
  };
}

export async function loadLessonComments(database,userId,lessonId,classId,{forcePrivate=false,studentIds=null,includeTeacher=true}={}){
  if(!validId(userId)||!validId(lessonId)||!validId(classId)){
    throw err('INVALID_REQUEST','Invalid lesson comments query.',400);
  }
  const cacheKey=database&&database[RAW_DB]?database[RAW_DB]:database;
  const db=primary(database);
  const {isTeacher,assignment,ownThreadOnly,commentsPrivate:itemCommentsPrivate,teacherId:classTeacherId}=await authorizeThreadReader(db,userId,classId,lessonId,{cacheKey});

  if(studentIds!==null&&(!Array.isArray(studentIds)||studentIds.length>50||studentIds.some(id=>!validId(id)))){
    throw err('INVALID_REQUEST','Invalid student thread selection.',400);
  }
  const teacherRow=await loadBroadcast(db,lessonId,classId,ownThreadOnly,includeTeacher);
  const commentsPrivate=Boolean(assignment||forcePrivate||itemCommentsPrivate||(teacherRow&&teacherRow.comments_private));

  const studentRows=await loadAuthorizedStudentCommentRows({db,lessonId,classId,isTeacher,commentsPrivate,userId,studentIds});
  const teacherId=(teacherRow&&teacherRow.teacher_id)||classTeacherId;
  const userNames=await resolveUserNames(db,[teacherId,...studentRows.map(r=>r.student_id)]);
  const rawTeacherComments=includeTeacher&&teacherRow?readLessonCommentsDoc(await gunzipJson(teacherRow.teacher_comments_data,null)):[];
  const teacherComments=filterVisibleLessonComments(rawTeacherComments,{isAuthor:isTeacher});
  const backfill=[];
  const studentThreads=await Promise.all(studentRows.map(row=>
    projectStudentCommentThread({row,db,userNames,isTeacher,userId,classId,lessonId,backfill})
  ));
  if(backfill.length)await db.batch(backfill);

  const teacherReq=isTeacher&&teacherRow&&teacherRow.last_request_id?{last_request_id:teacherRow.last_request_id}:{};
  return {
    lesson_id:lessonId,
    class_id:classId,
    comments_private:commentsPrivate,
    locked:!isTeacher&&assignment?await assignmentReviewLocked(db,lessonId,userId):false,
    teacher_id:teacherId,
    teacher_name:teacherId?(userNames.get(teacherId)||'Teacher'):'Teacher',
    teacher_revision:(teacherRow&&teacherRow.revision)??0,
    ...teacherReq,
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
  const {matchedUnit,matchedItem}=findCourseItem(course,lessonId);
  if(!matchedUnit||!matchedItem){
    throw err('FORBIDDEN','This published item is unavailable.',403);
  }
  const itemType=matchedItem.type==='assignment'?'assignment':'lesson';
  const itemPublished=isPublished(course,matchedUnit,matchedItem);
  const hasAccess=itemType==='assignment'
    ?await hasStudentAssignmentAccess(db,studentId,classId,lessonId)
    :true;
  const status=itemPublished?scheduleStatus(participationWindow(course,matchedUnit,matchedItem),now):'closed';
  const policy=evaluateStudioPolicy({
    role:'student',
    mode:'participation',
    itemType,
    isPublished:itemPublished,
    hasAccess,
    accessCode:itemType==='assignment'?'NOT_ELIGIBLE':'FORBIDDEN',
    participationOpen:status==='open',
    discussionOpen:status!=='upcoming',
    participationReason:status==='upcoming'?'Participation is not open yet.':'This item is closed for participation.',
    participationCode:status==='upcoming'?'PARTICIPATION_NOT_OPEN':'PARTICIPATION_CLOSED',
    commentPreferences:{
      allowVideo:course.allow_video_comments!==false&&matchedItem.allow_video_comments!==false,
      allowText:course.allow_text_comments!==false&&matchedItem.allow_text_comments!==false
    }
  });
  assertStudioActionAllowed(policy,'addDiscussionComment');
  return {classRevision:row.class_revision,policy};
}

function commentMutationSignature(comment){
  if(!comment||typeof comment!=='object')return '';
  return JSON.stringify({
    id:comment.id||null,
    purpose:comment.purpose||null,
    status:comment.status||'published',
    parentId:comment.parentId??null,
    videoInstanceId:comment.videoInstanceId??null,
    timestampMs:comment.timestampMs??null,
    content:comment.content||null
  });
}

function assertStudentCommentFormatPermissions(policy,validatedComments,existingComments=[]){
  const existingById=new Map((existingComments||[]).map(c=>[c.id,commentMutationSignature(c)]));
  for(const comment of validatedComments){
    const prevSig=existingById.get(comment.id);
    if(prevSig!==undefined&&prevSig===commentMutationSignature(comment)){
      // Unchanged historical comment: keep viewable and never block an authorized mutation.
      continue;
    }
    const hasVideo=Array.isArray(comment.content?.videos)&&comment.content.videos.length>0;
    const hasText=Array.isArray(comment.content?.richText)&&comment.content.richText.length>0;
    if(hasVideo)assertStudioActionAllowed(policy,'addVideoDiscussionComment');
    if(hasText)assertStudioActionAllowed(policy,'addTextDiscussionComment');
  }
}

export async function saveStudentLessonComments(
  database,
  studentId,
  lessonId,
  {class_id,expected_student_revision,client_request_id,comments},
  now=Date.now()
){
  if(!validId(studentId)||!validId(lessonId)||!validId(class_id)||
     !validRev(expected_student_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid student comment save request.',400);
  }
  const db=primary(database);
  const {classRevision,policy}=await verifyStudentCommentParticipation(db,studentId,class_id,lessonId,now);
  const expectedOwner={scope:'class',classId:class_id,itemId:lessonId,studentId};
  const validated=validateCanonicalLessonComments(comments,{
    expectedOwner,authorId:studentId,authorRole:'student',now
  });
  const attachmentIds=await validateCanonicalAttachments(db,studentId,validated);

  const existing=await db.prepare(
    'SELECT class_id,student_revision,last_student_request_id,student_comments_data FROM lesson_student_comment_blobs WHERE lesson_id=? AND student_id=?'
  ).bind(lessonId,studentId).first();
  if(existing&&existing.class_id!==class_id)throw err('FORBIDDEN','This comment thread does not belong to this class.',403);
  if(existing&&existing.last_student_request_id===client_request_id){
    return {lesson_id:lessonId,student_id:studentId,student_revision:existing.student_revision,replayed:true};
  }
  const currentRev=existing?.student_revision??0;
  if(expected_student_revision!==currentRev){
    throw err('REVISION_CONFLICT','Your comments were updated on another device. Refresh and retry.',409,{
      student_revision:currentRev
    });
  }
  const existingComments=existing?.student_comments_data
    ?readLessonCommentsDoc(await gunzipJson(existing.student_comments_data,null))
    :[];
  assertStudentCommentFormatPermissions(policy,validated,existingComments);
  const doc={schemaVersion:RECORD_SCHEMA_VERSION,comments:validated};
  const compressed=await gzipJson(doc);
  const refs=await mediaReferenceSet(doc);
  const published=await publishedCommentMetadata(validated);
  const nextRevision=currentRev+1;

  if(!existing){
    const result=await db.prepare(`
      INSERT INTO lesson_student_comment_blobs(
        lesson_id,student_id,class_id,student_revision,teacher_revision,
        last_student_request_id,student_comments_data,teacher_replies_data,updated_at,published_comment_count,published_comment_signature,student_attachment_ids,asset_set_signature,asset_set_pending_ids
      ) SELECT ?,?,?,1,0,?,?,NULL,?,?,?,?,?,?
      WHERE ${studentWriteGuard}
      ON CONFLICT(lesson_id,student_id) DO NOTHING
    `).bind(lessonId,studentId,class_id,client_request_id,compressed,now,published.count,published.signature,attachmentIds,refs.signature,refs.json,
      class_id,studentId,classRevision,lessonId).run();
    if(!result?.meta?.changes)throw participationConflict();
  }else{
    const result=await db.prepare(`
      UPDATE lesson_student_comment_blobs
      SET student_comments_data=?,student_revision=?,last_student_request_id=?,updated_at=?,
        reviewed_at=CASE WHEN published_comment_signature=? THEN reviewed_at ELSE NULL END,
        published_comment_count=?,published_comment_signature=?,student_attachment_ids=?,
        asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE lesson_id=? AND student_id=? AND class_id=? AND student_revision=? AND ${studentWriteGuard}
    `).bind(compressed,nextRevision,client_request_id,now,published.signature,published.count,published.signature,attachmentIds,...referenceUpdateParams(refs),lessonId,studentId,class_id,currentRev,
      class_id,studentId,classRevision,lessonId).run();
    if(!result?.meta?.changes)throw err('REVISION_CONFLICT','Comments changed concurrently.',409);
  }
  return {lesson_id:lessonId,student_id:studentId,student_revision:nextRevision,comments:validated,replayed:false};
}

async function upsertTeacherLessonCommentsRow({
  db,existing,lessonId,class_id,teacherId,client_request_id,nextPrivate,compressed,now,attachmentIds,refs,currentRev,nextRevision
}){
  if(!existing){
    await db.prepare(`
      INSERT INTO lesson_teacher_comment_blobs(
        lesson_id,class_id,teacher_id,revision,last_request_id,comments_private,teacher_comments_data,updated_at,published_attachment_ids,asset_set_signature,asset_set_pending_ids
      ) VALUES(?,?,?,1,?,?,?,?,?,?,?)
    `).bind(lessonId,class_id,teacherId,client_request_id,nextPrivate,compressed,now,attachmentIds,refs.signature,refs.json).run();
    return;
  }
  const result=await db.prepare(`
    UPDATE lesson_teacher_comment_blobs
    SET teacher_comments_data=?,revision=?,last_request_id=?,comments_private=?,updated_at=?,published_attachment_ids=?,
        asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
    WHERE lesson_id=? AND teacher_id=? AND revision=?
  `).bind(compressed,nextRevision,client_request_id,nextPrivate,now,attachmentIds,...referenceUpdateParams(refs),lessonId,teacherId,currentRev).run();
  if(!(result&&result.meta&&result.meta.changes))throw err('REVISION_CONFLICT','Teacher comments changed concurrently.',409);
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
  const hasTeacherAccess=await isClassTeacher(db,teacherId,class_id);
  if(!hasTeacherAccess)throw err('FORBIDDEN','Only the class teacher can update teacher lesson comments.',403);
  const validated=validateCanonicalLessonComments(comments,{
    expectedOwner:{scope:'class',classId:class_id,itemId:lessonId},authorId:teacherId,authorRole:'teacher',now
  });

  const existing=await db.prepare(
    'SELECT revision,last_request_id,comments_private,teacher_comments_data FROM lesson_teacher_comment_blobs WHERE lesson_id=?'
  ).bind(lessonId).first();
  if(existing&&existing.last_request_id===client_request_id){
    return {lesson_id:lessonId,revision:existing.revision,comments_private:Boolean(existing.comments_private),replayed:true};
  }
  const existingComments=existing?readLessonCommentsDoc(await gunzipJson(existing.teacher_comments_data,null)):[];
  const existingIds=new Set(existingComments.map(c=>c.id));
  if(validated.some(c=>!existingIds.has(c.id))){
    assertStudioActionAllowed(evaluateStudioPolicy({
      role:'teacher',mode:'evaluation',itemType:'lesson',isPublished:true,hasAccess:hasTeacherAccess
    }),'addDiscussionComment');
  }
  const attachmentIds=await validateCanonicalAttachments(db,teacherId,validated);
  const currentRev=(existing&&existing.revision)??0;
  if(expected_revision!==currentRev){
    throw err('REVISION_CONFLICT','Teacher comments were updated on another device.',409,{revision:currentRev});
  }
  const existingPrivate=existing?existing.comments_private:0;
  const nextPrivate=comments_private===undefined?existingPrivate:(comments_private?1:0);
  const doc={schemaVersion:RECORD_SCHEMA_VERSION,comments:validated};
  const compressed=await gzipJson(doc);
  const refs=await mediaReferenceSet(doc);
  const nextRevision=currentRev+1;
  await upsertTeacherLessonCommentsRow({
    db,existing,lessonId,class_id,teacherId,client_request_id,nextPrivate,compressed,now,attachmentIds,refs,currentRev,nextRevision
  });
  return {lesson_id:lessonId,revision:nextRevision,comments_private:Boolean(nextPrivate),comments:validated,replayed:false};
}

async function collectAllowedTeacherReplyParents(db,{existing,assignment,lessonId,studentId,classId}){
  const studentComments=existing?.student_comments_data
    ?readLessonCommentsDoc(await gunzipJson(existing.student_comments_data,null))
    :[];
  const allowed=new Set(studentComments.map(c=>c.id));
  if(!assignment)return allowed;
  const subRow=await db.prepare(
    'SELECT submitted_data FROM assignment_response_blobs WHERE assignment_id=? AND student_id=? AND class_id=?'
  ).bind(lessonId,studentId,classId).first();
  const submittedDoc=subRow?.submitted_data
    ?readSubmissionDocument(await gunzipJson(subRow.submitted_data,null))
    :{comments:[]};
  for(const c of submittedDoc.comments||[]){
    if(c?.id&&(c.purpose==='writtenSubmission'||c.purpose==='videoSubmission')){
      allowed.add(c.id);
    }
  }
  allowed.add(lessonId);
  return allowed;
}

async function writeTeacherReplyBlob(db,{existing,lessonId,studentId,classId,clientRequestId,compressed,now,attachmentIds,refs,currentTeacherRev,nextRevision}){
  const result=existing
    ?await db.prepare(`
      UPDATE lesson_student_comment_blobs
      SET teacher_replies_data=?,teacher_revision=?,last_teacher_request_id=?,updated_at=?,reply_attachment_ids=?,
          teacher_asset_set_signature=?,teacher_asset_set_pending_ids=CASE WHEN teacher_asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE lesson_id=? AND student_id=? AND class_id=? AND teacher_revision=?
    `).bind(compressed,nextRevision,clientRequestId,now,attachmentIds,...referenceUpdateParams(refs),lessonId,studentId,classId,currentTeacherRev).run()
    :await db.prepare(`
      INSERT INTO lesson_student_comment_blobs(
        lesson_id,student_id,class_id,student_revision,teacher_revision,
        last_teacher_request_id,student_comments_data,teacher_replies_data,updated_at,published_comment_count,published_comment_signature,reply_attachment_ids,teacher_asset_set_signature,teacher_asset_set_pending_ids
      ) VALUES (?,?,?,0,1,?,NULL,?,?,0,'',?,?,?)
      ON CONFLICT(lesson_id,student_id) DO NOTHING
    `).bind(lessonId,studentId,classId,clientRequestId,compressed,now,attachmentIds,refs.signature,refs.json).run();
  if(!result?.meta?.changes)throw err('REVISION_CONFLICT','Teacher replies changed concurrently.',409);
}

export async function saveTeacherLessonReplies(
  database,
  teacherId,
  lessonId,
  studentId,
  {class_id,expected_teacher_revision,client_request_id,replies},
  now=Date.now()
){
  if(!validId(teacherId)||!validId(lessonId)||!validId(studentId)||!validId(class_id)||
     !validRev(expected_teacher_revision)||!validId(client_request_id)){
    throw err('INVALID_REQUEST','Invalid teacher reply save request.',400);
  }
  const db=primary(database);
  const owned=await db.prepare('SELECT teacher_data FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0').bind(class_id,teacherId).first();
  const course=owned?await gunzipJson(owned.teacher_data,null,MAX_CLASS_JSON_BYTES):null;
  const assignment=(course?.units||[]).flatMap(unit=>unit.items||[]).find(item=>item.id===lessonId&&item.type==='assignment');
  assertStudioActionAllowed(evaluateStudioPolicy({
    role:'teacher',
    mode:'evaluation',
    itemType:assignment?'assignment':'lesson',
    isPublished:true,
    hasAccess:Boolean(owned)
  }),'replyDiscussionComment');

  const existing=await db.prepare(
    'SELECT teacher_revision,last_teacher_request_id,student_comments_data FROM lesson_student_comment_blobs WHERE lesson_id=? AND student_id=? AND class_id=?'
  ).bind(lessonId,studentId,class_id).first();
  if(!existing&&!assignment)throw err('NOT_FOUND','Student comment thread not found.',404);
  if(existing?.last_teacher_request_id===client_request_id){
    return {lesson_id:lessonId,student_id:studentId,teacher_revision:existing.teacher_revision,replayed:true};
  }
  const currentTeacherRev=existing?.teacher_revision??0;
  if(expected_teacher_revision!==currentTeacherRev){
    throw err('REVISION_CONFLICT','Teacher replies were updated on another device.',409,{
      teacher_revision:currentTeacherRev
    });
  }
  const allowedParentIds=await collectAllowedTeacherReplyParents(db,{
    existing,assignment,lessonId,studentId,classId:class_id
  });
  const expectedOwner={scope:'class',classId:class_id,itemId:lessonId,studentId};
  const validated=validateCanonicalLessonComments(replies,{
    expectedOwner,authorId:teacherId,authorRole:'teacher',requireParentIn:allowedParentIds,now
  });
  const attachmentIds=await validateCanonicalAttachments(db,teacherId,validated);
  const doc={schemaVersion:RECORD_SCHEMA_VERSION,comments:validated};
  const compressed=await gzipJson(doc);
  const refs=await mediaReferenceSet(doc);
  const nextRevision=currentTeacherRev+1;
  await writeTeacherReplyBlob(db,{
    existing,lessonId,studentId,classId:class_id,clientRequestId:client_request_id,
    compressed,now,attachmentIds,refs,currentTeacherRev,nextRevision
  });

  return {lesson_id:lessonId,student_id:studentId,teacher_revision:nextRevision,replies:validated,replayed:false};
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
    const empty=await gzipJson({schemaVersion:RECORD_SCHEMA_VERSION,comments:[]});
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
