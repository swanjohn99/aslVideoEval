// Single-JSON per-student personal preferences persistence in D1 (student_preferences).
// Stores personal tag definitions, per-class tag associations, and favorite class IDs.
// Independent of class_blobs revisions; callers authenticate studentId before calling.

const MAX_PREFERENCES_JSON_BYTES=65_536;
const MAX_TAGS=200;
const MAX_TAG_NAME_LENGTH=80;
const MAX_CLASSES=500;
const MAX_TAGS_PER_CLASS=50;
const MAX_ID_LENGTH=128;

const primary=db=>db.withSession?.('first-primary')??db;
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=MAX_ID_LENGTH;
const validRevision=value=>Number.isSafeInteger(value)&&value>=0&&value<Number.MAX_SAFE_INTEGER;
const err=(code,message,status,extra={})=>Object.assign(new Error(message),{code,status,...extra});

export function emptyStudentPreferences(){
  return {tags:{},classTags:{},favorites:[]};
}

export function validateStudentPreferences(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)){
    throw err('INVALID_DOCUMENT','Preferences must be a JSON object.',400);
  }
  const rawTags=raw.tags??{};
  if(!rawTags||typeof rawTags!=='object'||Array.isArray(rawTags)){
    throw err('INVALID_DOCUMENT','Preferences tags must be an object.',400);
  }
  const tagEntries=Object.entries(rawTags);
  if(tagEntries.length>MAX_TAGS){
    throw err('INVALID_DOCUMENT',`You can have at most ${MAX_TAGS} personal tags.`,400);
  }
  const tags={};
  const seenNames=new Set();
  for(const [tagId,rawName] of tagEntries){
    if(!validId(tagId)){
      throw err('INVALID_DOCUMENT','Invalid tag ID.',400);
    }
    if(typeof rawName!=='string'){
      throw err('INVALID_DOCUMENT','Tag name must be a string.',400);
    }
    const name=rawName.trim().replace(/\s+/g,' ');
    if(!name||name.length>MAX_TAG_NAME_LENGTH){
      throw err('INVALID_DOCUMENT',`Tag names must be 1 to ${MAX_TAG_NAME_LENGTH} characters.`,400);
    }
    const lower=name.toLowerCase();
    if(seenNames.has(lower)){
      throw err('INVALID_DOCUMENT',`Duplicate tag name "${name}".`,400);
    }
    seenNames.add(lower);
    tags[tagId]=name;
  }

  const rawClassTags=raw.classTags??{};
  if(!rawClassTags||typeof rawClassTags!=='object'||Array.isArray(rawClassTags)){
    throw err('INVALID_DOCUMENT','Preferences classTags must be an object.',400);
  }
  const classTagEntries=Object.entries(rawClassTags);
  if(classTagEntries.length>MAX_CLASSES){
    throw err('INVALID_DOCUMENT',`Too many tagged classes (max ${MAX_CLASSES}).`,400);
  }
  const classTags={};
  for(const [classId,tagIds] of classTagEntries){
    if(!validId(classId)){
      throw err('INVALID_DOCUMENT','Invalid class ID in classTags.',400);
    }
    if(!Array.isArray(tagIds)){
      throw err('INVALID_DOCUMENT','Each classTags entry must be an array of tag IDs.',400);
    }
    const unique=[];
    const seen=new Set();
    for(const tagId of tagIds){
      if(!validId(tagId)||!Object.hasOwn(tags,tagId)){
        throw err('INVALID_DOCUMENT','classTags references an unknown tag ID.',400);
      }
      if(!seen.has(tagId)){
        seen.add(tagId);
        unique.push(tagId);
      }
    }
    if(unique.length>MAX_TAGS_PER_CLASS){
      throw err('INVALID_DOCUMENT',`A class can have at most ${MAX_TAGS_PER_CLASS} tags.`,400);
    }
    if(unique.length){
      classTags[classId]=unique;
    }
  }

  const rawFavorites=raw.favorites??[];
  if(!Array.isArray(rawFavorites)){
    throw err('INVALID_DOCUMENT','Preferences favorites must be an array.',400);
  }
  if(rawFavorites.length>MAX_CLASSES){
    throw err('INVALID_DOCUMENT',`Too many favorite classes (max ${MAX_CLASSES}).`,400);
  }
  const favorites=[];
  const seenFav=new Set();
  for(const classId of rawFavorites){
    if(!validId(classId)){
      throw err('INVALID_DOCUMENT','Invalid class ID in favorites.',400);
    }
    if(!seenFav.has(classId)){
      seenFav.add(classId);
      favorites.push(classId);
    }
  }

  const normalized={tags,classTags,favorites};
  const serialized=JSON.stringify(normalized);
  const byteLength=new TextEncoder().encode(serialized).byteLength;
  if(byteLength>MAX_PREFERENCES_JSON_BYTES){
    throw err('PAYLOAD_TOO_LARGE','Student preferences exceed maximum allowed size.',413);
  }
  return {normalized,serialized};
}

