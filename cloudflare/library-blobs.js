// Per-entry compressed Library blob persistence in D1 (library_blobs).
// Supports Class templates, Unit Library entries, Assignments, and Lessons.
import {LIBRARY_TYPES, validateLibraryEntry} from '../shared/classes-data/library-model.js';
import {VALID_RESPONSE_MODES} from '../shared/classes-data/instructional-content.js';
import {collectMediaAssetIds, syncMediaReferences, referenceUpdateParams} from './media-references.js';
import {gunzipJson, gzipJson, runBatch} from './gzip-json.js';

const MAX_LIBRARY_BLOB_BYTES=1_800_000;
const MAX_LIBRARY_JSON_BYTES=10_000_000;
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const primary=db=>db.withSession?.('first-primary')??db;
const changed=()=>Object.assign(new Error('A newer version of this Library entry was saved. Load the latest version before saving.'),{code:'WORKSPACE_CHANGED',status:409});
const invalid=(message,status=400)=>Object.assign(new Error(message),{code:'INVALID_DOCUMENT',status});

const gunzipLibraryJson=blob=>gunzipJson(blob,MAX_LIBRARY_JSON_BYTES);
const gzipLibraryJson=value=>gzipJson(value,{
  maxJsonBytes:MAX_LIBRARY_JSON_BYTES,
  maxBlobBytes:MAX_LIBRARY_BLOB_BYTES,
  onTooLarge:()=>invalid('Library entry exceeds size limit.',413)
});

async function queryInChunks(db,ids,buildStmt,chunkSize=80){
  if(!ids.length)return [];
  const statements=[];
  for(let offset=0;offset<ids.length;offset+=chunkSize){
    const slice=ids.slice(offset,offset+chunkSize);
    statements.push(buildStmt(slice,slice.map(()=>'?').join(',')));
  }
  return runBatch(db,statements);
}

function collectNestedLinkTargets(doc){
  const targets=[];
  const checkNode=(node,expectedType)=>{
    if(node&&node.reuse_mode==='link'&&node.library_id){
      targets.push({library_id:node.library_id,expected_type:expectedType});
    }
  };
  if(doc.library_type==='class'){
    for(const unit of doc.units||[]){
      if(unit.reuse_mode==='link'&&unit.library_id){
        checkNode(unit,'unit');
      }else{
        for(const item of unit.items||[]){
          checkNode(item,item.type==='assignment'?'assignment':'lesson');
        }
      }
    }
  }else if(doc.library_type==='unit'){
    for(const item of doc.items||[]){
      checkNode(item,item.type==='assignment'?'assignment':'lesson');
    }
  }
  return targets;
}

async function verifyLinkTargets(db,ownerId,entryId,targets){
  if(!targets.length)return;
  for(const target of targets){
    if(target.library_id===entryId)throw invalid('A Library entry cannot link to itself.');
  }
  const uniqueIds=[...new Set(targets.map(t=>t.library_id))];
  const found=new Map();
  const batches=await queryInChunks(db,uniqueIds,(slice,placeholders)=>db.prepare(
    `SELECT entry_id,library_type FROM library_blobs WHERE owner_id=? AND entry_id IN (${placeholders})`
  ).bind(ownerId,...slice));
  for(const res of batches){
    for(const row of res?.results||[])found.set(row.entry_id,row.library_type);
  }
  // Only accepted blob entries can be linked. In particular, a retained
  // relational row must never make a deleted blob appear available.
  for(const target of targets){
    const actualType=found.get(target.library_id);
    if(!actualType){
      throw Object.assign(new Error(`Referenced Library entry ${target.library_id} is unavailable.`),{code:'FORBIDDEN',status:403});
    }
    if(actualType!==target.expected_type){
      throw invalid(`Referenced Library entry ${target.library_id} has type ${actualType}, expected ${target.expected_type}.`);
    }
  }
}

