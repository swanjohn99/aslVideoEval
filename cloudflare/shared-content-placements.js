import {selectedTaskDefinition} from './assignment-replacements.js';
import {validateLibraryDescription} from './library-description.js';
import {SharedContentError,contentBatch,assertContentStatement,preparePlacement,prepareAuthoredRevision,resolveAuthoredRevision,resolveLibraryEntries} from './shared-content.js';
const st=(env,sql,...args)=>(env.rawContentDB||env.DB).prepare(sql).bind(...args);
const first=(env,sql,...args)=>st(env,sql,...args).first();
const all=async(env,sql,...args)=>(await st(env,sql,...args).all()).results;
const fail=(message,status=400)=>{throw new SharedContentError(message,status);};
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
const id=()=>crypto.randomUUID();
const touch=(env,user)=>st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id);
const ownedUnit=(env,user,unit)=>first(env,'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?',unit,user.id);
export async function sharedPlacementRoute(req,env,user,path){
 if(path==='/api/unit-library'&&req.method==='GET'){
  const entries=await all(env,'SELECT * FROM unit_library_entries WHERE owner_id=? ORDER BY updated_at DESC,id',user.id);
  // Load children in bounded sets, then resolve all distinct revision/quiz
  // IDs together, including children reused by more than one composition.
  const children=[];
  for(let i=0;i<entries.length;i+=100){
   children.push(...await all(env,'SELECT l.*,i.position,i.unit_entry_id FROM unit_library_items i JOIN teaching_library_entries l ON l.id=i.child_entry_id WHERE i.unit_entry_id IN (SELECT value FROM json_each(?)) AND l.owner_id=? ORDER BY i.unit_entry_id,i.position',JSON.stringify(entries.slice(i,i+100).map(entry=>entry.id)),user.id));
  }
  const grouped=new Map();
  for(const {unit_entry_id,...child} of await resolveLibraryEntries(env,children)){
   if(!grouped.has(unit_entry_id))grouped.set(unit_entry_id,[]);
   grouped.get(unit_entry_id).push(child);
  }
  return json({entries:entries.map(entry=>({...entry,tags:JSON.parse(entry.tags_json),items:grouped.get(entry.id)||[]}))});
 }
 const lessons=/^\/api\/units\/([^/]+)\/lessons$/.exec(path);
 if(lessons&&req.method==='POST'){
  const unit=await ownedUnit(env,user,decodeURIComponent(lessons[1]));if(!unit||unit.deleted_at!=null||unit.archived_at!=null)fail('Unit unavailable.',403);
  const body=await req.json(),lessonId=body.id,title=typeof body.title==='string'?body.title.trim():'';
  if(typeof lessonId!=='string'||!lessonId||lessonId.length>100||!title||title.length>200)fail('Enter a lesson name up to 200 characters.');
  const prior=await first(env,'SELECT id,unit_id,deleted_at,archived_at FROM unit_lessons WHERE id=?',lessonId);
  if(prior){if(prior.unit_id!==unit.id||prior.deleted_at!=null||prior.archived_at!=null)fail('Lesson unavailable.',409);return json({id:lessonId,idempotent:true});}
  const prepared=await prepareAuthoredRevision(env,user,{title,description:[],asset_id:null},'lesson'),stamp=Date.now();
  await contentBatch(env,[
   assertContentStatement(env,'EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=? AND u.deleted_at IS NULL AND c.deleted_at IS NULL) AND NOT EXISTS(SELECT 1 FROM unit_lessons WHERE id=?)',[unit.id,user.id,lessonId]),
   ...prepared.statements,
   st(env,"INSERT INTO unit_lessons(id,unit_id,base_title,pinned_revision_id,position,created_at,updated_at,publication_state) SELECT ?,?,?,?,COALESCE(MAX(position),-1)+1,?,?,'draft' FROM unit_lessons WHERE unit_id=?",lessonId,unit.id,title,prepared.revision,stamp,stamp,unit.id),
   st(env,'UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=?',unit.id),touch(env,user)
  ]);
  return json({id:lessonId},201);
 }
 if(lessons&&req.method==='PUT'){
  const unit=await ownedUnit(env,user,lessons[1]);if(!unit)fail('Unit unavailable.',403);
  const body=await req.json();if(!Array.isArray(body.lessons)||body.lessons.length>200)fail('Invalid lesson list.');
  if(!Number.isInteger(body.revision)||body.revision!==unit.lessons_revision)fail('Unit changed. Reopen the editor.',409);
  const existing=await all(env,'SELECT * FROM unit_lessons WHERE unit_id=? AND archived_at IS NULL',unit.id),byId=new Map(existing.map(l=>[l.id,l]));
  const statements=[assertContentStatement(env,'EXISTS(SELECT 1 FROM units WHERE id=? AND lessons_revision=?)',[unit.id,body.revision])],seen=new Set();
  for(const [position,input] of body.lessons.entries()){
   if(typeof input.id!=='string'||!input.id||input.id.length>100||seen.has(input.id))fail('Each lesson needs a unique ID.');seen.add(input.id);
   const previous=byId.get(input.id),elsewhere=await first(env,'SELECT id FROM unit_lessons WHERE id=? AND (unit_id<>? OR archived_at IS NOT NULL)',input.id,unit.id);if(elsewhere)fail('Lesson unavailable.',409);
   if(env.contentLifecycle&&previous?.deleted_at!=null)fail('Deleted lesson IDs cannot be reused.',409);
   if(previous&&!input.content&&!input.source){
    statements.push(st(env,'UPDATE unit_lessons SET position=?,comments_private=? WHERE id=? AND unit_id=?',position,Number(input.comments_private??previous.comments_private),input.id,unit.id));continue;
   }
   const pending=input.pending_job_id??null;
   if(pending!==null&&(typeof pending!=='string'||!pending||pending.length>120||input.source||input.content?.asset_id))fail('Invalid pending lesson video.');
   if(previous&&!input.source&&!input.content?.asset_id&&!pending&&!validateLibraryDescription(input.content?.description||[],message=>new SharedContentError(message)).hasContent){
    if(previous.publication_state==='published')fail('Change the lesson to draft before removing all content.',409);
    statements.push(assertContentStatement(env,"EXISTS(SELECT 1 FROM unit_lessons WHERE id=? AND publication_state='draft')",[input.id]));
   }
   if(previous)statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM effective_unit_lessons WHERE id=? AND content_revision_id=?)',[input.id,input.content_revision_id||'']));
   const prepared=await preparePlacement(env,user,input,'lesson');statements.push(...prepared.statements);
   if(previous)statements.push(st(env,'UPDATE unit_lessons SET library_id=?,pinned_revision_id=?,reuse_library_id=?,pending_job_id=?,committed_job_id=NULL,position=?,comments_private=?,updated_at=? WHERE id=?',prepared.library,prepared.revision,prepared.origin,pending,position,Number(input.comments_private??previous.comments_private),Date.now(),input.id));
   else statements.push(st(env,'INSERT INTO unit_lessons(id,unit_id,base_title,library_id,pinned_revision_id,reuse_library_id,pending_job_id,position,created_at,updated_at,comments_private) VALUES(?,?,?,?,?,?,?,?,?,?,?)',input.id,unit.id,input.content?.title||'Lesson',prepared.library,prepared.revision,prepared.origin,pending,position,Date.now(),Date.now(),Number(!!input.comments_private)));
  }
  if(env.contentLifecycle&&existing.some(previous=>previous.deleted_at==null&&!seen.has(previous.id)))fail('Use the lifecycle Delete action to remove lessons.',409);
  for(const previous of existing)if(!seen.has(previous.id)&&!env.contentLifecycle)statements.push(st(env,'DELETE FROM unit_lessons WHERE id=? AND unit_id=?',previous.id,unit.id));
  statements.push(st(env,'UPDATE units SET title=?,lessons_revision=lessons_revision+1 WHERE id=?',body.title||unit.title,unit.id),touch(env,user));await contentBatch(env,statements);
  const saved=await all(env,'SELECT * FROM unit_lessons WHERE unit_id=? AND archived_at IS NULL AND deleted_at IS NULL ORDER BY position,id',unit.id);
  return json({ok:true,revision:body.revision+1,lessons:await Promise.all(saved.map(async l=>({id:l.id,...await resolveAuthoredRevision(env,l,'lesson')})))});
 }
 // A queued local-first upload must advance the immutable authored revision,
 // rather than writing legacy media columns ignored by the effective view.
 const media=/^\/api\/units\/([^/]+)\/lessons\/([^/]+)\/media$/.exec(path);
 if(media&&req.method==='PATCH'){
  const unit=await ownedUnit(env,user,decodeURIComponent(media[1]));if(!unit)fail('Unit unavailable.',403);
  const lessonId=decodeURIComponent(media[2]),body=await req.json();
  const row=await first(env,'SELECT * FROM unit_lessons WHERE id=? AND unit_id=? AND hidden=0 AND archived_at IS NULL',lessonId,unit.id);
  if(!row||typeof body.job_id!=='string'||!body.job_id||typeof body.asset_id!=='string'||!body.asset_id)fail('This upload is no longer linked to the lesson.',409);
  const resolved=await resolveAuthoredRevision(env,row,'lesson');
  if(!row.pending_job_id&&row.committed_job_id===body.job_id&&resolved.content.asset_id===body.asset_id)
   return json({ok:true,asset_id:body.asset_id,already_synced:true,content_revision_id:resolved.content_revision_id});
  if(row.pending_job_id!==body.job_id||row.library_id)fail('This upload is no longer linked to the lesson.',409);
  const prepared=await prepareAuthoredRevision(env,user,{...resolved.content,asset_id:body.asset_id},'lesson');
  const statements=[assertContentStatement(env,'EXISTS(SELECT 1 FROM unit_lessons WHERE id=? AND unit_id=? AND pending_job_id=? AND pinned_revision_id=? AND archived_at IS NULL AND hidden=0)',[lessonId,unit.id,body.job_id,resolved.content_revision_id]),
   ...prepared.statements,
   st(env,'UPDATE unit_lessons SET pinned_revision_id=?,pending_job_id=NULL,committed_job_id=?,updated_at=? WHERE id=? AND unit_id=?',prepared.revision,body.job_id,Date.now(),lessonId,unit.id),
   st(env,'UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=?',unit.id),touch(env,user)];
  await contentBatch(env,statements);
  return json({ok:true,asset_id:body.asset_id,content_revision_id:prepared.revision});
 }
 const capture=/^\/api\/unit-library\/from-class\/([^/]+)$/.exec(path);
 if(capture&&req.method==='POST'){
  const body=await req.json(),unit=await ownedUnit(env,user,capture[1]);if(!unit)fail('Unit unavailable.',403);
  if(typeof body.id!=='string'||!body.id||body.id.length>100)fail('Library creation ID required.');
  const prior=await first(env,'SELECT * FROM unit_library_entries WHERE id=? AND owner_id=?',body.id,user.id);if(prior)return json({id:prior.id,revision:prior.revision,idempotent:true});
  const order=await all(env,'SELECT * FROM unit_content_order WHERE unit_id=? ORDER BY ordinal',unit.id),stamp=Date.now();
  const statements=[st(env,'INSERT INTO unit_library_entries(id,owner_id,title,tags_json,created_at,updated_at) VALUES(?,?,?,?,?,?)',body.id,user.id,body.title||unit.title,JSON.stringify(body.tags||[]),stamp,stamp)];
  let count=0;
  for(const item of order){
   const assignment=item.item_kind==='assignment';let row=await first(env,'SELECT * FROM '+(assignment?'assignments':'unit_lessons')+' WHERE id=? AND archived_at IS NULL'+(assignment?'':' AND hidden=0'),item.item_id);if(!row)continue;
   if(assignment){row=await selectedTaskDefinition(env,row);if(!row)continue;}
   const resolved=await resolveAuthoredRevision(env,row,assignment?'assignment':'lesson'),child=id();
   let revision=resolved.content_revision_id;
   if(assignment&&row.reuse_library_type==='unit'){
    // Seal the projected defaults when promoting a lesson-derived assignment
    // into an Assignment Library entry; keep its document and media shared.
    revision=id();const {questions,...settings}=resolved.content.assignment;
    statements.push(st(env,'INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,video_asset_id,assignment_settings_json,quiz_set_id,created_at) VALUES(?,?,?,?,?,?,NULL,?)',revision,user.id,resolved.content.title,resolved.rich_text_document_id,resolved.content.asset_id,JSON.stringify(settings),stamp));
   }
   statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM '+(assignment?'effective_assignments':'effective_unit_lessons')+' WHERE id=? AND content_revision_id=?)',[row.id,resolved.content_revision_id]),
    st(env,'INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,created_at,updated_at) VALUES(?,?,?,?,?,?)',child,user.id,assignment?'assignment':'unit',revision,stamp,stamp),
    st(env,'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)',id(),body.id,child,count++));
  }
  if(!count)fail('Unit has no reusable content.',409);
  statements.push(touch(env,user));await contentBatch(env,statements);return json({id:body.id,saved:count,reused:0,revision:1},201);
 }
 const insert=/^\/api\/unit-library\/([^/]+)\/insert$/.exec(path);
 if(insert&&req.method==='POST'){
  const body=await req.json(),composition=await first(env,'SELECT * FROM unit_library_entries WHERE id=? AND owner_id=?',insert[1],user.id);
  const unit=body.unit_id?await ownedUnit(env,user,body.unit_id):null;
  const course=body.class_id?await first(env,'SELECT * FROM classes WHERE id=? AND owner_id=?',body.class_id,user.id):null;
  if(!composition||(!unit&&!course))fail('Unit or Library unavailable.',404);
  const children=await all(env,'SELECT l.*,i.position FROM unit_library_items i JOIN teaching_library_entries l ON l.id=i.child_entry_id WHERE i.unit_entry_id=? AND l.owner_id=? ORDER BY i.position',composition.id,user.id);
  if(!children.length)fail('Unit Library has no content.',409);
  const statements=[assertContentStatement(env,'EXISTS(SELECT 1 FROM unit_library_entries WHERE id=? AND owner_id=? AND revision=?)',[composition.id,user.id,composition.revision])],unitId=unit?.id||id();
  if(!unit)statements.push(st(env,'INSERT INTO units(id,class_id,title,position) SELECT ?,?,?,COALESCE(MAX(position),-1)+1 FROM units WHERE class_id=?',unitId,course.id,composition.title,course.id));
  const next={assignment:unit?(await first(env,'SELECT COALESCE(MAX(position),-1)+1 AS n FROM assignments WHERE unit_id=?',unitId)).n:0,lesson:unit?(await first(env,'SELECT COALESCE(MAX(position),-1)+1 AS n FROM unit_lessons WHERE unit_id=?',unitId)).n:0};
  for(const child of children){
   statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=? AND current_revision_id=?)',[child.id,child.current_revision_id]));
   statements.push(placementInsert(env,child.library_type==='assignment'?'assignment':'lesson',id(),unitId,child.current_revision_id,child.id,next[child.library_type==='assignment'?'assignment':'lesson']++,0,child.library_type));
  }
  statements.push(st(env,'UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=?',unitId),touch(env,user));await contentBatch(env,statements);return json({inserted:children.length,unit_id:unitId});
 }
 const copy=/^\/api\/classes\/([^/]+)\/copy$/.exec(path);
 if(copy&&req.method==='POST'){
  const course=await first(env,'SELECT * FROM classes WHERE id=? AND owner_id=?',copy[1],user.id);if(!course)fail('Class unavailable.',404);
  const body=await req.json(),request=body.client_request_id;if(typeof request!=='string'||!request||request.length>100)fail('Copy request ID required.');
  const name=body.name||course.name+' copy';if(typeof name!=='string'||!name.trim()||name.length>200)fail('Invalid class name.');
  const fingerprint=JSON.stringify({source:course.id,name}),previous=await first(env,'SELECT * FROM class_copy_requests WHERE owner_id=? AND client_request_id=?',user.id,request);
  if(previous){if(previous.request_fingerprint!==fingerprint)fail('Copy ID already used.',409);return json({id:previous.result_class_id,reused:true});}
  const classId=id(),stamp=Date.now(),statements=[st(env,'INSERT INTO classes(id,name,owner_id,created_at,video_retention_days,schedule_timezone,submission_deadline_time,submission_settings_configured) VALUES(?,?,?,?,?,?,?,?)',classId,name,user.id,stamp,course.video_retention_days,course.schedule_timezone,course.submission_deadline_time,course.submission_settings_configured)];
  const units=await all(env,'SELECT * FROM units WHERE class_id=? ORDER BY position,id',course.id);
  for(const unit of units){
   const unitId=id();statements.push(st(env,'INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)',unitId,classId,unit.title,unit.position));
   const order=await all(env,'SELECT * FROM unit_content_order WHERE unit_id=? ORDER BY ordinal',unit.id);
   for(const item of order){
    const assignment=item.item_kind==='assignment',table=assignment?'assignments':'unit_lessons';
    let row=await first(env,'SELECT * FROM '+table+' WHERE id=? AND archived_at IS NULL'+(assignment?'':' AND hidden=0'),item.item_id);if(!row)continue;
    if(assignment){row=await selectedTaskDefinition(env,row);if(!row)continue;}
    const resolved=await resolveAuthoredRevision(env,row,assignment?'assignment':'lesson');
    statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM '+(assignment?'effective_assignments':'effective_unit_lessons')+' WHERE id=? AND content_revision_id=?)',[row.id,resolved.content_revision_id]),placementInsert(env,item.item_kind,id(),unitId,resolved.content_revision_id,row.library_id||row.reuse_library_id||null,row.position,row.comments_private||0,row.reuse_library_type||'assignment'));
   }
  }
  statements.push(st(env,'INSERT INTO class_copy_requests(owner_id,client_request_id,source_class_id,request_fingerprint,result_class_id,created_at) VALUES(?,?,?,?,?,?)',user.id,request,course.id,fingerprint,classId,stamp),touch(env,user));await contentBatch(env,statements);return json({id:classId},201);
 }
 return null;
}
function placementInsert(env,kind,placementId,unitId,revision,origin,position,privateComments=0,originType='assignment'){
 return kind==='assignment'?st(env,'INSERT INTO assignments(id,unit_id,title,pinned_revision_id,reuse_library_id,reuse_library_type,position) VALUES(?,?,\'Assignment\',?,?,?,?)',placementId,unitId,revision,origin,originType,position)
 :st(env,'INSERT INTO unit_lessons(id,unit_id,base_title,pinned_revision_id,reuse_library_id,position,created_at,updated_at,comments_private) VALUES(?,?,\'Lesson\',?,?,?,?,?,?)',placementId,unitId,revision,origin,position,Date.now(),Date.now(),privateComments);
}
