// Unit-scoped lesson metadata overlays reusable Library entries without copying R2 objects.
import {hasTeachingDescription} from '../web/teaching-description.js';

const fail=(message,status=400)=>{const error=new Error(message);error.status=status;throw error;};
const stmt=(env,sql,...params)=>env.DB.prepare(sql).bind(...params);
const one=(env,sql,...params)=>stmt(env,sql,...params).first();
const many=async(env,sql,...params)=>(await stmt(env,sql,...params).all()).results;
const asJson=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const readJson=(value,fallback=[])=>{try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed:fallback;}catch{return fallback;}};
const string=(value,label,max=200)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max)fail('Enter a valid '+label+'.');
  return value.trim();
};
const nullableString=(value,label,max=100)=>value===null||value===undefined?null:string(value,label,max);
function description(value) {
  if(!Array.isArray(value))fail('Description must be structured rich text.');
  const json=JSON.stringify(value);
  if(json.length>300000)fail('Description is too large.');
  let count=0,images=0;
  const allowed=new Set(['p','strong','em','u','ul','ol','li']);
  const visit=(nodes,depth=0)=>{
    if(depth>12)fail('Description nesting is too deep.');
    for(const node of nodes){
      if(++count>3000||!node||typeof node!=='object'||Array.isArray(node))
        fail('Invalid description content.');
      if(node.type==='text'){
        if(typeof node.text!=='string'||node.text.length>10000)fail('Invalid description text.');
      }else if(node.type==='img'){
        if(++images>6||typeof node.src!=='string'||node.src.length>100000||
           !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(node.src))
          fail('Use up to six compressed JPEG images.');
      }else if(node.type==='br'){
        if(node.children!==undefined)fail('Invalid line break.');
      }else if(allowed.has(node.type)){
        if(!Array.isArray(node.children))fail('Invalid description children.');
        visit(node.children,depth+1);
      }else fail('Unsupported description formatting.');
    }
  };
  visit(value);
  return json;
}
const effectiveSource=row=>({
  title:row.library_title??row.source_title,
  description:readJson(row.library_description_json??row.source_description_json),
  asset_id:row.library_asset_id??row.source_asset_id
});
export function unitLessonView(row) {
  const source=effectiveSource(row);
  const descriptionOverride=row.description_override_json===null?null:readJson(row.description_override_json);
  const pending=!!row.pending_job_id;
  return {
    id:row.id,unit_id:row.unit_id,library_entry_id:row.library_entry_id,
    source_title:source.title,source_description:source.description,source_asset_id:source.asset_id,
    title_override:row.title_override,description_override:descriptionOverride,
    asset_override_id:row.asset_override_id,video_removed:!!row.video_removed,
    pending_job_id:row.pending_job_id,position:row.position,
    title:row.title_override??source.title,
    description:descriptionOverride??source.description,
    asset_id:row.video_removed||pending?null:(row.asset_override_id??source.asset_id)
  };
}
const selectLesson=`SELECT ul.*,l.title AS library_title,l.description_json AS library_description_json,
  l.asset_id AS library_asset_id FROM unit_lessons ul
  LEFT JOIN teaching_library_entries l ON l.id=ul.library_entry_id`;
