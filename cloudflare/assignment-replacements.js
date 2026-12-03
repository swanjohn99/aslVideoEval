// Assignment domain: identity and allocation are independent of media assets.
import {resolveAuthoredRevision,assertContentStatement} from './shared-content.js';
import {statement as st,operation,conflict} from './assignment-operations.js';
const first=(env,q,...a)=>st(env,q,...a).first();
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
export async function projectReplacementPolicies(env,assignmentIds,studentId){
 if(env.sharedContent===false||!assignmentIds.length)return new Map();
 if(!env.sharedContent&&!await first(env,"SELECT 1 FROM sqlite_master WHERE name='assignment_student_targets'"))return new Map();
 // Resolve each requested logical group once. Keep predicates on indexed columns:
 // the grouped branch uses assignment_group_sequence; the standalone branch uses id.
 // The existing target view remains the authority for participation and mandatory floors.
 const rows=(await st(env,`WITH requested AS MATERIALIZED (
 SELECT id,COALESCE(replacement_group_id,id) AS group_id FROM assignments WHERE id IN (SELECT value FROM json_each(?))
 ), requested_groups AS MATERIALIZED (
 SELECT DISTINCT group_id FROM requested
 ), group_heads AS MATERIALIZED (
 SELECT g.group_id,h.id FROM requested_groups g CROSS JOIN assignment_active_heads h ON h.replacement_group_id=g.group_id
 UNION ALL
 SELECT g.group_id,h.id FROM requested_groups g CROSS JOIN assignment_active_heads h ON h.id=g.group_id WHERE h.replacement_group_id IS NULL
 ), group_targets AS MATERIALIZED (
 SELECT h.group_id,(SELECT t.assignment_id FROM assignment_student_targets t WHERE t.head_id=h.id AND t.student_id=?) AS applicable_assignment_id
 FROM group_heads h
 ), group_changes AS MATERIALIZED (
 SELECT g.group_id,(SELECT MIN(n.replacement_effective_at) FROM assignments n WHERE n.replacement_group_id=g.group_id AND n.replacement_effective_at>CAST(strftime('%s','now') AS INTEGER)*1000) AS next_change_at
 FROM requested_groups g
 ), response_components AS MATERIALIZED (
 SELECT r.id,p.text_complete,p.video_complete,p.quiz_complete
 FROM requested r CROSS JOIN assignment_response_components p ON p.assignment_id=r.id AND p.student_id=?
 )
 SELECT a.id,r.group_id,g.revision AS group_revision,t.applicable_assignment_id,
 EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='submission:'||a.id||':'||?) AS evaluation_locked,
 ${env.contentLifecycle?'a.closure_locked':'0'} AS closure_locked,a.release_at,a.closes_at,c.ends_at,c.starts_at AS class_start,u.starts_at AS unit_start,
 p.text_complete,p.video_complete,p.quiz_complete,ch.next_change_at
 FROM requested r CROSS JOIN assignments a ON a.id=r.id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
 LEFT JOIN assignment_groups g ON g.id=a.replacement_group_id
 LEFT JOIN group_targets t ON t.group_id=r.group_id
 LEFT JOIN group_changes ch ON ch.group_id=r.group_id
 LEFT JOIN response_components p ON p.id=a.id`,JSON.stringify(assignmentIds),studentId,studentId,studentId).all()).results;
 const now=Date.now();
 return new Map(rows.map(row=>{
  const available=row.release_at!==null&&Math.max(row.release_at,row.class_start||0,row.unit_start||0)<=now&&(env.contentLifecycle?(row.closes_at??Infinity):Math.min(row.closes_at??Infinity,row.ends_at??Infinity))>now;
  const history=row.applicable_assignment_id!==row.id;
  return [row.id,{group_id:row.group_id,group_revision:row.group_revision||0,applicable_assignment_id:row.applicable_assignment_id||null,history_only:history,can_respond:!history&&!row.evaluation_locked&&!row.closure_locked&&available,reason:history?'assignment_replaced':row.evaluation_locked?'evaluation_locked':row.closure_locked?'closure_locked':!available?'not_available':null,complete:!!row.text_complete&&!!row.video_complete&&!!row.quiz_complete,next_change_at:row.next_change_at||null}];
 }));
}
export async function replacementPolicy(env,assignmentId,studentId){return (await projectReplacementPolicies(env,[assignmentId],studentId)).get(assignmentId)||null;}
export async function onAssignmentReplacementReleased(_event){ /* Email integration extension point. */ }
export async function selectedTaskDefinition(env,row){
 if(!row?.replacement_group_id)return row;
 if(row.replaces_assignment_id)return null;
 const head=await first(env,'SELECT id FROM assignment_active_heads WHERE replacement_group_id=? UNION ALL SELECT id FROM assignment_active_heads WHERE id=? AND replacement_group_id IS NULL',row.replacement_group_id,row.replacement_group_id);
 const selected=head?.id||(await first(env,'SELECT id FROM assignments WHERE replacement_group_id=? AND release_at IS NOT NULL ORDER BY replacement_sequence DESC LIMIT 1',row.replacement_group_id))?.id||row.id;
 return env.DB.prepare('SELECT * FROM assignments WHERE id=?').bind(selected).first();
}
export async function replacementRoutes(req,env,user,path){
 const match=/^\/api\/assignments\/([^/]+)\/replacements$/.exec(path);if(!match)return null;
 const original=await first(env,'SELECT a.*,c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=? AND a.archived_at IS NULL',match[1]);
 if(!original||original.owner_id!==user.id)conflict('Assignment unavailable.','FORBIDDEN',403);
 const group=original.replacement_group_id||original.id;
 if(req.method==='GET'){
  const assignments=(await st(env,'SELECT id,title,replacement_sequence,release_at,replacement_effective_at FROM assignments WHERE id=? OR replacement_group_id=? ORDER BY replacement_sequence',group,group).all()).results;
  const counts=await first(env,`SELECT COUNT(*) AS total,SUM(CASE WHEN EXISTS(SELECT 1 FROM assignment_participation p JOIN assignments a ON a.id=p.assignment_id WHERE p.student_id=m.user_id AND EXISTS(SELECT 1 FROM assignment_student_targets t WHERE t.student_id=m.user_id AND t.assignment_id=p.assignment_id) AND COALESCE(a.replacement_group_id,a.id)=?) THEN 1 ELSE 0 END) AS started,SUM(CASE WHEN EXISTS(SELECT 1 FROM assignment_response_components p JOIN assignments a ON a.id=p.assignment_id WHERE p.student_id=m.user_id AND EXISTS(SELECT 1 FROM assignment_student_targets t WHERE t.student_id=m.user_id AND t.assignment_id=p.assignment_id) AND COALESCE(a.replacement_group_id,a.id)=? AND p.text_complete=1 AND p.video_complete=1 AND p.quiz_complete=1 AND EXISTS(SELECT 1 FROM assignment_participation z WHERE z.assignment_id=a.id AND z.student_id=m.user_id)) THEN 1 ELSE 0 END) AS submitted FROM class_memberships m JOIN units u ON u.class_id=m.class_id WHERE u.id=? AND m.user_id IS NOT NULL`,group,group,original.unit_id);
  const revision=(await first(env,'SELECT revision FROM assignment_groups WHERE id=?',group))?.revision||0;
  return json({assignments,group_revision:revision,counts:{submitted:Number(counts.submitted||0),in_progress:Number(counts.started||0)-Number(counts.submitted||0),not_started:Number(counts.total||0)-Number(counts.started||0)}});
 }
 if(req.method!=='POST')conflict('Method not allowed.','INVALID_REQUEST',405);
 if(original.library_id)conflict('Edit this linked assignment in the Assignment Library.','LIBRARY_MANAGED',409);
 const body=await req.json(),op=await operation(env,user,body,'replacement_create',original.id);if(op.replay)return json(op.replay);
 const resolved=await resolveAuthoredRevision(env,original),id=crypto.randomUUID();
 const receipt={id,group_id:group};
 const statements=[assertContentStatement(env,"EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key=?)",['assignment:'+original.id]),assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_active_heads WHERE id=?)',[original.id]),assertContentStatement(env,"NOT EXISTS(SELECT 1 FROM assignments WHERE replacement_group_id=? AND (release_at IS NULL OR replacement_effective_at>CAST(strftime('%s','now') AS INTEGER)*1000))",[group]),assertContentStatement(env,'EXISTS(SELECT 1 FROM effective_assignments WHERE id=? AND content_revision_id=?)',[original.id,resolved.content_revision_id]),
 st(env,'INSERT OR IGNORE INTO assignment_groups(id,unit_id) VALUES(?,?)',group,original.unit_id),st(env,'UPDATE assignments SET replacement_group_id=? WHERE id=?',group,group),
 st(env,`INSERT INTO assignments(id,unit_id,title,pinned_revision_id,position,replacement_group_id,replacement_sequence,replaces_assignment_id,closes_at,schedule_starts_at) SELECT ?,unit_id,?,?,position,?,(SELECT COALESCE(MAX(replacement_sequence),0)+1 FROM assignments WHERE replacement_group_id=?),id,closes_at,schedule_starts_at FROM assignments WHERE id=?`,id,resolved.content.title,resolved.content_revision_id,group,group,original.id),st(env,"DELETE FROM unit_content_order WHERE item_kind='assignment' AND item_id=?",id),st(env,'UPDATE assignment_groups SET revision=revision+1 WHERE id=?',group)];
 return json(await op.commit(statements,receipt),201);
}
