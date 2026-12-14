// On-demand export acquisition, separate from ordinary Studio synchronization.
import {readBounded} from '../shared/classes-data/workspace-binary-limits.js';
import {projectClassArchive} from '../shared/classes-data/class-archive-projection.js';
import {collectMediaAssetIds} from './media-references.js';

const MAX_CLASS_BYTES=10_000_000;
const MAX_TOTAL_BYTES=16_000_000;
const MAX_RECORDS=1000;
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
const tooLarge=()=>fail(413,'ARCHIVE_METADATA_TOO_LARGE','Class archive metadata is too large to export in one request.');
const access=()=>fail(404,'NOT_FOUND','Published class not found.');
const validId=v=>typeof v==='string'&&v.length>0&&v.length<=128;

// The batch is a single read snapshot: membership, teacher policy and the
// student's own accepted data are acquired together. Neither other students'
// blobs nor unpublished teacher feedback are selected. Bound compressed results
// in SQL before pulling them into Worker memory, then cap decompressed bytes.
const classSql=`
  SELECT b.class_id,b.teacher_revision,b.teacher_data,m.assignment_access_revision,
    (SELECT json_group_array(r.assignment_id)
     FROM class_blob_assignment_restrictions r
     WHERE r.class_id=b.class_id
       AND NOT EXISTS(
         SELECT 1 FROM class_blob_assignment_grants g
         WHERE g.class_id=r.class_id AND g.assignment_id=r.assignment_id AND g.user_id=m.user_id
       )
    ) AS denied_assignment_ids_json
  FROM class_blob_memberships m JOIN class_blobs b ON b.class_id=m.class_id
  WHERE m.user_id=? AND b.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
`;
const responseSql=`
  WITH own AS (
    SELECT assignment_id,student_id,class_id,assignment_version,submitted_at,published_at,
      submitted_data,published_feedback_data,
      SUM(COALESCE(length(submitted_data),0)+COALESCE(length(published_feedback_data),0)) OVER () AS total_bytes,
      COUNT(*) OVER () AS total_rows
    FROM assignment_response_blobs
    WHERE student_id=? AND class_id=? AND submitted_at IS NOT NULL
  )
  SELECT assignment_id,student_id,class_id,assignment_version,submitted_at,published_at,total_bytes,total_rows,
    CASE WHEN total_bytes<=? AND total_rows<=? THEN submitted_data END AS submitted_data,
    CASE WHEN total_bytes<=? AND total_rows<=? THEN published_feedback_data END AS published_feedback_data
  FROM own LIMIT ?
`;
const threadSql=`
  WITH own AS (
    SELECT lesson_id,student_id,class_id,student_comments_data,teacher_replies_data,
      SUM(COALESCE(length(student_comments_data),0)+COALESCE(length(teacher_replies_data),0)) OVER () AS total_bytes,
      COUNT(*) OVER () AS total_rows
    FROM lesson_student_comment_blobs WHERE student_id=? AND class_id=?
  )
  SELECT lesson_id,student_id,class_id,total_bytes,total_rows,
    CASE WHEN total_bytes<=? AND total_rows<=? THEN student_comments_data END AS student_comments_data,
    CASE WHEN total_bytes<=? AND total_rows<=? THEN teacher_replies_data END AS teacher_replies_data
  FROM own LIMIT ?
`;

// Broadcast comments are class-wide teacher content, not private student replies.
const teacherSql=`
  WITH own AS (
    SELECT t.lesson_id,t.class_id,t.teacher_comments_data,
      SUM(COALESCE(length(t.teacher_comments_data),0)) OVER () AS total_bytes,
      COUNT(*) OVER () AS total_rows
    FROM lesson_teacher_comment_blobs t
    JOIN class_blobs b ON b.class_id=t.class_id AND b.teacher_id=t.teacher_id
    JOIN class_blob_memberships m ON m.class_id=b.class_id
    WHERE m.user_id=? AND t.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
  )
  SELECT lesson_id,class_id,total_bytes,total_rows,
    CASE WHEN total_bytes<=? AND total_rows<=? THEN teacher_comments_data END AS teacher_comments_data
  FROM own LIMIT ?
`;