export async function unitLessonRows(env,unitIds){
  if(!unitIds.length)return [];
  const rows=await many(env,selectLesson+` WHERE ul.unit_id IN
    (SELECT value FROM json_each(?)) ORDER BY ul.unit_id,ul.position,ul.created_at,ul.id`,JSON.stringify(unitIds));
  return rows.map(unitLessonView);
}
async function authorizeUnit(env,user,id,ownerOnly=false){
  const row=await one(env,`SELECT u.*,c.owner_id FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=?`,id);
  if(!row||(row.owner_id!==user.id && (ownerOnly||!await one(env,
    'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?',row.class_id,user.id))))
    fail('This unit is unavailable.',403);
  return row;
}
async function ownerAsset(env,user,id){
  if(!id)return;
  const asset=await one(env,'SELECT id,kind FROM assets WHERE id=? AND owner_id=? AND retention_deleted_at IS NULL AND archive_deleted_at IS NULL',id,user.id);
  if(!asset||!['reference','assignment','unit_feedback'].includes(asset.kind))
    fail('The selected video cannot be reused by this account.',403);
}
async function prepareLesson(env,user,unitId,input,existing,position){
  const id=string(input.id,'lesson ID',100);
  if(existing && existing.unit_id!==unitId)fail('A lesson belongs to a different unit.',409);
  const libraryId=existing?existing.library_entry_id:nullableString(input.library_entry_id,'Library entry ID');
  let source;
  if(existing){
    source={title:existing.source_title,description:readJson(existing.source_description_json),
      asset_id:existing.source_asset_id};
  }else if(libraryId){
    const sourceRow=await one(env,'SELECT title,description_json,asset_id FROM teaching_library_entries WHERE id=? AND owner_id=?',
      libraryId,user.id);
    if(!sourceRow)fail('The selected Library entry is unavailable.',404);
    source={title:sourceRow.title,description:readJson(sourceRow.description_json),asset_id:sourceRow.asset_id};
  }else{
    source={title:string(input.source_title||input.title_override,'lesson title'),description:input.source_description??[],
      asset_id:nullableString(input.source_asset_id,'source video ID')};
    description(source.description);
    await ownerAsset(env,user,source.asset_id);
  }
  // null means inherit. [] means deliberately remove all rich text.
  const titleOverride=input.title_override===null||input.title_override===undefined?null:
    string(input.title_override,'lesson title');
  const descOverride=input.description_override===null||input.description_override===undefined?null:
    input.description_override;
  const descJson=descOverride===null?null:description(descOverride);
  const assetOverride=nullableString(input.asset_override_id,'video ID');
  const videoRemoved=input.video_removed===true;
  const pendingJob=nullableString(input.pending_job_id,'pending upload job');
  if(videoRemoved&&(assetOverride||pendingJob))fail('Cannot remove and replace a video at the same time.');
  if(pendingJob&&assetOverride)fail('A video cannot be pending and committed at the same time.');
  await ownerAsset(env,user,assetOverride);
  const inherited=libraryId?await one(env,'SELECT title,description_json,asset_id FROM teaching_library_entries WHERE id=? AND owner_id=?',libraryId,user.id):null;
  const finalTitle=titleOverride??inherited?.title??source.title;
  const finalDesc=descOverride??readJson(inherited?.description_json??JSON.stringify(source.description));
  const finalVideo=videoRemoved?null:pendingJob||assetOverride||inherited?.asset_id||source.asset_id;
  if(!finalTitle.trim()||(!finalVideo&&!hasTeachingDescription(finalDesc)))
    fail('Every lesson needs a title and a video or description.');
  const now=Date.now();
  return {
    id,unit_id:unitId,library_entry_id:libraryId,
    source_title:source.title,source_description_json:JSON.stringify(source.description),
    source_asset_id:source.asset_id,title_override:titleOverride,
    description_override_json:descJson,asset_override_id:assetOverride,
    video_removed:videoRemoved?1:0,pending_job_id:pendingJob,
    position,created_at:existing?.created_at??now,updated_at:now
  };
}
const columns=['id','unit_id','library_entry_id','source_title','source_description_json','source_asset_id',
  'title_override','description_override_json','asset_override_id','video_removed','pending_job_id',
  'position','created_at','updated_at'];