async function verifyOwnedMedia(db,ownerId,assetIds){
  if(!assetIds.length)return;
  const videoIds=assetIds.filter(id=>!id.startsWith('attachment:'));
  const attachmentIds=assetIds.filter(id=>id.startsWith('attachment:'));
  const statements=[];
  const expected=[];
  for(let offset=0;offset<videoIds.length;offset+=80){
    const slice=videoIds.slice(offset,offset+80);
    const placeholders=slice.map(()=>'?').join(',');
    statements.push(db.prepare(
      `SELECT id FROM assets WHERE owner_id=? AND archive_deleted_at IS NULL AND id IN (${placeholders})`
    ).bind(ownerId,...slice));
    expected.push({count:slice.length,message:'Referenced video is unavailable to this teacher.'});
  }
  for(let offset=0;offset<attachmentIds.length;offset+=80){
    const slice=attachmentIds.slice(offset,offset+80);
    const placeholders=slice.map(()=>'?').join(',');
    statements.push(db.prepare(
      `SELECT id FROM rich_text_attachments WHERE owner_id=? AND ready=1 AND id IN (${placeholders})`
    ).bind(ownerId,...slice));
    expected.push({count:slice.length,message:'Referenced attachment is unavailable to this teacher.'});
  }
  const results=await runBatch(db,statements);
  for(let i=0;i<expected.length;i++){
    if((results[i]?.results||[]).length!==expected[i].count){
      throw Object.assign(new Error(expected[i].message),{code:'FORBIDDEN',status:403});
    }
  }
}

export async function loadTeacherLibraryRevisions(database,ownerId,{libraryType=null}={}){
  if(!validId(ownerId))throw new TypeError('Invalid owner ID');
  if(libraryType!==null&&!LIBRARY_TYPES.includes(libraryType))throw new TypeError('Invalid library type');
  const db=primary(database);
  const typeSql=libraryType?' AND library_type=?':'';
  const bindings=libraryType?[ownerId,libraryType]:[ownerId];
  const revStmt=()=>db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').bind(ownerId);
  const entriesStmt=()=>db.prepare(`
      SELECT entry_id,library_type,revision,updated_at,last_save_id
      FROM library_blobs
      WHERE owner_id=?${typeSql}
      ORDER BY entry_id
    `).bind(...bindings);
  let [rolloutRes,syncRes,entriesRes]=await runBatch(db,[
    db.prepare('SELECT owner_id FROM library_rollout_queue WHERE owner_id=? AND completed_at IS NULL').bind(ownerId),
    revStmt(),
    entriesStmt()
  ]);
  if(rolloutRes?.results?.[0]){
    await ensureLegacyLibraryRollout(db,ownerId);
    [syncRes,entriesRes]=await runBatch(db,[revStmt(),entriesStmt()]);
  }
  const syncRow=syncRes?.results?.[0];
  return {
    library_revision:Number(syncRow?.library_revision||0),
    entries:(entriesRes?.results||[]).map(row=>({
      entry_id:row.entry_id,
      library_type:row.library_type,
      revision:row.revision,
      updated_at:row.updated_at,
      last_save_id:row.last_save_id
    }))
  };
}

export async function loadTeacherLibraryEntry(database,ownerId,entryId){
  if(!validId(ownerId)||!validId(entryId))throw new TypeError('Invalid owner ID or entry ID');
  const db=primary(database);
  const row=await db.prepare(
    'SELECT entry_id,library_type,revision,data,updated_at,last_save_id FROM library_blobs WHERE owner_id=? AND entry_id=?'
  ).bind(ownerId,entryId).first();
  if(!row)return null;
  return {
    entry_id:row.entry_id,
    library_type:row.library_type,
    revision:row.revision,
    updated_at:row.updated_at,
    last_save_id:row.last_save_id,
    data:new Uint8Array(row.data)
  };
}

function matchingCreateReceipt(existing,{ownerId,entryId,libraryType,revision,saveId}){
  if(!existing||existing.owner_id!==ownerId||existing.library_type!==libraryType||existing.revision!==revision||existing.last_save_id!==saveId){
    return null;
  }
  return {entry_id:entryId,library_type:existing.library_type,revision:existing.revision,save_id:saveId,updated_at:existing.updated_at};
}

async function checkExistingLibraryHead(db,ownerId,entryId,{library_type,base_revision,revision,save_id}){
  const existing=await db.prepare(
    'SELECT owner_id,library_type,revision,last_save_id,updated_at FROM library_blobs WHERE entry_id=? AND owner_id=?'
  ).bind(entryId,ownerId).first();
  if(!existing)throw changed();
  if(existing.revision===revision&&existing.last_save_id===save_id){
    return {entry_id:entryId,library_type:existing.library_type,revision:existing.revision,save_id,updated_at:existing.updated_at};
  }
  if(existing.revision!==base_revision)throw changed();
  if(existing.library_type!==library_type)throw invalid('Library entry type cannot change.');
  return null;
}

