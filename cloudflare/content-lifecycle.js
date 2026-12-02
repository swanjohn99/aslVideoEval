import {classTagStatements} from './class-tag-statements.js';
import {normalizeVideoRetentionDays} from './video-retention.js';
import {operation,statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement} from './shared-content.js';
import {scheduleTimestamp,calendarDayDelta,shiftCalendarDays,normalizeScheduleTimezone,normalizeDeadlineTime,rebaseCalendarTimezone} from '../web/schedule-dates.js';

const tables={class:'classes',unit:'units',lesson:'unit_lessons',assignment:'assignments'};
const first=(env,sql,...args)=>st(env,sql,...args).first();
const rows=async(env,sql,...args)=>(await st(env,sql,...args).all()).results;
const response=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
export async function contentLifecycleActive(env){
  if(!await first(env,"SELECT 1 FROM sqlite_master WHERE name='content_lifecycle_policy'"))return false;
  return !!(await first(env,'SELECT active FROM content_lifecycle_policy WHERE singleton=1'))?.active;
}
async function graph(env,user,kind,id){
  const table=tables[kind];if(!table)conflict('Unknown content kind.','INVALID_REQUEST',400);
  const course=await first(env,kind==='class'?'SELECT * FROM classes WHERE id=? AND owner_id=?':
    kind==='unit'?'SELECT c.* FROM classes c JOIN units u ON u.class_id=c.id WHERE u.id=? AND c.owner_id=?':
      `SELECT c.* FROM classes c JOIN units u ON u.class_id=c.id JOIN ${table} x ON x.unit_id=u.id WHERE x.id=? AND c.owner_id=?`,id,user.id);
  if(!course)conflict('Content unavailable.','FORBIDDEN',403);
  const units=await rows(env,'SELECT * FROM units WHERE class_id=?',course.id);
  const lessons=await rows(env,'SELECT l.*,COALESCE(e.title_override,e.base_title) AS title FROM unit_lessons l JOIN effective_unit_lessons e ON e.id=l.id JOIN units u ON u.id=l.unit_id WHERE u.class_id=?',course.id);
  const assignments=await rows(env,'SELECT a.*,e.title AS title FROM assignments a JOIN effective_assignments e ON e.id=a.id JOIN units u ON u.id=a.unit_id WHERE u.class_id=?',course.id);
  const nodes=[{...course,kind:'class'},...units.map(x=>({...x,kind:'unit'})),...lessons.map(x=>({...x,kind:'lesson'})),...assignments.map(x=>({...x,kind:'assignment',starts_at:x.schedule_starts_at,ends_at:x.closes_at}))];
  return {course,nodes,target:nodes.find(x=>x.kind===kind&&x.id===id)};
}
const parentOf=(nodes,item)=>item.kind==='class'?null:nodes.find(n=>n.kind===(item.kind==='unit'?'class':'unit')&&n.id===(item.class_id||item.unit_id));
function branch(nodes,item){return nodes.filter(node=>{let current=node;while(current){if(current.kind===item.kind&&current.id===item.id)return true;current=parentOf(nodes,current);}return false;});}
function effectiveStart(nodes,item){const values=[];for(let n=item;n;n=parentOf(nodes,n))if(n.starts_at!=null)values.push(n.starts_at);return values.length?Math.max(...values):null;}
const live=n=>n.deleted_at==null&&(n.kind==='class'||n.archived_at==null)&&!n.hidden;
function scheduleConflict(ids){
  const conflicting_ids=[...new Set(ids)];
  const error=new Error('The action conflicts with schedules: '+conflicting_ids.join(', '));
  Object.assign(error,{code:'INVALID_SCHEDULE',status:409,conflicting_ids});throw error;
}
// Publish stores the actual operation instant, not a date-only conversion.
// A future ancestor still gates access via effectiveStart. Publication-induced
// overlaps are intentional; explicit calendar schedules remain constrained.
export function initializePublicationStarts(nodes,target,now){
  if(!live(target))return;
  target.starts_at=now;target.start_origin='publish';
  for(const n of branch(nodes,target)){
    if(n===target||!live(n)||n.starts_at!=null)continue;
    n.starts_at=effectiveStart(nodes,parentOf(nodes,n));
    n.start_origin='publish';
  }
}
export function validateLifecycleGraph(nodes,{target=null,action=null,previous=null}={}){
  const invalid=[];
  for(const n of nodes){
    if(!live(n))continue;
    if(n.starts_at!=null&&n.ends_at!=null&&n.starts_at>=n.ends_at&&n.end_origin!=='manual_close')invalid.push(n.id);
    const explicitMove=action==='schedule'&&n===target&&previous?.starts_at!==n.starts_at;
    if(explicitMove&&n.ends_at!=null&&effectiveStart(nodes,n)>=n.ends_at)invalid.push(n.id);
    for(let p=parentOf(nodes,n);p;p=parentOf(nodes,p)){
      const calendarOrder=explicitMove||(n.start_origin!=='publish'&&p.start_origin!=='publish');
      if(n.starts_at!=null&&((calendarOrder&&p.starts_at!=null&&n.starts_at<p.starts_at)||
        (p.end_origin!=='manual_close'&&p.ends_at!=null&&n.starts_at>=p.ends_at)))invalid.push(n.id);
      if(n.ends_at!=null&&n.end_origin!=='manual_close'&&p.start_origin!=='publish'&&p.starts_at!=null&&n.ends_at<=p.starts_at)invalid.push(n.id);
      if(n.kind==='unit'&&n.ends_at!=null&&n.end_origin!=='manual_close'&&p.end_origin!=='manual_close'&&p.ends_at!=null&&n.ends_at>p.ends_at)invalid.push(n.id);
    }
  }
  if(action==='publish'&&target?.ends_at!=null&&effectiveStart(nodes,target)>=target.ends_at)invalid.push(target.id);
  if(action==='schedule'&&target?.kind==='unit'&&previous?.ends_at!==target.ends_at&&target.ends_at!=null){
    const p=parentOf(nodes,target);
    if((effectiveStart(nodes,target)!=null&&target.ends_at<=effectiveStart(nodes,target))||
       (p?.ends_at!=null&&target.ends_at>p.ends_at))invalid.push(target.id);
  }
  if(invalid.length)scheduleConflict(invalid);
}
export function closureStatements(env,assignmentId,now,reason='scheduled'){
  // The closure insert trigger captures and seals the exact current heads.
  const clock="CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)";
  return [st(env,`INSERT INTO assignment_closures(id,assignment_id,window_generation,scheduled_end,closed_at,reason)
    SELECT id||':'||window_generation,id,window_generation,closes_at,${clock},? FROM assignments
    WHERE id=? AND closes_at<=${clock} AND NOT EXISTS(SELECT 1 FROM assignment_closures c
      WHERE c.assignment_id=assignments.id AND c.window_generation=assignments.window_generation)`,reason,assignmentId)];
}
export async function contentLifecycleRoute(req,env,user,path){
  const match=/^\/api\/content\/(class|unit|lesson|assignment)\/([^/]+)\/lifecycle$/.exec(path);
  if(!match)return null;
  if(env.lifecycleDB)env={...env,rawContentDB:env.lifecycleDB};
  if(!await contentLifecycleActive(env))conflict('Content lifecycle is not activated.','CLIENT_UPDATE_REQUIRED',426);
  const {course,nodes,target}=await graph(env,user,match[1],match[2]);
  if(req.method==='GET'){
    if(!target||target.deleted_at!=null||course.deleted_at!=null)conflict('Content unavailable.','CONTENT_DELETED',404);
    const subtree=branch(nodes,target).filter(n=>n.deleted_at==null);
    const summary=Object.fromEntries(Object.keys(tables).map(kind=>[kind,subtree.filter(n=>n.kind===kind).length]));
    const closures=await rows(env,`SELECT DISTINCT assignment_id FROM assignment_closures
      WHERE assignment_id IN (SELECT value FROM json_each(?))`,JSON.stringify(subtree.filter(n=>n.kind==='assignment').map(n=>n.id)));
    const describe=node=>({...node,protected_closure:closures.some(c=>c.assignment_id===node.id)});
    return response({item:describe(target),hierarchy_revision:course.hierarchy_revision,subtree_summary:summary,
      schedule_timezone:course.schedule_timezone,submission_deadline_time:course.submission_deadline_time,
      descendants:subtree.filter(n=>n!==target).map(describe)});
  }
  if(req.method!=='POST')conflict('Unsupported method.','INVALID_REQUEST',405);
  const body=await req.json(),op=await operation(env,user,body,'content_lifecycle',match[1]+':'+match[2]);
  if(op.replay)return response(op.replay);
  if(!target||target.deleted_at!=null||course.deleted_at!=null)conflict('Content unavailable.','CONTENT_DELETED',404);
  if(!['publish','draft','schedule','close','delete'].includes(body.action))conflict('Unknown lifecycle action.','INVALID_REQUEST',400);
  if(body.contract_version!==1)conflict('Lifecycle contract version 1 is required.','CLIENT_UPDATE_REQUIRED',426);
  if(body.recursive!=null&&typeof body.recursive!=='boolean')conflict('Recursive must be a boolean.','INVALID_REQUEST',400);
  if(body.recursive&&body.action!=='publish'&&body.action!=='delete')conflict('Only Publish All may recurse.','INVALID_REQUEST',400);
  if(body.expected_revision!==target.lifecycle_revision||body.expected_hierarchy_revision!==course.hierarchy_revision){const error=new Error('The hierarchy changed. Refresh and try again.');Object.assign(error,{code:'LIFECYCLE_CONFLICT',status:409,conflicting_ids:[target.id,course.id]});throw error;}
  const now=(await first(env,"SELECT CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER) AS now")).now,before=structuredClone(nodes),affected=branch(nodes,target),selected=body.recursive||body.action==='delete'?affected:[target];
  if(target.deleted_at!=null)conflict('Content was deleted.','CONTENT_DELETED',404);
  if(!(await first(env,'SELECT writes_available FROM lifecycle_policy WHERE singleton=1'))?.writes_available)conflict('Lifecycle writes are temporarily unavailable.','CLIENT_UPDATE_REQUIRED',503);
  if(body.action==='close'&&target.ends_at!=null&&target.ends_at<=now)return response(await op.commit([assertContentStatement(env,'EXISTS(SELECT 1 FROM classes WHERE id=? AND hierarchy_revision=? AND owner_id=?)',[course.id,body.expected_hierarchy_revision,user.id]),...(target.kind==='assignment'?closureStatements(env,target.id,now):[])],{ok:true,revision:target.lifecycle_revision,hierarchy_revision:course.hierarchy_revision,closed_at:target.ends_at,accepted_at:now}));
  if(body.action==='publish')initializePublicationStarts(nodes,target,now);
  if(body.action==='publish')for(const n of selected){
    if(n.deleted_at!=null||n.kind!=='class'&&n.archived_at!=null||n.hidden)continue;
    if(n.kind==='assignment'&&n.replaces_assignment_id&&n.replacement_effective_at==null){
      const policy=body.replacement_policies?.[n.id];
      if(!policy||!['accept_existing','require_updated'].includes(policy.policy)||!Number.isSafeInteger(policy.expected_group_revision))conflict('Choose a policy and current group revision for each replacement.','REPLACEMENT_POLICY_REQUIRED',409);
      n.replacement_policy=policy.policy;
    }
    if(n.kind==='assignment'&&await first(env,"SELECT 1 FROM media_workflows WHERE assignment_id=? AND owner_id=? AND kind='assignment' AND status IN ('reserved','uploading','ready') AND expires_at>? LIMIT 1",n.id,user.id,now))conflict('The assignment video is still synchronizing.','MEDIA_PENDING',409);
    n.publication_state='published';
    n.first_published_at??=now;
  }
  if(body.action==='draft')target.publication_state='draft';
  if(body.action==='delete')for(const n of selected)n.deleted_at??=now;
  if(body.action==='close'){target.ends_at=now;target.end_origin='manual_close';}
  const configuration=body.class_settings;
  if(configuration!==undefined&&(target.kind!=='class'||body.action!=='schedule'||!configuration||typeof configuration!=='object'||Array.isArray(configuration)))conflict('Class settings require a class schedule command.','INVALID_REQUEST',400);
  const scheduleChanged=body.action==='schedule'&&(!configuration||!body.schedule||Object.keys(body.schedule).length>0);
  if(scheduleChanged){
    const schedule=body.schedule;if(!schedule||typeof schedule!=='object'||Array.isArray(schedule))conflict('A schedule is required.','INVALID_REQUEST',400);
    const allowed=target.kind==='class'?['start','end','timezone','deadline_time']:target.kind==='assignment'?['start','due','grace_days']:['start','end'];
    if(Object.keys(schedule).some(key=>!allowed.includes(key)))conflict('Unknown schedule field.','INVALID_REQUEST',400);
    if(!course.submission_settings_configured&&!(target.kind==='class'&&Object.hasOwn(schedule,'timezone')&&Object.hasOwn(schedule,'deadline_time')))conflict('Configure the class timezone and deadline first.','INVALID_SCHEDULE',409);
    if(Object.hasOwn(schedule,'deadline_time')){
      if(target.kind!=='class')conflict('The deadline time belongs to the class.','INVALID_REQUEST',400);
      try{target.submission_deadline_time=normalizeDeadlineTime(schedule.deadline_time);}catch(error){conflict(error.message,'INVALID_REQUEST',400);}
      target.submission_settings_configured=1;
    }
    let timezone;try{timezone=Object.hasOwn(schedule,'timezone')?normalizeScheduleTimezone(schedule.timezone):course.schedule_timezone;}catch(error){conflict(error.message,'INVALID_REQUEST',400);}
    if(timezone!==course.schedule_timezone){
      if(target.kind!=='class')conflict('Timezone belongs to the class.','INVALID_REQUEST',400);
      for(const n of affected){
        if(n.deleted_at!=null||n.kind!=='class'&&n.archived_at!=null||n.hidden)continue;
        if(n.starts_at!=null)n.starts_at=rebaseCalendarTimezone(n.starts_at,course.schedule_timezone,timezone);
        if(n.end_origin!=='manual_close'&&n.ends_at!=null)n.ends_at=rebaseCalendarTimezone(n.ends_at,course.schedule_timezone,timezone);
        if(n.kind==='assignment'&&n.due_at!=null)n.due_at=rebaseCalendarTimezone(n.due_at,course.schedule_timezone,timezone);
      }
      target.schedule_timezone=timezone;
    }
    const date=(value,end=false)=>{try{return scheduleTimestamp(value,timezone,end,target.kind==='class'?target.submission_deadline_time:course.submission_deadline_time);}catch(error){conflict(error.message,'INVALID_REQUEST',400);}};
    const rebasedStart=target.starts_at;
    if(Object.hasOwn(schedule,'start')){
      const start=date(schedule.start);
      if(start!==target.starts_at){target.starts_at=start;target.start_origin='schedule';}
    }
    let dueChanged=false,graceChanged=false;
    if(target.kind==='assignment'){
      if(Object.hasOwn(schedule,'grace_days')&&(!Number.isInteger(schedule.grace_days)||schedule.grace_days<0||schedule.grace_days>3650))conflict('Grace must be whole calendar days.','INVALID_REQUEST',400);
      if(Object.hasOwn(schedule,'due')){const due=date(schedule.due,true);dueChanged=due!==target.due_at;target.due_at=due;}
      if(Object.hasOwn(schedule,'grace_days')){graceChanged=schedule.grace_days!==target.grace_days;target.grace_days=schedule.grace_days;}
    }else if(Object.hasOwn(schedule,'end')){target.ends_at=date(schedule.end,true);target.end_origin='schedule';}
    const previous=before.find(n=>n.id===target.id&&n.kind===target.kind);
    if(rebasedStart!=null&&target.starts_at!=null&&rebasedStart!==target.starts_at){
      const delta=calendarDayDelta(rebasedStart,target.starts_at,timezone);
      for(const n of affected){
        if(n.deleted_at!=null||n.kind!=='class'&&n.archived_at!=null||n.hidden)continue;
        if(n!==target&&n.starts_at!=null)n.starts_at=shiftCalendarDays(n.starts_at,delta,timezone);
        if(['unit','lesson','assignment'].includes(n.kind)){
          const endExplicit=n===target&&(Object.hasOwn(schedule,'end')||Object.hasOwn(schedule,'due')||graceChanged);
          if(!endExplicit&&n.end_origin!=='manual_close')n.ends_at=shiftCalendarDays(n.ends_at,delta,timezone);
          if(n.kind==='assignment'&&!(n===target&&Object.hasOwn(schedule,'due')))n.due_at=shiftCalendarDays(n.due_at,delta,timezone);
        }
      }
    }else if(previous.starts_at==null&&target.starts_at!=null){
      for(const n of affected)if(n!==target&&n.starts_at==null&&live(n)){n.starts_at=effectiveStart(nodes,n);n.start_origin='schedule';}
    }
    if(target.kind==='assignment'&&(dueChanged||graceChanged)){
      target.ends_at=shiftCalendarDays(target.due_at,target.grace_days,timezone);target.end_origin='schedule';
    }
  }
  if(body.action!=='delete'&&(body.action!=='schedule'||scheduleChanged))validateLifecycleGraph(nodes,{target,action:body.action,previous:before.find(n=>n.kind===target.kind&&n.id===target.id)});
  const guard=crypto.randomUUID();
  const statements=[assertContentStatement(env,'EXISTS(SELECT 1 FROM classes WHERE id=? AND hierarchy_revision=? AND owner_id=?)',[course.id,body.expected_hierarchy_revision,user.id]),
    assertContentStatement(env,`EXISTS(SELECT 1 FROM ${tables[target.kind]} WHERE id=? AND lifecycle_revision=?)`,[target.id,body.expected_revision]),
    st(env,'INSERT INTO content_schedule_guards(class_id,token) VALUES(?,?)',course.id,guard)];
  if(configuration){
    if(!body.schedule||typeof body.schedule!=='object'||Array.isArray(body.schedule)||Object.keys(configuration).some(k=>!['timing_revision','name','video_retention_days','add_emails','remove_membership_ids','tags'].includes(k)))conflict('Invalid class settings.','INVALID_REQUEST',400);
    if(!Number.isSafeInteger(configuration.timing_revision)||configuration.timing_revision!==course.timing_revision)conflict('Class settings changed. Reopen the editor and try again.','LIFECYCLE_CONFLICT');
    const name=configuration.name;
    if(typeof name!=='string'||!name.trim()||name.length>200)conflict('Enter a class name of at most 200 characters.','INVALID_REQUEST',400);
    let retention;try{retention=normalizeVideoRetentionDays(configuration.video_retention_days);}catch(error){conflict(error.message,'INVALID_REQUEST',400);}
    const emails=configuration.add_emails,removed=configuration.remove_membership_ids;
    if(!Array.isArray(emails)||emails.length>500||emails.some(email=>typeof email!=='string'||email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||email.split('@').length!==2))conflict('Enter up to 500 valid email addresses.','INVALID_REQUEST',400);
    if(!Array.isArray(removed)||removed.length>500||removed.some(id=>typeof id!=='string'||!id))conflict('Select up to 500 class members to remove.','INVALID_REQUEST',400);
    const normalized=[...new Set(emails.map(email=>email.trim().toLowerCase()))];
    if(normalized.includes(String(user.email||'').toLowerCase()))conflict('The class creator cannot be added as a participant.','INVALID_REQUEST',400);
    statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM classes WHERE id=? AND owner_id=? AND timing_revision=?)',[course.id,user.id,configuration.timing_revision]));
    if(configuration.tags!==undefined)statements.push(...await classTagStatements(env,user,course.id,configuration.tags));
    statements.push(st(env,'UPDATE classes SET name=?,video_retention_days=?,timing_revision=timing_revision+1 WHERE id=?',name.trim(),retention,course.id));
    for(const email of normalized){
      const account=await first(env,'SELECT id FROM users WHERE email=? COLLATE NOCASE',email);
      statements.push(st(env,'INSERT OR IGNORE INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)',crypto.randomUUID(),course.id,email,account?.id||null,now));
    }
    if(removed.length)statements.push(st(env,'DELETE FROM class_memberships WHERE class_id=? AND id IN (SELECT value FROM json_each(?))',course.id,JSON.stringify([...new Set(removed)])));
  }
  for(const old of before.filter(n=>n.kind==='assignment'&&affected.some(a=>a.id===n.id&&a.kind===n.kind)))statements.push(...closureStatements(env,old.id,now));
  for(const n of nodes){
    const old=before.find(x=>x.id===n.id&&x.kind===n.kind);if(JSON.stringify(n)===JSON.stringify(old))continue;
    const fields=['publication_state','first_published_at','deleted_at','end_origin','start_origin'],values=fields.map(f=>n[f]??null);
    fields.push(n.kind==='assignment'?'schedule_starts_at':'starts_at',n.kind==='assignment'?'closes_at':'ends_at');values.push(n.starts_at,n.ends_at);
    if(n.kind==='class'){fields.push('schedule_timezone','submission_deadline_time','submission_settings_configured');values.push(n.schedule_timezone,n.submission_deadline_time,n.submission_settings_configured);}
    if(n.kind==='assignment'){
      if(body.action==='publish'&&selected.includes(n)&&n.replaces_assignment_id&&old.replacement_effective_at==null&&n.publication_state==='published'){
        statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_groups WHERE id=? AND revision=?)',[n.replacement_group_id,body.replacement_policies[n.id].expected_group_revision]),assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_active_heads WHERE id=?)',[n.replaces_assignment_id]));
        fields.push('replacement_policy');values.push(n.replacement_policy);
      }
      fields.push('due_at','grace_days','release_at');values.push(n.due_at,n.grace_days,n.publication_state==='published'?(n.starts_at??-1):null);
    }
    statements.push(st(env,`UPDATE ${tables[n.kind]} SET ${fields.map(f=>f+'=?').join(',')},lifecycle_revision=lifecycle_revision+1 WHERE id=?`,...values,n.id));
    if(n.kind==='assignment')statements.push(...closureStatements(env,n.id,now,body.action));
  }
  if(nodes.some(n=>JSON.stringify(n)!==JSON.stringify(before.find(old=>old.id===n.id&&old.kind===n.kind))))statements.push(st(env,'UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=?',course.id));
  statements.push(st(env,'DELETE FROM content_schedule_guards WHERE class_id=? AND token=?',course.id,guard),st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
  try{return response(await op.commit(statements,null,{sql:`SELECT json_object('ok',json('true'),'revision',x.lifecycle_revision,'hierarchy_revision',c.hierarchy_revision,'accepted_at',?) FROM ${tables[target.kind]} x JOIN classes c ON c.id=? WHERE x.id=?`,bindings:[now,course.id,target.id]}));}
  catch(error){
    if(error.code==='CONTENT_CHANGED'||String(error).includes('INVALID_SCHEDULE')){
      Object.assign(error,{code:'LIFECYCLE_CONFLICT',status:409,conflicting_ids:[...new Set([target.id,course.id,...affected.map(n=>n.id)])]});
    }
    throw error;
  }
}