export async function loadClassArchiveManifest(database,ownerId,classId,{includeInstructions=false,now=Date.now()}={}){
  if(!validId(ownerId)||!validId(classId))throw fail(400,'INVALID_REQUEST','Invalid account or class.');
  const db=database.withSession?.('first-primary')??database;
  const bounds=[MAX_TOTAL_BYTES/2,MAX_RECORDS,MAX_TOTAL_BYTES/2,MAX_RECORDS,MAX_RECORDS+1];
  const [classResult,responseResult,threadResult,teacherResult]=await db.batch([
    db.prepare(classSql).bind(ownerId,classId),
    db.prepare(responseSql).bind(ownerId,classId,...bounds),
    db.prepare(threadSql).bind(ownerId,classId,...bounds),
    ...(includeInstructions?[db.prepare(teacherSql).bind(ownerId,classId,MAX_TOTAL_BYTES/2,MAX_RECORDS,MAX_RECORDS+1)]:[])
  ]);
  const row=classResult.results?.[0];
  if(!row)throw access();
  let deniedAssignmentIds=[];
  if(row.denied_assignment_ids_json){
    try{
      const parsed=JSON.parse(row.denied_assignment_ids_json);
      if(Array.isArray(parsed))deniedAssignmentIds=parsed.filter(validId);
    }catch{}
  }
  const accessRevision=Number(row.assignment_access_revision||0);
  const responses=responseResult.results||[],threads=threadResult.results||[];
  const teacherRows=teacherResult?.results||[];
  for(const rows of [responses,threads,teacherRows]){
    if(rows.length>MAX_RECORDS||Number(rows[0]?.total_bytes||0)>MAX_TOTAL_BYTES/2||Number(rows[0]?.total_rows||0)>MAX_RECORDS)throw tooLarge();
  }
  let remaining=MAX_TOTAL_BYTES;
  async function unpack(blob,limit=2*1024*1024){
    if(blob==null)return null;
    if(remaining<=0)throw tooLarge();
    let raw;
    try{
      raw=await readBounded(new Blob([new Uint8Array(blob)]).stream().pipeThrough(new DecompressionStream('gzip')),Math.min(limit,remaining));
    }catch(e){if(e?.code==='CHUNK_TOO_LARGE')throw tooLarge();throw e;}
    remaining-=raw.byteLength;
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  }
  const course=await unpack(row.teacher_data,MAX_CLASS_BYTES);
  if(course?.id!==classId||course.publication_state!=='published')throw access();
  if(includeInstructions&&course.allow_content_export!==true)throw fail(403,'INSTRUCTION_EXPORT_DISABLED','Your teacher has not allowed instructional content exports.');
  const ownResponses=[];
  for(const response of responses){
    ownResponses.push({...response,submitted_data:await unpack(response.submitted_data),published_feedback_data:await unpack(response.published_feedback_data)});
  }
  const ownThreads=[];
  for(const thread of threads){
    const comments=await unpack(thread.student_comments_data);
    const teacher=await unpack(thread.teacher_replies_data);
    ownThreads.push({...thread,comments,teacher_replies:Array.isArray(teacher)?teacher:teacher?.replies,
      teacher_evaluations:Array.isArray(teacher)?[]:teacher?.evaluations});
  }
  const teacherComments=[];
  for(const teacherRow of teacherRows){
    teacherComments.push({class_id:teacherRow.class_id,lesson_id:teacherRow.lesson_id,comments:await unpack(teacherRow.teacher_comments_data)});
  }
  const manifest=projectClassArchive({course,ownerId,includeInstructions,responses:ownResponses,threads:ownThreads,teacherComments,deniedAssignmentIds,assignmentAccessRevision:accessRevision,createdAt:now,revision:row.teacher_revision});
  manifest.asset_ids=collectMediaAssetIds(manifest.course,manifest.responses,manifest.threads);
  if(new TextEncoder().encode(JSON.stringify(manifest)).byteLength>MAX_TOTAL_BYTES)throw tooLarge();
  // Reject a membership/policy/assignment-access change during preparation.
  const latest=await db.prepare(`
    SELECT b.teacher_revision,m.assignment_access_revision FROM class_blob_memberships m JOIN class_blobs b ON b.class_id=m.class_id
    WHERE m.user_id=? AND b.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
  `).bind(ownerId,classId).first();
  if(!latest)throw access();
  if(latest.teacher_revision!==row.teacher_revision||Number(latest.assignment_access_revision||0)!==accessRevision){
    throw fail(409,'ARCHIVE_CLASS_CHANGED','Class changed while preparing the export. Try again.');
  }
  return manifest;
}