async function insertNewLibraryEntry(db,{entryId,ownerId,library_type,revision,save_id,data,now,refs}){
  try{
    await db.prepare(`
      INSERT INTO library_blobs(entry_id,owner_id,library_type,revision,last_save_id,data,updated_at,asset_set_signature,asset_set_pending_ids)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).bind(entryId,ownerId,library_type,revision,save_id,data,now,refs.signature,refs.json).run();
    return {entry_id:entryId,library_type,revision,save_id,updated_at:now};
  }catch(error){
    if(String(error).includes('Ready non-retired media required')){
      throw invalid('Referenced media is no longer ready.',409);
    }
    const existing=await db.prepare(
      'SELECT owner_id,library_type,revision,last_save_id,updated_at FROM library_blobs WHERE entry_id=?'
    ).bind(entryId).first();
    const replay=matchingCreateReceipt(existing,{ownerId,entryId,libraryType:library_type,revision,saveId:save_id});
    if(replay)return replay;
    if(existing||String(error).includes('WORKSPACE_CHANGED')||String(error).includes('UNIQUE'))throw changed();
    throw error;
  }
}

export async function saveTeacherLibraryEntry(database,ownerId,entryId,{library_type,base_revision,save_id,data},now=Date.now()){
  if(!validId(ownerId)||!validId(entryId)||!validId(save_id)||!LIBRARY_TYPES.includes(library_type)||
    !Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||
    !Number.isSafeInteger(now)||now<0||
    !(data instanceof Uint8Array)||!data.byteLength||data.byteLength>MAX_LIBRARY_BLOB_BYTES){
    throw new TypeError('Invalid library save');
  }
  const db=primary(database);
  const revision=base_revision+1;

  if(base_revision>0){
    const replay=await checkExistingLibraryHead(db,ownerId,entryId,{library_type,base_revision,revision,save_id});
    if(replay)return replay;
  }

  let doc;
  try{doc=await gunzipLibraryJson(data);}
  catch{throw invalid('Invalid gzip library document');}
  try{doc=validateLibraryEntry(doc,{clone:false,canonicalize:false});}
  catch(error){throw invalid(error.message,error.status||422);}
  if(doc.id!==entryId||doc.library_type!==library_type){
    throw invalid('Library entry identity or type mismatch.');
  }

  const targets=collectNestedLinkTargets(doc);
  const mediaIds=collectMediaAssetIds(doc);
  const [,,refs]=await Promise.all([
    verifyLinkTargets(db,ownerId,entryId,targets),
    verifyOwnedMedia(db,ownerId,mediaIds),
    syncMediaReferences(mediaIds)
  ]);

  if(base_revision===0){
    return insertNewLibraryEntry(db,{entryId,ownerId,library_type,revision,save_id,data,now,refs});
  }

  try{
    const result=await db.prepare(`
      UPDATE library_blobs
      SET revision=?,last_save_id=?,data=?,updated_at=?,asset_set_signature=?,
          asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END
      WHERE entry_id=? AND owner_id=? AND revision=?
    `).bind(revision,save_id,data,now,...referenceUpdateParams(refs),entryId,ownerId,base_revision).run();
    const count=result?.meta?.changes??result?.changes??0;
    if(count===0){
      const head=await db.prepare(
        'SELECT library_type,revision,last_save_id,updated_at FROM library_blobs WHERE entry_id=? AND owner_id=?'
      ).bind(entryId,ownerId).first();
      if(head&&head.revision===revision&&head.last_save_id===save_id){
        return {entry_id:entryId,library_type:head.library_type,revision:head.revision,save_id,updated_at:head.updated_at};
      }
      throw changed();
    }
    return {entry_id:entryId,library_type,revision,save_id,updated_at:now};
  }catch(error){
    if(error?.code==='WORKSPACE_CHANGED'||error?.code==='INVALID_DOCUMENT'||error?.code==='FORBIDDEN')throw error;
    if(String(error).includes('Ready non-retired media required'))throw invalid('Referenced media is no longer ready.',409);
    const head=await db.prepare(
      'SELECT library_type,revision,last_save_id,updated_at FROM library_blobs WHERE entry_id=? AND owner_id=?'
    ).bind(entryId,ownerId).first();
    if(head&&head.revision===revision&&head.last_save_id===save_id){
      return {entry_id:entryId,library_type:head.library_type,revision:head.revision,save_id,updated_at:head.updated_at};
    }
    if(String(error).includes('WORKSPACE_CHANGED'))throw changed();
    throw error;
  }
}

export async function deleteTeacherLibraryEntry(database,ownerId,entryId,{base_revision,save_id}){
  if(!validId(ownerId)||!validId(entryId)||!validId(save_id)||
    !Number.isSafeInteger(base_revision)||base_revision<1||base_revision>=Number.MAX_SAFE_INTEGER){
    throw new TypeError('Invalid library deletion');
  }
  const db=primary(database);
  const revision=base_revision+1;
  const existing=await db.prepare(
    'SELECT owner_id,revision FROM library_blobs WHERE entry_id=?'
  ).bind(entryId).first();
  if(!existing)return {entry_id:entryId,deleted:true,revision,save_id};
  if(existing.owner_id!==ownerId||existing.revision!==base_revision)throw changed();

  const result=await db.prepare(
    'DELETE FROM library_blobs WHERE entry_id=? AND owner_id=? AND revision=?'
  ).bind(entryId,ownerId,base_revision).run();
  if(!(result?.meta?.changes??result?.changes??0)){
    const head=await db.prepare('SELECT entry_id FROM library_blobs WHERE entry_id=?').bind(entryId).first();
    if(!head)return {entry_id:entryId,deleted:true,revision,save_id};
    throw changed();
  }
  return {entry_id:entryId,deleted:true,revision,save_id};
}

function legacyResponseMode(settings){
  const mode=settings?.assessment?.response_mode;
  if(VALID_RESPONSE_MODES.includes(mode))return mode;
  const video=settings?.video_response_required!==false;
  const text=Boolean(settings?.text_response_required);
  return video&&text?'both':text?'written':video?'video':'choice';
}

function parseJson(raw,fallback){
  try{return JSON.parse(raw);}catch{return fallback;}
}

// Non-destructive backfill of legacy teaching_library_entries and unit_library_entries into library_blobs.
async function loadBackfillQuizQuestions(db,legacyEntries){
  const quizIds=[...new Set((legacyEntries||[]).map(r=>r.quiz_set_id).filter(Boolean))];
  const questionsByQuiz=new Map();
  for(let offset=0;offset<quizIds.length;offset+=80){
    const slice=quizIds.slice(offset,offset+80);
    const placeholders=slice.map(()=>'?').join(',');
    try{
      const {results:qRows}=await db.prepare(
        `SELECT * FROM quiz_questions WHERE quiz_set_id IN (${placeholders}) ORDER BY position,id`
      ).bind(...slice).all();
      for(const q of qRows||[]){
        if(!questionsByQuiz.has(q.quiz_set_id))questionsByQuiz.set(q.quiz_set_id,[]);
        questionsByQuiz.get(q.quiz_set_id).push(q);
      }
    }catch(error){
      if(!String(error?.message||'').includes('no such table'))throw error;
    }
  }
  return questionsByQuiz;
}

function buildBackfillQuizAnnotation(q,entryOwner,ownerId,videoInstanceId,createdAt){
  return {
    id:q.id,
    owner:entryOwner,
    authorId:ownerId,
    authorRole:'teacher',
    purpose:'quizQuestion',
    videoInstanceId,
    timestampMs:Math.max(0,Math.round(Number(q.at_seconds||0)*1000)),
    content:{richText:[{type:'p',children:[{type:'text',text:String(q.prompt||'Question')}]}],videos:[]},
    status:'published',
    question:q.question_type==='multiple_choice'
      ?{
        format:'multiple_choice',
        options:parseJson(q.options_json,[]).map((text,idx)=>({id:`${q.id}-opt-${idx}`,text:String(text||'Option')})),
        correctOptionId:Number.isInteger(q.correct_option)?`${q.id}-opt-${q.correct_option}`:null
      }
      :{format:'written'},
    createdAt,
    updatedAt:createdAt
  };
}

function buildBackfillEntryDoc(row,mappedType,ownerId,questionsByQuiz,now){
  const settings=parseJson(row.assignment_settings_json,{})||{};
  const tags=(Array.isArray(parseJson(row.tags_json,[]))?parseJson(row.tags_json,[]):[])
    .map(t=>String(t||'').trim()).filter(Boolean).slice(0,12);
  const entryOwner={scope:'library',libraryType:mappedType,entryId:row.id,itemId:row.id};
  const createdAt=Number.isSafeInteger(row.updated_at)?row.updated_at:now;
  const richText=parseJson(row.content_json,[]);
  const canonicalComments=[];
  if(Array.isArray(richText)&&richText.length){
    canonicalComments.push({
      id:`backfill-text-${row.id}`,
      owner:entryOwner,
      authorId:ownerId,
      authorRole:'teacher',
      purpose:'instruction',
      content:{richText:richText.map(n=>({type:'p',children:(n?.children||[]).map(c=>({type:'text',text:String(c?.text||'')}))})),videos:[]},
      status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt,updatedAt:createdAt
    });
  }
  const videoInstanceId=row.video_asset_id?`backfill-vi-${row.id}`:null;
  if(row.video_asset_id){
    canonicalComments.push({
      id:`backfill-vid-${row.id}`,
      owner:entryOwner,
      authorId:ownerId,
      authorRole:'teacher',
      purpose:'instruction',
      content:{richText:[],videos:[{instanceId:videoInstanceId,assetId:row.video_asset_id}]},
      status:'published',parentId:null,videoInstanceId:null,timestampMs:null,createdAt,updatedAt:createdAt
    });
  }
  const doc={
    id:row.id,
    library_type:mappedType,
    title:row.title,
    tags:[...new Set(tags)],
    favorite:Boolean(row.favorite),
    revision:1,
    comments:canonicalComments
  };
  if(mappedType==='assignment'){
    doc.expected_response_format=legacyResponseMode(settings);
    const quizQuestions=row.quiz_set_id?(questionsByQuiz.get(row.quiz_set_id)||[]):[];
    if(quizQuestions.length&&videoInstanceId){
      doc.quiz_mode=true;
      doc.annotations=quizQuestions.map(q=>buildBackfillQuizAnnotation(q,entryOwner,ownerId,videoInstanceId,createdAt));
    }
  }
  return validateLibraryEntry(doc);
}

export async function backfillLegacyTeachingLibraries(database,ownerId,now=Date.now()){
  if(!validId(ownerId))throw new TypeError('Invalid owner ID');
  const db=primary(database);
  const {results:existingRows}=await db.prepare(
    'SELECT entry_id FROM library_blobs WHERE owner_id=? UNION SELECT entry_id FROM library_rollout_deleted WHERE owner_id=?'
  ).bind(ownerId,ownerId).all();
  const alreadyMigrated=new Set((existingRows||[]).map(r=>r.entry_id));

  const {results:legacyEntries}=await db.prepare(`
    SELECT l.id,l.library_type,l.tags_json,l.favorite,l.updated_at,
           r.title,r.video_asset_id,r.assignment_settings_json,r.quiz_set_id,
           d.content_json
    FROM teaching_library_entries l
    JOIN authored_revisions r ON r.id=l.current_revision_id
    JOIN rich_text_documents d ON d.id=r.rich_text_document_id
    WHERE l.owner_id=?
    ORDER BY l.id
  `).bind(ownerId).all();

  const questionsByQuiz=await loadBackfillQuizQuestions(db,legacyEntries);

  let migrated=0,skipped=0;
  const entryMeta=new Map();
  for(const row of legacyEntries||[]){
    // Legacy teaching_library_entries stored lessons under library_type = 'unit'.
    const mappedType=row.library_type==='assignment'?'assignment':'lesson';
    entryMeta.set(row.id,{type:mappedType,title:row.title});
    if(alreadyMigrated.has(row.id)){skipped++;continue;}

    const validated=buildBackfillEntryDoc(row,mappedType,ownerId,questionsByQuiz,now);
    const compressed=await gzipLibraryJson(validated);
    const refs=await syncMediaReferences(collectMediaAssetIds(validated));
    const res=await db.prepare(`
      INSERT OR IGNORE INTO library_blobs(entry_id,owner_id,library_type,revision,last_save_id,data,updated_at,asset_set_signature,asset_set_pending_ids)
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
        SELECT 1 FROM library_rollout_deleted WHERE owner_id=? AND entry_id=?
      )
    `).bind(row.id,ownerId,mappedType,1,'backfill:'+row.id,compressed,row.updated_at||now,refs.signature,refs.json,ownerId,row.id).run();
    if(res?.meta?.changes??res?.changes??0)migrated++;else skipped++;
  }

  const {results:unitRows}=await db.prepare(
    'SELECT * FROM unit_library_entries WHERE owner_id=? ORDER BY id'
  ).bind(ownerId).all();
  if(unitRows?.length){
    const unitIds=unitRows.map(u=>u.id);
    const itemsByUnit=new Map();
    for(let offset=0;offset<unitIds.length;offset+=80){
      const slice=unitIds.slice(offset,offset+80);
      const placeholders=slice.map(()=>'?').join(',');
      const {results:uItems}=await db.prepare(
        `SELECT * FROM unit_library_items WHERE unit_entry_id IN (${placeholders}) ORDER BY position,id`
      ).bind(...slice).all();
      for(const item of uItems||[]){
        if(!itemsByUnit.has(item.unit_entry_id))itemsByUnit.set(item.unit_entry_id,[]);
        itemsByUnit.get(item.unit_entry_id).push(item);
      }
    }
    for(const unit of unitRows){
      if(alreadyMigrated.has(unit.id)){skipped++;continue;}
      const tags=(Array.isArray(parseJson(unit.tags_json,[]))?parseJson(unit.tags_json,[]):[])
        .map(t=>String(t||'').trim()).filter(Boolean).slice(0,12);
      const children=(itemsByUnit.get(unit.id)||[]).map(item=>{
        const meta=entryMeta.get(item.child_entry_id);
        if(!meta)throw invalid('Legacy Unit contains an unavailable child; migration requires review.');
        return {
          id:item.id,
          slot_id:item.id,
          type:meta.type,
          title:meta.title,
          library_id:item.child_entry_id,
          reuse_mode:'link',
          source:{mode:'link',library_id:item.child_entry_id}
        };
      });
      const doc=validateLibraryEntry({
        id:unit.id,
        library_type:'unit',
        title:unit.title,
        tags:[...new Set(tags)],
        favorite:Boolean(unit.favorite),
        revision:1,
        items:children
      });
      const compressed=await gzipLibraryJson(doc);
      const refs=await syncMediaReferences(collectMediaAssetIds(doc));
      const res=await db.prepare(`
        INSERT OR IGNORE INTO library_blobs(entry_id,owner_id,library_type,revision,last_save_id,data,updated_at,asset_set_signature,asset_set_pending_ids)
        SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
          SELECT 1 FROM library_rollout_deleted WHERE owner_id=? AND entry_id=?
        )
      `).bind(unit.id,ownerId,'unit',1,'backfill:'+unit.id,compressed,unit.updated_at||now,refs.signature,refs.json,ownerId,unit.id).run();
      if(res?.meta?.changes??res?.changes??0)migrated++;else skipped++;
    }
  }
  return {migrated,skipped};
}

// Queue entries are created by the additive migration, not by ordinary polls.
// Concurrent attempts are safe: existing blobs win, and deleted IDs are fenced
// at insertion. Only mark complete after the whole owner finishes successfully.
export async function ensureLegacyLibraryRollout(database,ownerId,now=Date.now()){
  const db=primary(database);
  const pending=await db.prepare(
    'SELECT owner_id FROM library_rollout_queue WHERE owner_id=? AND completed_at IS NULL'
  ).bind(ownerId).first();
  if(!pending)return null;
  await db.prepare('UPDATE library_rollout_queue SET last_attempt_at=? WHERE owner_id=? AND completed_at IS NULL').bind(now,ownerId).run();
  const result=await backfillLegacyTeachingLibraries(db,ownerId,now);
  await db.prepare('UPDATE library_rollout_queue SET completed_at=? WHERE owner_id=? AND completed_at IS NULL').bind(now,ownerId).run();
  return result;
}

export async function runLegacyLibraryRollout(database,now=Date.now()){
  const db=primary(database);
  const {results}=await db.prepare(
    'SELECT owner_id FROM library_rollout_queue WHERE completed_at IS NULL ORDER BY last_attempt_at,owner_id LIMIT 3'
  ).all();
  const summary={completed:0,failed:0,migrated:0,skipped:0};
  for(const {owner_id} of results||[]){
    try{
      const result=await ensureLegacyLibraryRollout(db,owner_id,now);
      if(result){summary.completed++;summary.migrated+=result.migrated;summary.skipped+=result.skipped;}
    }catch(error){
      summary.failed++;
      // No account IDs or instructional content in logs.
      console.warn(JSON.stringify({event:'library.rollout.retry',code:error?.code||'RETRYABLE'}));
    }
  }
  return summary;
}
