import {sharedContentEnvironment,resolveAuthoredRevision} from './shared-content.js';
import {validAttachmentNode} from '../web/rich-text-attachment.js';
import {scheduleTimestamp} from '../web/schedule-dates.js';
// Unit lessons are metadata references. No unit/library operation copies R2 objects.
// A null override inherits; [] and video_mode='remove' deliberately suppress content.
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const rows=async statement=>(await statement.all()).results;
const prepare=(env,sql,...values)=>env.DB.prepare(sql).bind(...values);
const fail=(message,status=400)=>{const error=new Error(message);error.status=status;throw error;};
const parse=value=>{try{return JSON.parse(value||'[]');}catch{return [];}};
const title=value=>{
  if(typeof value!=='string'||!value.trim()||value.length>200)fail('Each lesson needs a title (up to 200 characters).');
  return value.trim();
};
export function validateLessonDescription(value){
  if(!Array.isArray(value)||JSON.stringify(value).length>300000)fail('Invalid or oversized lesson description.');
  let count=0,images=0,hasContent=false;
  const allowed=new Set(['p','strong','em','u','ul','ol','li']);
  const visit=(nodes,depth=0)=>{
    if(depth>12)fail('Description nesting is too deep.');
    for(const node of nodes){
      if(++count>3000||!node||typeof node!=='object'||Array.isArray(node))fail('Invalid description node.');
      if(node.type==='text'){
        if(typeof node.text!=='string'||node.text.length>10000)fail('Invalid description text.');
        if(node.text.trim())hasContent=true;
      }else if(node.type==='img'){
        if(++images>6||typeof node.src!=='string'||node.src.length>100000||
          !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(node.src))fail('Use up to six small inline JPEG images.');
        hasContent=true;
      } else if(node.type==='attachment') {
        if(!validAttachmentNode(node))fail('Invalid attachment reference.');
        hasContent=true;
      }else if(node.type==='br'){
        if(node.children!==undefined)fail('Invalid line break.');
      }else if(allowed.has(node.type)){
        if(!Array.isArray(node.children))fail('Invalid formatted description.');
        visit(node.children,depth+1);
      }else fail('Unsupported description formatting.');
    }
  };
  visit(value);
  return {json:JSON.stringify(value),hasContent};
}
function present(record,source){
  const inheritedTitle=source?.title||record.base_title;
  const inheritedDescription=source?.description_json||record.base_description_json;
  const inheritedAsset=source?.asset_id||record.base_asset_id;
  const video=record.video_mode==='remove'?null:
    record.video_mode==='replace'?record.asset_override_id:inheritedAsset;
  const description=record.description_override_json===null
    ?parse(inheritedDescription):parse(record.description_override_json);
  return {
    id:record.id,source_library_id:record.source_library_id,
    source_title:source?.title||null,source_description:source?parse(source.description_json):null,
    source_asset_id:source?.asset_id||null,
    source_feedback_id:record.source_feedback_id,base_title:record.base_title,
    base_description:parse(record.base_description_json),base_asset_id:record.base_asset_id,
    title_override:record.title_override,description_override:record.description_override_json===null
      ?null:parse(record.description_override_json),
    video_mode:record.video_mode,asset_override_id:record.asset_override_id,
    pending_job_id:record.pending_job_id,position:record.position,starts_at:record.starts_at||null,
    comments_private:!!record.comments_private,
    title:record.title_override ?? inheritedTitle,description,
    asset_id:video,has_video:!!(video||record.pending_job_id)
  };
}
async function ownerUnit(env,user,id,write){
  const unit=await prepare(env,`SELECT u.*,c.owner_id,c.starts_at AS class_starts_at,c.ends_at AS class_ends_at,c.schedule_timezone,c.submission_settings_configured,c.timing_revision AS class_timing_revision FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=?`,id).first();
  if(!unit)fail('Unit not found.',404);
  if(unit.owner_id!==user.id&&(write||!(await prepare(env,
    'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?',unit.class_id,user.id).first())))
    fail('This unit is unavailable.',403);
  return unit;
}
async function listUnitLessons(env,unit){
  const persisted=await rows(prepare(env,'SELECT * FROM unit_lessons WHERE unit_id=? AND archived_at IS NULL ORDER BY position,id',unit.id));
  const libraryIds=[...new Set(persisted.map(item=>item.source_library_id).filter(Boolean))];
  const sources=new Map();
  for(const id of libraryIds){
    const entry=await prepare(env,'SELECT * FROM teaching_library_entries WHERE id=? AND owner_id=?',id,unit.owner_id).first();
    if(entry)sources.set(id,entry);
  }
  const items=await Promise.all(persisted.filter(item=>!item.hidden).map(async item=>({...present(item,sources.get(item.source_library_id)),...(env.sharedContent?await resolveAuthoredRevision(env,item,'lesson'): {})})));
  if(env.sharedContent)return {items,feedback:[],persisted};
  // Existing unit discussion videos predate Lesson Entities. Project them into
  // the editor once, without moving/duplicating their underlying media.
  const existingFeedback=new Set(persisted.map(item=>item.source_feedback_id).filter(Boolean));
  const feedback=await rows(prepare(env,`SELECT f.id,f.title,f.asset_id
    FROM unit_feedback_videos f WHERE f.unit_id=? AND f.archived_at IS NULL ORDER BY f.created_at,f.id`,unit.id));
  for(const post of feedback){
    if(existingFeedback.has(post.id))continue;
    items.push(present({id:'legacy:'+post.id,source_feedback_id:post.id,source_library_id:null,
      base_title:post.title||'Unit video',base_description_json:'[]',base_asset_id:post.asset_id,
      title_override:null,description_override_json:null,video_mode:'inherit',
      asset_override_id:null,pending_job_id:null,position:items.length},null));
  }
  return {items,feedback,persisted};
}
async function verifiedAsset(env,user,assetId){
  if(!assetId)return null;
  if(typeof assetId!=='string'||assetId.length>100)fail('Invalid video reference.');
  const asset=await prepare(env,'SELECT id FROM assets WHERE id=? AND owner_id=?',assetId,user.id).first();
  if(!asset)fail('Video is not available to this teacher.',403);
  return asset.id;
}
export async function unitLessonsRoute(req,env,user,path){
  env=await sharedContentEnvironment(env,user);
  const route=/^\/api\/units\/([^/]+)\/lessons(?:\/([^/]+)(?:\/(media|schedule))?)?$/.exec(path);
  if(!route)return null;
  try{
    if(env.contentLifecycle&&route[3]==='schedule')fail('Use the shared content lifecycle Schedule action.',426);
    const unit=await ownerUnit(env,user,decodeURIComponent(route[1]),req.method!=='GET');
    if(req.method==='GET'&&!route[2]){
      const {items:allItems}=await listUnitLessons(env,unit);
      const gate=Math.max(...[unit.class_starts_at,unit.starts_at].filter(Number.isFinite),0);
      const items=unit.owner_id===user.id||env.contentLifecycle?allItems:allItems.filter(item=>{
        const start=Math.max(gate,Number(item.starts_at)||0);
        return !start||Date.now()>=start;
      });
      return json({unit:{id:unit.id,title:unit.title,revision:unit.lessons_revision||0},
        lessons:items});
    }
    if(req.method==='PATCH'&&route[2]&&route[3]==='schedule'){
      const id=decodeURIComponent(route[2]),body=await req.json();
      if(body.starts_at!=null&&!unit.submission_settings_configured)fail('Set the class timezone and submission deadline time before scheduling.',409);
      let start;try{start=scheduleTimestamp(body.starts_at,unit.schedule_timezone);}catch(error){fail(error.message);}
      const parent=Math.max(Number(unit.class_starts_at)||0,Number(unit.starts_at)||0);
      if(start!==null&&(!Number.isSafeInteger(start)||start<parent||(unit.class_ends_at!=null&&start>=unit.class_ends_at)))fail('Choose a start date within the parent schedule.',409);
      const result=await env.DB.batch([
        prepare(env,'UPDATE unit_lessons SET starts_at=? WHERE id=? AND unit_id=? AND hidden=0 AND archived_at IS NULL AND EXISTS(SELECT 1 FROM classes c WHERE c.id=? AND c.timing_revision=?)',start,id,unit.id,unit.class_id,unit.class_timing_revision),
        prepare(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)
      ]);
      if(!result[0]?.meta?.changes)fail('Lesson not found.',404);
      return json({ok:true});
    }
    if(req.method==='PATCH'&&route[2]&&route[3]!=='media'){
      const id=decodeURIComponent(route[2]),body=await req.json();
      if(typeof body.title!=='string'||!body.title.trim()||body.title.trim().length>200)fail('Enter a lesson name up to 200 characters.');
      if(Number(body.revision)!==Number(unit.lessons_revision||0))fail('This unit changed in another window. Reopen the editor before saving.',409);
      const nextRevision=Number(unit.lessons_revision||0)+1,now=Date.now();
      const updated=await env.DB.batch([
        prepare(env,`UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=? AND lessons_revision=?
          AND EXISTS(SELECT 1 FROM unit_lessons WHERE id=? AND unit_id=? AND hidden=0 AND archived_at IS NULL)`,unit.id,Number(body.revision),id,unit.id),
        prepare(env,`UPDATE unit_lessons SET title_override=?,updated_at=? WHERE id=? AND unit_id=? AND hidden=0 AND archived_at IS NULL
          AND EXISTS(SELECT 1 FROM units WHERE id=? AND lessons_revision=?)`,body.title.trim(),now,id,unit.id,unit.id,nextRevision),
        prepare(env,`UPDATE workspace_states SET revision=revision+1 WHERE user_id=?
          AND EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id
            WHERE l.id=? AND l.unit_id=? AND l.hidden=0 AND l.archived_at IS NULL AND u.lessons_revision=?)`,
          user.id,id,unit.id,nextRevision)
      ]);
      if(!updated[0]?.meta?.changes||!updated[1]?.meta?.changes)fail('This lesson changed or is no longer available. Refresh and try again.',409);
      return json({ok:true,revision:nextRevision});
    }
    if(req.method==='PATCH'&&route[2]&&route[3]==='media'){
      const id=decodeURIComponent(route[2]),body=await req.json();
      const row=await prepare(env,'SELECT * FROM unit_lessons WHERE id=? AND unit_id=? AND hidden=0 AND archived_at IS NULL',id,unit.id).first();
      // A committed upload may be retried after recovery. A superseded job
      // must never overwrite a newer asset or an unlinked lesson.
      if(row&&!row.pending_job_id&&row.committed_job_id===body.job_id){
        const asset=row.video_mode==='replace'?row.asset_override_id:row.base_asset_id;
        if(asset&&asset===body.asset_id)
          return json({ok:true,asset_id:asset,already_synced:true});
      }
      if(!row||!row.pending_job_id||row.pending_job_id!==body.job_id)
        fail('This upload is no longer linked to the lesson.',409);
      const assetId=await verifiedAsset(env,user,body.asset_id);
      if(!assetId)fail('A synchronized video is required.');
      if(row.video_mode==='remove')fail('Video was removed from this lesson.',409);
      const updated=await prepare(env,`UPDATE unit_lessons SET
        base_asset_id=CASE WHEN video_mode='inherit' THEN ? ELSE base_asset_id END,
        asset_override_id=CASE WHEN video_mode='replace' THEN ? ELSE asset_override_id END,
        pending_job_id=NULL,committed_job_id=?,updated_at=?
        WHERE id=? AND unit_id=? AND pending_job_id=?`,
        assetId,assetId,body.job_id,Date.now(),id,unit.id,body.job_id).run();
      if(!updated.meta?.changes)
        fail('This upload was superseded before it could be linked.',409);
      await prepare(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id).run();
      return json({ok:true,asset_id:assetId});
    }
    if(req.method!=='PUT'||route[2])fail('Unsupported lesson operation.',405);
    const body=await req.json();
    if(!Array.isArray(body.lessons)||body.lessons.length>100)
      fail('A unit can have up to 100 lessons.');
    if(Number(body.revision)!==Number(unit.lessons_revision||0))
      fail('This unit changed in another window. Reopen the editor before saving.',409);
    const unitTitle=unit.title;
    const {feedback,persisted}=await listUnitLessons(env,unit);
    const old=new Map(persisted.map(item=>[item.id,item]));
    const feedbackById=new Map(feedback.map(item=>[item.id,item]));
    const seen=new Set(),keptFeedback=new Set(),now=Date.now(),statements=[];
    // Protect all writes in this D1 transaction using the successful revision
    // CAS token. A concurrent editor cannot overwrite a newer Unit Save.
    const token=crypto.randomUUID();
    const winner='EXISTS (SELECT 1 FROM units WHERE id=? AND lesson_save_token=?)';
    for(const [index,input] of body.lessons.entries()){
      if(!input||typeof input!=='object')fail('Invalid lesson.');
      const id=input.id;
      if(typeof id!=='string'||id.length>100||!id.trim()||seen.has(id))
        fail('Each lesson needs a unique identifier.');
      seen.add(id);
      const previous=old.get(id);
      const external=await prepare(env,'SELECT unit_id,archived_at FROM unit_lessons WHERE id=?',id).first();
      if(external?.archived_at)fail('This lesson is archived.',409);
      if(external&&external.unit_id!==unit.id)fail('A lesson belongs to another unit.',409);
      const sourceId=previous?.source_library_id||input.source_library_id||null;
      if(sourceId||input.source_feedback_id||previous?.source_feedback_id)
        fail('Lessons in units must be created directly.',400);
      if(sourceId&&(typeof sourceId!=='string'||sourceId.length>100))fail('Invalid Library reference.');
      if(previous&&input.source_library_id&&input.source_library_id!==previous.source_library_id)
        fail('A saved lesson cannot change its source.',409);
      const library=sourceId?await prepare(env,
        'SELECT * FROM teaching_library_entries WHERE id=? AND owner_id=?',sourceId,user.id).first():null;
      const feedbackId=previous?.source_feedback_id||input.source_feedback_id||null;
      const legacy=feedbackId?feedbackById.get(feedbackId):null;
      if(feedbackId&&!legacy)fail('This previously attached video is no longer available.',409);
      if(feedbackId)keptFeedback.add(feedbackId);
      const pending=typeof input.pending_job_id==='string'&&input.pending_job_id.length<=120
        ?input.pending_job_id:null;
      if(sourceId&&!library&&!previous&&!pending)
        fail('The chosen Library entry is unavailable.',409);
      const sourceDescription=library?validateLessonDescription(parse(library.description_json)).json:'[]';
      const baseDescription=previous?.base_description_json||(
        library?sourceDescription:validateLessonDescription(input.base_description||[]).json);
      const baseTitle=previous?.base_title||library?.title||legacy?.title||title(input.base_title||input.title_override||'Untitled lesson');
      const baseAsset=previous?.base_asset_id||library?.asset_id||legacy?.asset_id||null;
      const overrideTitle=input.title_override===null||input.title_override===undefined?null:title(input.title_override);
      const overrideDescription=input.description_override===null||input.description_override===undefined
        ?null:validateLessonDescription(input.description_override).json;
      const mode=['inherit','replace','remove'].includes(input.video_mode)?input.video_mode:'inherit';
      if(mode==='remove'&&pending)fail('A removed video cannot retain a pending upload.');
      const overrideAsset=mode==='replace'?await verifiedAsset(env,user,input.asset_override_id||null):null;
      const inherited=library?.asset_id||baseAsset;
      const effectiveVideo=mode==='remove'?null:mode==='replace'?overrideAsset:inherited;
      const effectiveDescription=overrideDescription===null
        ?validateLessonDescription(parse(library?.description_json||baseDescription))
        :validateLessonDescription(parse(overrideDescription));
      if(previous?.publication_state==='published'&&!effectiveDescription.hasContent&&!effectiveVideo&&!pending)
        fail('Change the lesson to draft before removing all content.',409);
      // Scheduling is exclusively handled by the shared date-only schedule route.
      const lessonStart=previous?.starts_at??null;
      if(input.starts_at!==undefined)fail('Use the lesson schedule control to change availability.');
      if(input.comments_private!==undefined && typeof input.comments_private!=='boolean')
        fail('Make comments private must be a boolean.');
      const commentsPrivate=input.comments_private===undefined?Number(previous?.comments_private||0):Number(input.comments_private);
      const fields=[id,unit.id,sourceId,feedbackId,baseTitle,baseDescription,baseAsset,
        overrideTitle,overrideDescription,mode,overrideAsset,pending,index,0,now,now,lessonStart,commentsPrivate];
      statements.push(prepare(env,`INSERT INTO unit_lessons
        (id,unit_id,source_library_id,source_feedback_id,base_title,base_description_json,
        base_asset_id,title_override,description_override_json,video_mode,asset_override_id,
        pending_job_id,position,hidden,created_at,updated_at,starts_at,comments_private)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${winner}
        ON CONFLICT(id) DO UPDATE SET
        title_override=excluded.title_override,description_override_json=excluded.description_override_json,
        video_mode=excluded.video_mode,asset_override_id=excluded.asset_override_id,
        pending_job_id=excluded.pending_job_id,position=excluded.position,hidden=0,updated_at=excluded.updated_at,
        comments_private=excluded.comments_private`,
        ...fields,unit.id,token));
    }
    for(const item of persisted){
      if(seen.has(item.id))continue;
      if(env.contentLifecycle&&item.deleted_at==null)fail('Use the lifecycle Delete action to remove lessons.',409);
      if(env.contentLifecycle)continue;
      if(item.source_feedback_id)
        statements.push(prepare(env,`UPDATE unit_lessons SET hidden=1,pending_job_id=NULL
          WHERE id=? AND unit_id=? AND ${winner}`,item.id,unit.id,unit.id,token));
      else statements.push(prepare(env,`DELETE FROM unit_lessons
        WHERE id=? AND unit_id=? AND ${winner}`,item.id,unit.id,unit.id,token));
    }
    for(const video of feedback){
      if(keptFeedback.has(video.id)||persisted.some(item=>item.source_feedback_id===video.id))continue;
      statements.push(prepare(env,`INSERT INTO unit_lessons(id,unit_id,source_feedback_id,base_title,
        base_description_json,base_asset_id,position,hidden,created_at,updated_at)
        SELECT ?,?,?,?,'[]',?,0,1,?,? WHERE ${winner}`,
        'legacy:'+video.id,unit.id,video.id,video.title||'Unit video',video.asset_id,now,now,unit.id,token));
    }
    statements.unshift(prepare(env,`UPDATE units
      SET title=?,lessons_revision=lessons_revision+1,lesson_save_token=?
      WHERE id=? AND lessons_revision=?`,
      unitTitle,token,unit.id,Number(body.revision)));
    statements.push(prepare(env,`UPDATE workspace_states SET revision=revision+1
      WHERE user_id=? AND ${winner}`,user.id,unit.id,token));
    const results=await env.DB.batch(statements);
    if(!results[0]?.meta?.changes)
      fail('This unit changed in another window. Reopen the editor before saving.',409);
    return json({ok:true,revision:Number(unit.lessons_revision||0)+1});
  }catch(error){
    return json({error:{message:error.message||'Could not save unit lessons.'}},error.status||500);
  }
}


