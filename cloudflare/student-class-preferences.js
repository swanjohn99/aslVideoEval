import {operation,statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement} from './shared-content.js';
import {contentLifecycleActive} from './content-lifecycle.js';

const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const physical=env=>{
  const db=env.lifecycleDB||env.rawContentDB||env.DB;
  return {...env,DB:db,rawContentDB:db};
};

// Both the dashboard and the atomic removal fence use the same activity
// definition. No submission, evaluation or per-student closure flag is used.
export function studentOrganizationQuery(userId,classId=null,now=Date.now(),shared=true){
  const applicable=shared?`(a.replacement_group_id IS NULL OR EXISTS(
    SELECT 1 FROM assignment_student_targets t JOIN assignment_active_heads h ON h.id=t.head_id
    WHERE t.student_id=p.actor AND t.assignment_id=a.id
      AND COALESCE(h.replacement_group_id,h.id)=COALESCE(a.replacement_group_id,a.id)))`:'1';
  const replacementStart=shared?',COALESCE(a.replacement_effective_at,0)':'';
  return {sql:`WITH params(actor,at,class_id) AS (SELECT ?,${now===null?"CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)":'?'},?),
    accessible AS (
      SELECT c.id,c.starts_at,c.ends_at,p.at,p.actor
      FROM classes c CROSS JOIN params p
      WHERE c.publication_state='published' AND c.deleted_at IS NULL
        AND (p.class_id IS NULL OR c.id=p.class_id)
        AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=p.actor)
    ),
    windows AS (
      SELECT p.id AS class_id,p.at,
        MAX(COALESCE(p.starts_at,0),COALESCE(u.starts_at,0),COALESCE(a.schedule_starts_at,0),a.release_at${replacementStart}) AS starts_at,
        a.closes_at AS ends_at,${applicable} AS applicable
      FROM accessible p JOIN units u ON u.class_id=p.id JOIN assignments a ON a.unit_id=u.id
      WHERE u.deleted_at IS NULL AND u.publication_state='published'
        AND a.deleted_at IS NULL AND a.archived_at IS NULL AND a.publication_state='published'
        AND a.release_at IS NOT NULL
    ),
    counts AS (
      SELECT class_id,COUNT(*) AS open_count FROM windows
      WHERE applicable AND starts_at<=at AND (ends_at IS NULL OR ends_at>at) GROUP BY class_id
    ),
    boundaries AS (
      SELECT id AS class_id,starts_at AS boundary,at FROM accessible
      UNION ALL SELECT id,ends_at,at FROM accessible
      UNION ALL SELECT class_id,starts_at,at FROM windows
      UNION ALL SELECT class_id,ends_at,at FROM windows WHERE applicable
    ),
    next_boundary AS (
      SELECT class_id,MIN(boundary) AS next_change_at FROM boundaries WHERE boundary>at GROUP BY class_id
    ),
    state AS (
      SELECT p.id AS class_id,
        ((p.starts_at IS NULL OR p.starts_at<=p.at) AND (p.ends_at IS NULL OR p.ends_at>p.at)
          OR COALESCE(n.open_count,0)>0) AS active,
        COALESCE(n.open_count,0) AS open_assignment_count,
        COALESCE(f.explicitly_added,0) AS explicitly_added,
        COALESCE(f.favorite,0) AS favorite,COALESCE(f.revision,0) AS revision,b.next_change_at
      FROM accessible p LEFT JOIN counts n ON n.class_id=p.id
      LEFT JOIN next_boundary b ON b.class_id=p.id
      LEFT JOIN student_class_preferences f ON f.user_id=p.actor AND f.class_id=p.id
    )
    SELECT *, (active OR explicitly_added) AS in_workspace FROM state`,
    bindings:now===null?[userId,classId]:[userId,now,classId]};
}
export function organizationFromRow(row){
  if(!row)return null;
  return {active:!!row.active,open_assignment_count:Number(row.open_assignment_count),
    explicitly_added:!!row.explicitly_added,in_workspace:!!row.in_workspace,
    favorite:!!row.favorite,revision:Number(row.revision),next_change_at:row.next_change_at??null};
}
async function organizations(env,userId,classId=null,now=Date.now()){
  const query=studentOrganizationQuery(userId,classId,now,!!env.sharedContent);
  return (await st(physical(env),query.sql,...query.bindings).all()).results;
}
export async function projectStudentOrganizations(env,user,courses,now=Date.now()){
  if(!await contentLifecycleActive(env))return courses;
  const states=new Map((await organizations(env,user.id,null,now)).map(row=>[row.class_id,organizationFromRow(row)]));
  return courses.filter(course=>states.has(course.id)).map(course=>({...course,student_organization:states.get(course.id)}));
}
export async function studentClassPreferencesRoute(req,env,user,path){
  const match=/^\/api\/student\/classes\/([^/]+)\/preferences$/.exec(path);
  if(!match)return null;
  if(req.method!=='PATCH')return json({error:{code:'INVALID_REQUEST',message:'Use PATCH for student class preferences.'}},405);
  if(!await contentLifecycleActive(env))conflict('Content lifecycle is not activated.','CLIENT_UPDATE_REQUIRED',426);
  const classId=match[1],body=await req.json(),db=physical(env);
  const read=async()=>organizationFromRow((await organizations(env,user.id,classId))[0]);
  const current=await read();
  if(!current)return json({error:{code:'FORBIDDEN',message:'Class unavailable.'}},403);
  if(!body||typeof body!=='object'||Array.isArray(body)||
    !Number.isSafeInteger(body.expected_revision)||body.expected_revision<0||
    !['explicitly_added','favorite'].some(k=>Object.hasOwn(body,k))||
    ['explicitly_added','favorite'].some(k=>Object.hasOwn(body,k)&&typeof body[k]!=='boolean')||
    Object.keys(body).some(k=>!['client_request_id','expected_revision','explicitly_added','favorite'].includes(k)))
    return json({error:{code:'INVALID_REQUEST',message:'Supply a revision and at least one boolean preference.'}},400);
  const op=await operation(db,user,body,'student_class_preferences',classId);
  const reply=async ack=>{
    const fresh=await read();
    return fresh?json({...ack,student_organization:fresh}):json({error:{code:'FORBIDDEN',message:'Class unavailable.'}},403);
  };
  if(op.replay)return reply(op.replay);
  const rejected=(state,code,message)=>json({error:{code,message},student_organization:state},409);
  if(body.expected_revision!==current.revision)return rejected(current,'PREFERENCE_CONFLICT','Class preferences changed. Refresh and retry.');
  if(body.explicitly_added===false&&current.active)return rejected(current,'CLASS_ACTIVE','Active classes are always in the workspace.');
  const guard=studentOrganizationQuery(user.id,classId,null,!!env.sharedContent);
  const predicate=`EXISTS (SELECT 1 FROM (${guard.sql}) s WHERE s.revision=?${body.explicitly_added===false?' AND s.active=0':''})`;
  const ack={revision:current.revision+1};
  try{
    const committed=await op.commit([
      assertContentStatement(db,predicate,[...guard.bindings,body.expected_revision]),
      st(db,`INSERT INTO student_class_preferences(user_id,class_id,explicitly_added,favorite,revision)
        VALUES(?,?,?,?,?) ON CONFLICT(user_id,class_id) DO UPDATE SET explicitly_added=excluded.explicitly_added,
        favorite=excluded.favorite,revision=excluded.revision`,user.id,classId,
        Number(body.explicitly_added??current.explicitly_added),Number(body.favorite??current.favorite),ack.revision)
    ],ack);
    return reply(committed);
  }catch(error){
    if(error.status!==409)throw error;
    const policy=await st(db,'SELECT writes_available FROM lifecycle_policy WHERE singleton=1').first();
    if(!policy?.writes_available)return json({error:{code:'LIFECYCLE_MAINTENANCE',message:'Workspace changes are temporarily unavailable. Retry this change.'}},503);
    const fresh=await read();
    if(!fresh)return json({error:{code:'FORBIDDEN',message:'Class unavailable.'}},403);
    return body.explicitly_added===false&&fresh.active
      ?rejected(fresh,'CLASS_ACTIVE','Active classes are always in the workspace.')
      :rejected(fresh,'PREFERENCE_CONFLICT','Class preferences changed. Refresh and retry.');
  }
}