function parseStoredPreferences(rawJson){
  try{
    return validateStudentPreferences(JSON.parse(rawJson)).normalized;
  }catch{
    return emptyStudentPreferences();
  }
}

export async function loadStudentPreferencesRevision(database,studentId){
  if(!validId(studentId))throw err('INVALID_REQUEST','Invalid student ID.',400);
  const db=primary(database);
  const row=await db.prepare(
    'SELECT revision,updated_at FROM student_preferences WHERE student_id=?'
  ).bind(studentId).first();
  if(!row){
    return {revision:0,updated_at:null};
  }
  return {
    revision:Number(row.revision||0),
    updated_at:row.updated_at??null
  };
}

export async function loadStudentPreferences(database,studentId){
  if(!validId(studentId))throw err('INVALID_REQUEST','Invalid student ID.',400);
  const db=primary(database);
  const row=await db.prepare(
    'SELECT revision,preferences_json,updated_at FROM student_preferences WHERE student_id=?'
  ).bind(studentId).first();
  if(!row){
    return {
      revision:0,
      updated_at:null,
      preferences:emptyStudentPreferences()
    };
  }
  return {
    revision:Number(row.revision||0),
    updated_at:row.updated_at??null,
    preferences:parseStoredPreferences(row.preferences_json)
  };
}

export async function saveStudentPreferences(
  database,
  studentId,
  {base_revision,save_id,preferences},
  now=Date.now()
){
  if(!validId(studentId)||!validRevision(base_revision)||!validId(save_id)||!Number.isSafeInteger(now)||now<0){
    throw err('INVALID_REQUEST','Invalid student preferences save request.',400);
  }
  const {normalized,serialized}=validateStudentPreferences(preferences);
  const db=primary(database);

  const existing=await db.prepare(
    'SELECT revision,last_save_id,preferences_json,updated_at FROM student_preferences WHERE student_id=?'
  ).bind(studentId).first();

  if(existing&&existing.last_save_id===save_id){
    return {
      revision:Number(existing.revision||0),
      updated_at:existing.updated_at??now,
      preferences:parseStoredPreferences(existing.preferences_json),
      replayed:true
    };
  }

  const currentRev=existing?Number(existing.revision||0):0;
  if(base_revision!==currentRev){
    throw err(
      'PREFERENCES_CHANGED',
      'Your tags and favorites were updated on another device. Load the latest version before saving.',
      409,
      {revision:currentRev}
    );
  }

  const nextRevision=currentRev+1;
  if(!existing){
    try{
      await db.prepare(`
        INSERT INTO student_preferences(student_id,revision,last_save_id,preferences_json,updated_at)
        VALUES(?,?,?,?,?)
      `).bind(studentId,nextRevision,save_id,serialized,now).run();
    }catch(e){
      const race=await db.prepare(
        'SELECT revision,last_save_id,preferences_json,updated_at FROM student_preferences WHERE student_id=?'
      ).bind(studentId).first();
      if(race&&race.last_save_id===save_id){
        return {
          revision:Number(race.revision||0),
          updated_at:race.updated_at??now,
          preferences:parseStoredPreferences(race.preferences_json),
          replayed:true
        };
      }
      if(race){
        throw err(
          'PREFERENCES_CHANGED',
          'Your tags and favorites were updated on another device. Load the latest version before saving.',
          409,
          {revision:Number(race.revision||0)}
        );
      }
      throw e;
    }
  }else{
    const result=await db.prepare(`
      UPDATE student_preferences
      SET revision=?,last_save_id=?,preferences_json=?,updated_at=?
      WHERE student_id=? AND revision=?
    `).bind(nextRevision,save_id,serialized,now,studentId,currentRev).run();
    if(!result?.meta?.changes){
      const race=await db.prepare(
        'SELECT revision,last_save_id,preferences_json,updated_at FROM student_preferences WHERE student_id=?'
      ).bind(studentId).first();
      if(race&&race.last_save_id===save_id){
        return {
          revision:Number(race.revision||0),
          updated_at:race.updated_at??now,
          preferences:parseStoredPreferences(race.preferences_json),
          replayed:true
        };
      }
      throw err(
        'PREFERENCES_CHANGED',
        'Your tags and favorites were updated on another device. Load the latest version before saving.',
        409,
        {revision:race?Number(race.revision||0):0}
      );
    }
  }

  return {
    revision:nextRevision,
    updated_at:now,
    preferences:normalized,
    replayed:false
  };
}