// Project Unit Lesson Entities into the same workspace collection as older
// unit discussion videos. The same media reference can serve many lessons.
const effectiveAssetSQL=`CASE
  WHEN l.video_mode='remove' THEN NULL
  WHEN l.video_mode='replace' THEN l.asset_override_id
  ELSE COALESCE(t.asset_id,l.base_asset_id)
END`;
export async function unitLessonWorkspace(env,user,view){
  env=await sharedContentEnvironment(env,user);
  const permission=view==='teaching'?'c.owner_id=?'
    :'EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)';
  const list=await rows(prepare(env,`SELECT
    l.*,u.class_id,u.title AS unit_title,c.name AS course_name,
    t.title AS library_title,t.description_json AS library_description_json,t.asset_id AS library_asset_id,
    f.asset_id AS feedback_asset_id,
    a.filename,a.mime,a.size,a.metadata_json,
    ${effectiveAssetSQL} AS effective_asset_id
    FROM unit_lessons l
    JOIN units u ON u.id=l.unit_id
    JOIN classes c ON c.id=u.class_id
    LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=c.owner_id
    LEFT JOIN unit_feedback_videos f ON f.id=l.source_feedback_id
    LEFT JOIN assets a ON a.id=${effectiveAssetSQL}
    WHERE l.hidden=0 AND l.archived_at IS NULL AND ${permission}
    ${view==='participating'&&!env.contentLifecycle?'AND (MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),COALESCE(l.starts_at,0))=0 OR MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),COALESCE(l.starts_at,0))<=?)':''}
    ORDER BY u.position,l.position,l.id`,user.id,...(view==='participating'&&!env.contentLifecycle?[Date.now()]:[])));
  return Promise.all(list.map(async row=>{
    const title=row.title_override??row.library_title??row.base_title;
    const description=parse(row.description_override_json??row.library_description_json??row.base_description_json);
    const assetId=row.effective_asset_id||null;
    const details=assetId?parse(row.metadata_json):{};
    return {
      ...(env.sharedContent?await resolveAuthoredRevision(env,row,'lesson'):{}),
      id:row.id,unit_id:row.unit_id,class_id:row.class_id,
      unit_title:row.unit_title,course_name:row.course_name,title,
      position:row.position,pending_job_id:row.pending_job_id,
      description,lesson_entity:true,source_feedback_id:row.source_feedback_id,
      source_feedback_asset_id:row.feedback_asset_id||null,starts_at:row.starts_at||null,
      comments_private:!!row.comments_private,
      asset_id:assetId,created_at:row.created_at,
      pending_media:!!row.pending_job_id&&!assetId,
      ...details,
      asset:assetId?{id:assetId,filename:row.filename,mime:row.mime,size:row.size,kind:'unit_feedback'}:null
    };
  }));
}
export async function authorizedUnitLessonAsset(env,user,assetId) {
  env=await sharedContentEnvironment(env,user);
  return !!await prepare(env,`SELECT 1 FROM unit_lessons l
    JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
    LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=c.owner_id
    WHERE l.hidden=0 AND l.archived_at IS NULL AND ${effectiveAssetSQL}=? AND
      (c.owner_id=? OR ((${env.contentLifecycle?'1=1':'MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),COALESCE(l.starts_at,0))<=?'}) AND EXISTS(
        SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?))
      ) LIMIT 1`,assetId,user.id,...(env.contentLifecycle?[]:[Date.now()]),user.id).first();
}
