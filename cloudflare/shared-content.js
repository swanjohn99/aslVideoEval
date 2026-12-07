import {contentAccessEnvironment} from './content-access.js';
import {assignmentVisibility} from './content-availability.js';
import {sharedPlacementRoute} from './shared-content-placements.js';
import {validateLibraryDescription} from './library-description.js';
import {defaultAssessment,validateAssessment} from '../shared/classes-data/instructional-content.js';
const st=(env,sql,...args)=>(env.rawContentDB||env.DB).prepare(sql).bind(...args);
const first=(env,sql,...args)=>st(env,sql,...args).first();
const all=async(env,sql,...args)=>(await st(env,sql,...args).all()).results;
export class SharedContentError extends Error {constructor(message,status=400){super(message);this.status=status;this.code=status===409?'CONTENT_CHANGED':'INVALID_CONTENT';}}
const fail=(message,status=400)=>{throw new SharedContentError(message,status);};
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const id=()=>crypto.randomUUID();
const parse=value=>JSON.parse(value||'{}');
export const assignmentDefaults=()=>({extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,text_response_required:false,video_response_required:true,target:'',questions:[]});

function assessmentFromSettings(stored){
 if(stored?.assessment&&typeof stored.assessment==='object')return stored.assessment;
 const video=stored?.video_response_required!==false,text=Boolean(stored?.text_response_required);
 const response_mode=video&&text?'both':text?'written':'video';
 const timed=stored?.extra_time_seconds!==null&&stored?.extra_time_seconds!==undefined;
 return {
  type:'submission',
  response_mode,
  continuous_recording:Boolean(stored?.continuous_recording_only)&&response_mode!=='written',
  timed_recording:timed&&response_mode!=='written',
  time_limit_seconds:timed&&response_mode!=='written'?Math.max(1,Number(stored.extra_time_seconds)||1):null,
  max_attempts:Number.isInteger(stored?.max_attempts)&&stored.max_attempts>=1?stored.max_attempts:null
 };
}

function normalizeLibraryComments(raw){
 if(raw===undefined||raw===null)return [];
 if(!Array.isArray(raw)||raw.length>500)fail('Invalid library comments.');
 return raw.map(item=>{
  if(!item||typeof item!=='object'||Array.isArray(item))fail('Invalid library comment.');
  const commentId=typeof item.id==='string'&&item.id.trim()&&item.id.length<=128?item.id.trim():id();
  const body=typeof item.body==='string'?item.body.slice(0,5000):'';
  const asset_id=typeof item.asset_id==='string'&&item.asset_id.trim()&&item.asset_id.length<=128?item.asset_id.trim():null;
  const parent_comment_id=typeof item.parent_comment_id==='string'&&item.parent_comment_id.trim()&&item.parent_comment_id.length<=128?item.parent_comment_id.trim():null;
  const rawTs=item.timestamp!==undefined?item.timestamp:item.timestamp_seconds;
  const timestamp=rawTs===null||rawTs===undefined?null:(Number.isFinite(Number(rawTs))&&Number(rawTs)>=0?Number(rawTs):fail('Invalid comment timestamp.'));
  const comment_kind=['text','video','question'].includes(item.comment_kind)?item.comment_kind:(item.question?'question':asset_id?'video':'text');
  const status=item.status==='draft'?'draft':'published';
  let question=null;
  if(item.question&&typeof item.question==='object'&&!Array.isArray(item.question)){
   const q=item.question;
   const choices=Array.isArray(q.choices)?q.choices.map(c=>String(c||'').trim()).filter(Boolean).slice(0,12):[];
   const correct_choice=Number.isInteger(q.correct_choice)&&q.correct_choice>=0&&q.correct_choice<choices.length?q.correct_choice:null;
   question={prompt:String(q.prompt||body||'Question').trim().slice(0,2000),choices,correct_choice};
  }
  if(!body.trim()&&!asset_id&&!question)fail('Comment requires text, video, or a question.');
  return {
   id:commentId,body,asset_id,parent_comment_id,timestamp,comment_kind,status,
   ...(question?{question}:{}),
   author_id:typeof item.author_id==='string'?item.author_id.slice(0,128):null,
   author_name:typeof item.author_name==='string'?item.author_name.slice(0,200):'Teacher',
   created_at:Number.isFinite(Number(item.created_at))?Number(item.created_at):Date.now(),
   updated_at:Number.isFinite(Number(item.updated_at))?Number(item.updated_at):Date.now()
  };
 });
}