export async function unitLessonsRoute(req,env,user,path){
  const match=/^\/api\/units\/([^/]+)\/lessons(?:\/([^/]+))?$/.exec(path);
  if(!match)return null;
  try{
    const unitId=decodeURIComponent(match[1]);
    const lessonId=match[2]?decodeURIComponent(match[2]):null;
    const unit=await authorizeUnit(env,user,unitId,req.method!=='GET');
    if(req.method==='GET'&&!lessonId)
      return asJson({revision:unit.lesson_revision||0,lessons:await unitLessonRows(env,[unitId])});
    if(req.method==='PUT'&&!lessonId){
      const body=await req.json();
      const lessons=body.lessons,expected=body.expected_revision;
      const unitTitle=string(body.title??unit.title,'unit name');
      if(!Array.isArray(lessons)||lessons.length>100||!Number.isInteger(expected)||expected<0)
        fail('Invalid lesson changes.');
      if(expected!==unit.lesson_revision)fail('Unit lessons changed in another window. Reopen Edit Unit.',409);
      const ids=lessons.map(item=>item?.id);
      if(new Set(ids).size!==ids.length)fail('Duplicate lesson IDs are not allowed.');
      const previous=await many(env,'SELECT * FROM unit_lessons WHERE unit_id=?',unitId);
      const prior=new Map(previous.map(row=>[row.id,row]));
      const checked=[];
      for(const [position,item] of lessons.entries()){
        if(!item||typeof item!=='object')fail('Invalid lesson.');
        if(!prior.has(item.id)&&await one(env,'SELECT 1 FROM unit_lessons WHERE id=?',item.id))
          fail('A lesson ID is already in use.',409);
        checked.push(await prepareLesson(env,user,unitId,item,prior.get(item.id),position));
      }
      const prepared=JSON.stringify(checked);
      if(prepared.length>850000)fail('Unit lesson content is too large.');
      const token=crypto.randomUUID();
      const projection=columns.map(col=>`json_extract(value,'$.${col}')`).join(',');
      // Transactionally replace this unit's lesson rows only if this editor
      // wins the revision fence. Token guards protect all follow-up statements.
      const commands=[
        stmt(env,'UPDATE units SET title=?,lesson_revision=lesson_revision+1,lesson_update_token=? WHERE id=? AND lesson_revision=?',
          unitTitle,token,unitId,expected),
        stmt(env,`DELETE FROM unit_lessons WHERE unit_id=? AND
          EXISTS(SELECT 1 FROM units WHERE id=? AND lesson_update_token=?)`,unitId,unitId,token),
        stmt(env,`INSERT INTO unit_lessons(${columns.join(',')})
          SELECT ${projection} FROM json_each(?) WHERE
          EXISTS(SELECT 1 FROM units WHERE id=? AND lesson_update_token=?)`,prepared,unitId,token),
        stmt(env,`UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND
          EXISTS(SELECT 1 FROM units WHERE id=? AND lesson_update_token=?)`,user.id,unitId,token)
      ];
      const results=await env.DB.batch(commands);
      if(!results[0].meta.changes)fail('Unit lessons changed in another window. Reopen Edit Unit.',409);
      return asJson({ok:true,revision:expected+1});
    }
    if(req.method==='PATCH'&&lessonId){
      const body=await req.json();
      const pending=string(body.expected_job_id,'pending upload job',100);
      const assetId=string(body.asset_id,'video asset ID',100);
      await ownerAsset(env,user,assetId);
      const lesson=await one(env,'SELECT pending_job_id,asset_override_id FROM unit_lessons WHERE id=? AND unit_id=?',lessonId,unitId);
      if(!lesson)fail('Lesson no longer exists.',404);
      if(!lesson.pending_job_id&&lesson.asset_override_id===assetId)
        return asJson({ok:true,already_synced:true});
      if(lesson.pending_job_id!==pending)fail('This lesson video has been replaced again.',409);
      const result=await stmt(env,`UPDATE unit_lessons SET asset_override_id=?,pending_job_id=NULL,
        video_removed=0,updated_at=? WHERE id=? AND unit_id=? AND pending_job_id=?`,
        assetId,Date.now(),lessonId,unitId,pending).run();
      if(!result.meta.changes)fail('This lesson video has been replaced again.',409);
      await stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id).run();
      return asJson({ok:true,asset_id:assetId});
    }
    fail('Unsupported lesson operation.',405);
  }catch(error){
    if(error.status)return asJson({error:error.message},error.status);
    throw error;
  }
}