function sanitizeCommentsForStudent(comments,student){
 if(!student)return comments;
 return comments.filter(c=>c.status!=='draft').map(c=>{
  if(!c.question)return c;
  const {correct_choice,...rest}=c.question;
  return {...c,question:rest};
 });
}

// Shared SQL read projections are the resolver used by existing services during
// the coordinated reset rollout. Mutation targets remain physical tables.
export async function sharedContentEnvironment(env,user=null){
 if(env.sharedContent!==undefined)return user?contentAccessEnvironment(env,user):env;
 if(!env.DB)return {...env,sharedContent:false};
 const enabled=!!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='effective_assignments'").bind().first();
 if(!enabled)return {...env,sharedContent:false};
 const db=env.DB;
 const readSQL=sql=>sql.replace(/\b(FROM|JOIN)\s+(assignments|unit_lessons|teaching_library_entries|quiz_questions)\b/gi,(_m,op,table,offset)=>/\bDELETE\s*$/i.test(sql.slice(0,offset))?op+' '+table:op+' '+({quiz_questions:'effective_quiz_questions',assignments:'effective_assignments',unit_lessons:'effective_unit_lessons',teaching_library_entries:'effective_library_entries'}[table.toLowerCase()]));
 const result={...env,sharedContent:true,rawContentDB:db,DB:{prepare:sql=>db.prepare(readSQL(sql)),batch:statements=>db.batch(statements),exec:sql=>db.exec(sql)}};
 return user?contentAccessEnvironment(result,user):result;
}
export function assertContentStatement(env,predicate,args=[]){
 return st(env,'INSERT INTO content_transition_guards(token,valid) SELECT ?,CASE WHEN ('+predicate+') THEN 1 ELSE 0 END',id(),...args);
}
export function revisionFence(env,assignmentId,expected){
 if(typeof expected!=='string'||!expected)fail('Reload this assignment to get its current content revision.',409);
 return assertContentStatement(env,'EXISTS(SELECT 1 FROM effective_assignments WHERE id=? AND content_revision_id=?)',[assignmentId,expected]);
}
export async function contentBatch(env,statements){
 try{return await (env.rawContentDB||env.DB).batch([...statements,st(env,'DELETE FROM content_transition_guards')]);}
 catch(error){if(/content_transition_guards|CHECK constraint failed.*valid/i.test(String(error)))fail('Content changed. Reload and try again.',409);throw error;}
}
function projectAuthoredRevision(placement,destination,student,library,revisionId,row,questions){
 const assignmentContent=destination==='assignment'&&(library?.library_type||placement.reuse_library_type)!=='unit';
 const storedSettings=parse(row.assignment_settings_json);
 const comments=sanitizeCommentsForStudent(Array.isArray(storedSettings.comments)?storedSettings.comments:[],student);
 const content={title:row.title,description:parse(row.content_json),asset_id:row.video_asset_id,comments};
 if(destination==='assignment'){
  const {comments:_c,assessment:_a,...legacySettings}=assignmentContent?storedSettings:{};
  content.assessment=assignmentContent?assessmentFromSettings(storedSettings):defaultAssessment('submission');
  content.assignment={...assignmentDefaults(),...legacySettings,questions:questions.map(q=>({id:q.id,at_seconds:q.at_seconds,question_type:q.question_type,prompt:q.prompt,options:parse(q.options_json),...(student?{}:{correct_option:q.correct_option})}))};
 }
 return {content,content_revision_id:revisionId,reuse_mode:placement.library_id?'link':'copy',library_id:placement.library_id||placement.reuse_library_id||null,source:{mode:placement.library_id?'link':'copy',library_id:placement.library_id||placement.reuse_library_id||null,revision_id:revisionId},rich_text_document_id:row.rich_text_document_id,quiz_set_id:assignmentContent?row.quiz_set_id:null};
}
// Bounded set reads instead of one D1 operation per placement. JSON parameters
// avoid D1's bound-variable limit; chunks bound individual result sizes.
export async function resolveAuthoredRevisions(env,placements,destination='assignment',student=false,{libraryRows=null}={}){
 if(!placements.length)return [];
 const lookup=async(sql,ids)=>{
  const unique=[...new Set(ids.filter(Boolean))],result=[];
  for(let i=0;i<unique.length;i+=100)result.push(...await all(env,sql,JSON.stringify(unique.slice(i,i+100))));
  return result;
 };
 const libraries=new Map((libraryRows??await lookup('SELECT id,current_revision_id,library_type FROM teaching_library_entries WHERE id IN (SELECT value FROM json_each(?))',placements.map(p=>p.library_id))).map(r=>[r.id,r]));
 const selections=placements.map(p=>{
  const library=libraries.get(p.library_id);
  const revisionId=p.content_revision_id||(library?.current_revision_id||p.pinned_revision_id);
  if(!revisionId)fail('Authored content is unavailable. Reload and try again.',409);
  return {placement:p,library,revisionId,destination:typeof destination==='function'?destination(p):destination};
 });
 const revisions=new Map((await lookup('SELECT r.*,d.content_json FROM authored_revisions r JOIN rich_text_documents d ON d.id=r.rich_text_document_id WHERE r.id IN (SELECT value FROM json_each(?))',selections.map(p=>p.revisionId))).map(r=>[r.id,r]));
 for(const p of selections)if(!revisions.has(p.revisionId))fail('Authored revision not found.',409);
 const quizIds=selections.filter(p=>p.destination==='assignment'&&(p.library?.library_type||p.placement.reuse_library_type)!=='unit').map(p=>revisions.get(p.revisionId).quiz_set_id);
 const questionsByQuiz=new Map();
 for(const q of await lookup('SELECT * FROM quiz_questions WHERE quiz_set_id IN (SELECT value FROM json_each(?)) ORDER BY position,id',quizIds)){
  if(!questionsByQuiz.has(q.quiz_set_id))questionsByQuiz.set(q.quiz_set_id,[]);
  questionsByQuiz.get(q.quiz_set_id).push(q);
 }
 return selections.map(({placement,library,revisionId,destination})=>{
  const row=revisions.get(revisionId);
  const questions=destination==='assignment'&&(library?.library_type||placement.reuse_library_type)!=='unit'?(questionsByQuiz.get(row.quiz_set_id)||[]):[];
  return projectAuthoredRevision(placement,destination,student,library,revisionId,row,questions);
 });
}
// Listing callers already have the owner-scoped library heads. Reuse those
// rows and resolve mixed lesson/assignment destinations in a single bulk pass.
export async function resolveLibraryEntries(env,entries){
 const placements=entries.map(entry=>({library_id:entry.id,library_type:entry.library_type}));
 const resolved=await resolveAuthoredRevisions(env,placements,p=>p.library_type==='assignment'?'assignment':'lesson',false,{libraryRows:entries});
 return entries.map((entry,i)=>{
  const result=resolved[i];
  return {...entry,...result,title:result.content.title,description:result.content.description,asset_id:result.content.asset_id,comments:result.content.comments||[],assessment:result.content.assessment||null,assignment:result.content.assignment||{},tags:parse(entry.tags_json)};
 });
}
export async function resolveAuthoredRevision(env,placement,destination='assignment',student=false){
 const library=placement.library_id?await first(env,'SELECT current_revision_id,library_type FROM teaching_library_entries WHERE id=?',placement.library_id):null;
 const revisionId=placement.content_revision_id||(library?.current_revision_id||placement.pinned_revision_id);
 const assignmentContent=destination==='assignment'&&(library?.library_type||placement.reuse_library_type)!=='unit';
 if(!revisionId)fail('Authored content is unavailable. Reload and try again.',409);
 const row=await first(env,'SELECT r.*,d.content_json FROM authored_revisions r JOIN rich_text_documents d ON d.id=r.rich_text_document_id WHERE r.id=?',revisionId);
 if(!row)fail('Authored revision not found.',409);
 const questions=assignmentContent&&row.quiz_set_id?await all(env,'SELECT * FROM quiz_questions WHERE quiz_set_id=? ORDER BY position,id',row.quiz_set_id):[];
 return projectAuthoredRevision(placement,destination,student,library,revisionId,row,questions);
}
function requiredText(value,max=200){if(typeof value!=='string'||!value.trim()||value.length>max)fail('A required field is missing or too long.');return value.trim();}
function definition(value,assessmentInput){
 const data=assignmentDefaults();
 if(value!==undefined&&(value===null||typeof value!=='object'||Array.isArray(value)))fail('Invalid assignment settings.');
 for(const key of Object.keys(data))if(value&&Object.hasOwn(value,key))data[key]=value[key];
 let assessment=null;
 if(assessmentInput!==undefined&&assessmentInput!==null){
  try{assessment=validateAssessment(assessmentInput);}
  catch(error){fail(error.message);}
  if(assessment.type==='submission'){
   data.video_response_required=assessment.response_mode!=='written';
   data.text_response_required=assessment.response_mode!=='video';
   data.continuous_recording_only=Boolean(assessment.continuous_recording);
   data.extra_time_seconds=assessment.timed_recording?assessment.time_limit_seconds:null;
   data.max_attempts=assessment.max_attempts??1;
  }
 }
 if(typeof data.target!=='string'||data.target.length>10000)fail('Invalid assignment target.');
 if(data.extra_time_seconds!==null&&(!Number.isInteger(data.extra_time_seconds)||data.extra_time_seconds<0||data.extra_time_seconds>3600))fail('Extra time must be from 0 to 3600 seconds.');
 if(!Number.isInteger(data.max_attempts)||data.max_attempts<1||data.max_attempts>100)fail('Attempts must be from 1 to 100.');
 for(const key of ['continuous_recording_only','text_response_required','video_response_required'])if(![true,false,0,1].includes(data[key]))fail('Invalid response option.');
 if(!Array.isArray(data.questions)||data.questions.length>200)fail('Invalid quiz questions.');
 data.questions=data.questions.map(q=>{
  if(!q||!['multiple_choice','open_ended'].includes(q.question_type)||!Number.isFinite(q.at_seconds)||q.at_seconds<0)fail('Invalid quiz question.');
  if(q.question_type==='multiple_choice'&&!Array.isArray(q.options))fail('Invalid quiz choices.');
  const options=q.question_type==='multiple_choice'?(q.options||[]).map(v=>requiredText(v,500)):[];
  if(q.question_type==='multiple_choice'&&(options.length<2||options.length>12||!Number.isInteger(q.correct_option)||q.correct_option<0||q.correct_option>=options.length))fail('Invalid quiz choices.');
  return {...q,id:id(),prompt:requiredText(q.prompt,2000),options,correct_option:q.question_type==='multiple_choice'?q.correct_option:null};
 });
 if(!data.video_response_required){data.continuous_recording_only=false;}
 data.assessment=assessment||assessmentFromSettings(data);
 return data;
}
export async function prepareAuthoredRevision(env,user,input,destination){
 if(!input||typeof input!=='object')fail('Content is required.');
 const title=requiredText(input.title),description=validateLibraryDescription(input.description||[],message=>new SharedContentError(message));
 const asset=input.asset_id??null;
 if(asset!==null&&(typeof asset!=='string'||!asset||asset.length>100))fail('Invalid video ID.');
 if(asset&&!await first(env,'SELECT 1 FROM assets WHERE id=? AND owner_id=? AND retention_deleted_at IS NULL AND archive_deleted_at IS NULL',asset,user.id))fail('Video unavailable to this teacher.',403);
 const comments=normalizeLibraryComments(input.comments);
 const assignment=destination==='assignment'?definition(input.assignment,input.assessment):null;
 if(assignment?.questions.length&&!asset)fail('A quiz requires a video.');
 const previousDocument=await first(env,'SELECT id FROM rich_text_documents WHERE owner_id=? AND content_json=? LIMIT 1',user.id,description.json);
 const revision=id(),document=previousDocument?.id||id(),quiz=assignment?.questions.length?id():null,stamp=Date.now();
 const statements=previousDocument?[]:[st(env,'INSERT INTO rich_text_documents(id,owner_id,content_json,created_at) VALUES(?,?,?,?)',document,user.id,description.json,stamp)];
 if(quiz){statements.push(st(env,'INSERT INTO quiz_sets(id,owner_id,created_at) VALUES(?,?,?)',quiz,user.id,stamp));assignment.questions.forEach((q,position)=>statements.push(st(env,'INSERT INTO quiz_questions(id,quiz_set_id,at_seconds,question_type,prompt,options_json,correct_option,position,created_at) VALUES(?,?,?,?,?,?,?,?,?)',q.id,quiz,q.at_seconds,q.question_type,q.prompt,JSON.stringify(q.options),q.correct_option,position,stamp)));}
 const {questions,...settings}=assignment||{};
 const storedSettings={...settings,...(comments.length?{comments}:{})};
 statements.push(st(env,'INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,video_asset_id,assignment_settings_json,quiz_set_id,created_at) VALUES(?,?,?,?,?,?,?,?)',revision,user.id,title,document,asset,JSON.stringify(storedSettings),quiz,stamp));
 return {revision,statements};
}
export async function preparePlacement(env,user,body,destination){
 if(!body.source){const result=await prepareAuthoredRevision(env,user,body.content,destination);return {...result,library:null,origin:null,originType:'assignment'};}
 const source=body.source;
 if(!['link','copy'].includes(source.mode))fail('Choose link or copy.');
 const library=await first(env,'SELECT * FROM teaching_library_entries WHERE id=? AND owner_id=?',source.library_id,user.id);
 if(!library||library.current_revision_id!==source.revision_id)fail('The Library source changed. Reload and select it again.',409);
 if((destination==='lesson'?'unit':'assignment')!==library.library_type)fail('Choose an entry from the matching Library.',400);
 return {origin:library.id,originType:library.library_type,revision:source.mode==='copy'?source.revision_id:null,library:source.mode==='link'?library.id:null,statements:[assertContentStatement(env,'EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=? AND owner_id=? AND current_revision_id=?)',[library.id,user.id,source.revision_id])]};
}
const touch=(env,user)=>st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id);
async function ownedUnit(env,user,unitId){const unit=await first(env,'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?',unitId,user.id);if(!unit)fail('Unit unavailable.',403);return unit;}
export async function sharedContentRoute(req,env,user,path){
 if(!env.sharedContent)return null;
 const placementResponse=await sharedPlacementRoute(req.clone(),env,user,path);if(placementResponse)return placementResponse;
 if(/^\/api\/units\/[^/]+\/lessons\/[^/]+$/.test(path)&&req.method==='PATCH')fail('Save lesson content through the unit revision-checked save.',409);
 const libraryRoute=/^\/api\/teaching-library(?:\/([^/]+)(?:\/(impact|edit-impact))?)?$/.exec(path);
 if(libraryRoute){
  const entryId=libraryRoute[1]?decodeURIComponent(libraryRoute[1]):null;
  const current=entryId?await first(env,'SELECT * FROM teaching_library_entries WHERE id=? AND owner_id=?',entryId,user.id):null;
  if(entryId&&!current)fail('Library entry unavailable.',404);
  const impact=()=>first(env,`SELECT
   (SELECT COUNT(*) FROM assignments a WHERE library_id=? AND EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||a.id)) AS pinned_assignments,
   (SELECT COUNT(*) FROM assignments a WHERE library_id=? AND NOT EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||a.id)) AS deleted_assignments,
   (SELECT COUNT(*) FROM unit_lessons WHERE library_id=?) AS deleted_lessons`,entryId,entryId,entryId);
  const editImpact=async()=>{
   const now=Date.now();
   const rows=current.library_type==='assignment'?await all(env,`SELECT a.id AS assignment_id,a.title AS assignment_title,a.unit_id,a.replacement_group_id,a.replacement_sequence,a.release_at,a.closes_at,a.schedule_starts_at,a.timing_revision,a.position,
    u.title AS unit_title,c.name AS class_name,
    EXISTS(SELECT 1 FROM assignments next WHERE next.replaces_assignment_id=a.id AND (next.release_at IS NULL OR next.replacement_effective_at>?)) AS pending
    FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
    WHERE a.library_id=? AND a.archived_at IS NULL AND c.archived_at IS NULL
    AND EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||a.id)
    AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=?
    AND MIN(COALESCE(a.closes_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>?
    ORDER BY c.name,u.title,a.id`,now,entryId,now,now):[];
   return {content_revision_id:current.current_revision_id,assignments:rows.map(({assignment_id,assignment_title,unit_id,unit_title,class_name})=>({assignment_id,assignment_title,unit_id,unit_title,class_name})),conflicts:rows.filter(row=>row.pending).map(row=>row.assignment_id),token:JSON.stringify([current.current_revision_id,rows.map(row=>[row.assignment_id,row.replacement_group_id,row.replacement_sequence,row.pending])])};
  };
  if(libraryRoute[2]==='edit-impact'&&req.method==='GET')return json(await editImpact());
  if(libraryRoute[2]==='impact'&&req.method==='GET')return json(await impact());
  if(req.method==='GET'){
   const entries=entryId?[current]:await all(env,'SELECT * FROM teaching_library_entries WHERE owner_id=? ORDER BY updated_at DESC,id',user.id);
   const resolved=(await resolveLibraryEntries(env,entries)).map(entry=>({...entry,revision:entry.content_revision_id,favorite:!!entry.favorite}));
   return json(entryId?resolved[0]:{entries:resolved});
  }
  if(req.method==='DELETE'){
   const statements=[assertContentStatement(env,'EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=? AND owner_id=? AND current_revision_id=?)',[entryId,user.id,current.current_revision_id]),
    st(env,`UPDATE assignments SET pinned_revision_id=?,reuse_library_id=library_id,library_id=NULL WHERE library_id=? AND EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||assignments.id)`,current.current_revision_id,entryId),
    st(env,'UPDATE units SET lessons_revision=lessons_revision+1 WHERE id IN (SELECT unit_id FROM unit_lessons WHERE library_id=?)',entryId),
    st(env,`DELETE FROM unit_content_order WHERE (item_kind='assignment' AND item_id IN (SELECT id FROM assignments WHERE library_id=?)) OR (item_kind='lesson' AND item_id IN (SELECT id FROM unit_lessons WHERE library_id=?))`,entryId,entryId),
    st(env,'DELETE FROM assignments WHERE library_id=? RETURNING id',entryId),st(env,'DELETE FROM unit_lessons WHERE library_id=? RETURNING id',entryId),st(env,'DELETE FROM teaching_library_entries WHERE id=? AND owner_id=?',entryId,user.id),touch(env,user)];
   const results=await contentBatch(env,statements);
   return json({ok:true,pinned_assignments:results[1].meta.changes,deleted_assignments:results[4].results.length,deleted_lessons:results[5].results.length});
  }
  if(!['POST','PATCH'].includes(req.method))fail('Unsupported Library action.',405);
  const body=await req.json(),content=body.content;
  if(current&&content&&(Object.hasOwn(body,'tags')||Object.hasOwn(body,'favorite')))fail('Save tags and favorites separately from authored content.');
  if(entryId&&!content){
   if(Object.keys(body).some(key=>!['tags','favorite'].includes(key)))fail('Send authored edits in content with content_revision_id.');
   const tags=body.tags===undefined?parse(current.tags_json):body.tags;
   if(!Array.isArray(tags)||tags.length>12||tags.some(t=>typeof t!=='string'||t.length>60))fail('Invalid tags.');
   if(body.favorite!==undefined&&typeof body.favorite!=='boolean')fail('Invalid favorite.');
   await contentBatch(env,[st(env,'UPDATE teaching_library_entries SET tags_json=COALESCE(?,tags_json),favorite=COALESCE(?,favorite),updated_at=? WHERE id=? AND owner_id=?',body.tags===undefined?null:JSON.stringify(tags),body.favorite===undefined?null:Number(body.favorite),Date.now(),entryId,user.id),touch(env,user)]);
   return json({ok:true,content_revision_id:current.current_revision_id});
  }
  const type=current?.library_type||body.library_type;
  if(!['unit','assignment'].includes(type))fail('Choose a Library type.');
  const libraryId=entryId||requiredText(body.id,100);
  if(!entryId&&await first(env,'SELECT 1 FROM teaching_library_entries WHERE id=? AND owner_id=?',libraryId,user.id))return json({id:libraryId,reused:true});
  const prepared=await prepareAuthoredRevision(env,user,content,type==='assignment'?'assignment':'lesson'),statements=[];
  if(current){
   if(body.content_revision_id!==current.current_revision_id)fail('The Library content changed. Reload and retry.',409);
   const effects=await editImpact();
   if(effects.conflicts.length)fail('Resolve pending assignment replacements before editing this Library entry.',409);
   if(effects.assignments.length&&body.edit_impact_token!==effects.token)fail('Assignment impact changed. Review affected units and try again.',409);
   statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=? AND owner_id=? AND current_revision_id=?)',[entryId,user.id,body.content_revision_id]));
   if(type==='assignment')statements.push(assertContentStatement(env,`(SELECT COUNT(*) FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
    WHERE a.library_id=? AND a.archived_at IS NULL AND c.archived_at IS NULL
    AND EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||a.id)
    AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(strftime('%s','now') AS INTEGER)*1000
    AND MIN(COALESCE(a.closes_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>CAST(strftime('%s','now') AS INTEGER)*1000)=?`,[entryId,effects.assignments.length]));
   // Students on a started placement keep the revision they began. Open
   // placements receive a released successor; closed placements stay pinned.
   statements.push(st(env,`UPDATE assignments SET pinned_revision_id=?,reuse_library_id=library_id,library_id=NULL WHERE library_id=? AND EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||assignments.id)`,current.current_revision_id,entryId));
   for(const affected of effects.assignments){
    const old=await first(env,'SELECT * FROM assignments WHERE id=?',affected.assignment_id),group=old.replacement_group_id||old.id,next=id(),now=Date.now();
    statements.push(assertContentStatement(env,"EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:'||?)",[old.id]),
     assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_active_heads WHERE id=?)',[old.id]),
     assertContentStatement(env,'NOT EXISTS(SELECT 1 FROM assignments WHERE replacement_group_id=? AND (release_at IS NULL OR replacement_effective_at>?))',[group,now]),
     st(env,'INSERT OR IGNORE INTO assignment_groups(id,unit_id) VALUES(?,?)',group,old.unit_id),
     st(env,'UPDATE assignments SET replacement_group_id=? WHERE id=?',group,old.id),
     st(env,`INSERT INTO assignments(id,unit_id,title,library_id,position,replacement_group_id,replacement_sequence,replaces_assignment_id,closes_at,schedule_starts_at,release_at,replacement_policy,replacement_effective_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,next,old.unit_id,content.title,entryId,old.position,group,old.replacement_sequence+1,old.id,old.closes_at,old.schedule_starts_at,old.release_at,'accept_existing',now),
     st(env,'UPDATE assignment_groups SET revision=revision+1 WHERE id=?',group));
   }
  }
  statements.push(...prepared.statements);
  if(current)statements.push(st(env,'UPDATE teaching_library_entries SET current_revision_id=?,updated_at=? WHERE id=? AND owner_id=?',prepared.revision,Date.now(),entryId,user.id));
  else {
   const tags=body.tags||[];if(!Array.isArray(tags)||tags.length>12||tags.some(t=>typeof t!=='string'||t.length>60))fail('Invalid tags.');
   if(body.favorite!==undefined&&typeof body.favorite!=='boolean')fail('Invalid favorite.');
   statements.push(st(env,'INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,tags_json,favorite,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',libraryId,user.id,type,prepared.revision,JSON.stringify(tags),Number(body.favorite||false),Date.now(),Date.now()));
  }
  statements.push(touch(env,user));await contentBatch(env,statements);
  return json({id:libraryId,...await resolveAuthoredRevision(env,{library_id:libraryId},type==='assignment'?'assignment':'lesson')},current?200:201);
 }
 const assignmentRoute=/^\/api\/assignments(?:\/([^/]+))?$/.exec(path);
 if(assignmentRoute&&['POST','PATCH','GET'].includes(req.method)){
  const assignmentId=assignmentRoute[1];if(!assignmentId&&req.method!=='POST')return null;
  const existing=assignmentId?await first(env,'SELECT a.*,c.owner_id,c.starts_at AS class_starts_at,u.starts_at AS unit_starts_at FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=? AND a.archived_at IS NULL',assignmentId):null;
  if(assignmentId){
   if(!existing)fail('Assignment unavailable.',403);
   if(existing.owner_id!==user.id){
    const access=req.method==='GET'&&await first(env,'SELECT 1 FROM class_memberships m JOIN units u ON u.class_id=m.class_id JOIN classes c ON c.id=u.class_id WHERE u.id=? AND m.user_id=? AND ? IS NOT NULL AND MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),?)<=?',existing.unit_id,user.id,existing.release_at,existing.release_at,Date.now());
    if(!access||!assignmentVisibility({starts_at:existing.class_starts_at},existing).visible)fail('Assignment unavailable.',403);
   }
  }
  if(req.method==='GET')return json({id:assignmentId,...await resolveAuthoredRevision(env,existing,'assignment',existing.owner_id!==user.id)});
  const body=await req.json();if(existing&&!body.content&&!body.source)fail('Send authored edits in content with content_revision_id.',409);
  if(existing?.library_id&&body.content)fail('Edit this linked assignment in the Assignment Library.',409);
  const unit=await ownedUnit(env,user,existing?.unit_id||body.unit_id);
  const creation=existing?null:requiredText(body.client_creation_id||body.client_request_id,100);
  const fingerprint=JSON.stringify({unit_id:unit.id,content:body.content,source:body.source});
  if(creation){const previous=await first(env,'SELECT * FROM assignment_creation_requests WHERE owner_id=? AND client_creation_id=?',user.id,creation);if(previous){if(previous.request_json!==fingerprint)fail('Creation ID already used for different content.',409);const row=await first(env,'SELECT * FROM assignments WHERE id=?',previous.assignment_id);return json({id:row.id,reused:true,...await resolveAuthoredRevision(env,row)});}}
  const prepared=await preparePlacement(env,user,body,'assignment'),nextId=existing?.id||id(),statements=[];
  if(existing)statements.push(revisionFence(env,existing.id,body.content_revision_id),assertContentStatement(env,'NOT EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key=?)',['assignment:'+existing.id]));
  statements.push(...prepared.statements);
  if(existing)statements.push(st(env,'UPDATE assignments SET library_id=?,pinned_revision_id=?,reuse_library_id=?,reuse_library_type=? WHERE id=?',prepared.library,prepared.revision,prepared.origin,prepared.originType,nextId));
  else statements.push(st(env,'INSERT INTO assignments(id,unit_id,title,library_id,pinned_revision_id,reuse_library_id,reuse_library_type,position) SELECT ?,?,?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM assignments WHERE unit_id=?',nextId,unit.id,body.content?.title||'Assignment',prepared.library,prepared.revision,prepared.origin,prepared.originType,unit.id),st(env,'INSERT INTO assignment_creation_requests(owner_id,client_creation_id,assignment_id,request_json) VALUES(?,?,?,?)',user.id,creation,nextId,fingerprint));
  statements.push(touch(env,user));
  try{await contentBatch(env,statements);}catch(error){
   if(!creation||!/assignment_creation_requests/i.test(String(error)))throw error;
   const previous=await first(env,'SELECT * FROM assignment_creation_requests WHERE owner_id=? AND client_creation_id=?',user.id,creation);
   if(!previous||previous.request_json!==fingerprint)fail('Creation ID already used for different content.',409);
   const row=await first(env,'SELECT * FROM assignments WHERE id=?',previous.assignment_id);
   return json({id:row.id,reused:true,...await resolveAuthoredRevision(env,row)});
  }
  const saved=await first(env,'SELECT * FROM assignments WHERE id=?',nextId);
  return json({id:nextId,...await resolveAuthoredRevision(env,saved)},existing?200:201);
 }
 return null;
}
