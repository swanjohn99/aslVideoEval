// Local-first IndexedDB store, debounced autosave, conflict recovery, and multi-tab sync
// for Student Classes2 personal tags and favorites (student_preferences).
import {createIndexedClassStorage} from './workspace-store.js';
import {organizerSelection} from '../class-organization.js';

const API_PREFIX='/api/classes-data';
const MAX_TAG_NAME_LENGTH=80;
const validRev=value=>Number.isSafeInteger(value)&&value>=0;

export function emptyStudentPreferences(){
  return {tags:{},classTags:{},favorites:[]};
}

function clonePreferences(prefs){
  const tags={};
  for(const [id,name] of Object.entries(prefs?.tags||{})){
    if(typeof id==='string'&&id&&typeof name==='string'&&name.trim())tags[id]=name.trim();
  }
  const classTags={};
  for(const [classId,ids] of Object.entries(prefs?.classTags||{})){
    if(typeof classId!=='string'||!classId||!Array.isArray(ids))continue;
    const valid=[...new Set(ids.filter(id=>Object.hasOwn(tags,id)))];
    if(valid.length)classTags[classId]=valid;
  }
  const favorites=[...new Set((Array.isArray(prefs?.favorites)?prefs.favorites:[]).filter(id=>typeof id==='string'&&id))];
  return {tags,classTags,favorites};
}

function normalizeTagName(raw){
  const name=String(raw??'').trim().replace(/\s+/g,' ');
  if(!name)throw new Error('Tag name cannot be empty.');
  if(name.length>MAX_TAG_NAME_LENGTH)throw new Error(`Tag name must be ${MAX_TAG_NAME_LENGTH} characters or fewer.`);
  return name;
}

export function studentOrganizerData(preferences,uiSelection=null){
  const prefs=clonePreferences(preferences);
  const labels=Object.entries(prefs.tags)
    .map(([id,name])=>({id,name,revision:0}))
    .sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
  const memberships=[];
  for(const [classId,tagIds] of Object.entries(prefs.classTags)){
    for(const tagId of tagIds){
      memberships.push({class_id:classId,label_id:tagId});
    }
  }
  return {
    labels,
    memberships,
    favorites:[...prefs.favorites],
    selection:organizerSelection(uiSelection,labels,'participating')
  };
}

export function createStudentPreferencesTransport({fetchImpl=globalThis.fetch}={}){
  return {
    async readRevision(){
      const res=await fetchImpl(API_PREFIX+'/student/preferences?meta=1',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(new Error(body?.error?.message||'Preferences revision check failed.'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!validRev(data?.revision))throw new Error('Invalid preferences revision response.');
      return {revision:data.revision,updated_at:data.updated_at??null};
    },
    async readPreferences(){
      const res=await fetchImpl(API_PREFIX+'/student/preferences',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(new Error(body?.error?.message||'Failed to load student preferences.'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!validRev(data?.revision))throw new Error('Invalid student preferences response.');
      return {
        revision:data.revision,
        updated_at:data.updated_at??null,
        preferences:clonePreferences(data.preferences)
      };
    },
    async savePreferences({base_revision,save_id,preferences}){
      const res=await fetchImpl(API_PREFIX+'/student/preferences',{
        method:'PUT',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({base_revision,save_id,preferences})
      });
      const body=await res.json().catch(()=>({}));
      if(!res.ok){
        throw Object.assign(
          new Error(body?.error?.message||'Failed to save student preferences.'),
          body?.error||{},
          {status:res.status,revision:body?.revision}
        );
      }
      return {
        revision:Number(body.revision||0),
        updated_at:body.updated_at??null,
        preferences:clonePreferences(body.preferences),
        replayed:Boolean(body.replayed)
      };
    }
  };
}

export function createStudentPreferencesStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  storage,
  transport=createStudentPreferencesTransport(),
  debounceMs=600,
  onChange=()=>{},
  onError=()=>{},
  isOnline=()=>globalThis.navigator?.onLine!==false,
  channelFactory=typeof BroadcastChannel==='function'?(name=>new BroadcastChannel(name)):null
}){
  const db=storage||createIndexedClassStorage(
    {environment:'student-preferences',origin,accountId:String(accountId),fixture:'prefs',schema:1}
  );
  const channel=channelFactory?channelFactory('clipresponse:student-preferences:'+String(accountId)):null;

  let state={
    preferences:emptyStudentPreferences(),
    revision:0,
    baseRevision:0,
    updatedAt:null,
    dirty:false,
    pendingSaveId:null,
    conflict:null,
    status:'idle',
    lastError:null
  };
  let hydrated=false;
  let closed=false;
  let generation=0;
  let saveTimer=null;
  let inFlight=null;

  const snapshot=()=>({
    preferences:clonePreferences(state.preferences),
    revision:state.revision,
    baseRevision:state.baseRevision,
    updatedAt:state.updatedAt,
    dirty:state.dirty,
    conflict:state.conflict?{...state.conflict}:null,
    status:state.status,
    lastError:state.lastError
  });

  function emit(){
    if(!closed)onChange(snapshot());
  }

  async function persist(){
    await db.updateMeta(meta=>({
      ...meta,
      student_prefs:{
        preferences:clonePreferences(state.preferences),
        revision:state.revision,
        baseRevision:state.baseRevision,
        updatedAt:state.updatedAt,
        dirty:state.dirty,
        pendingSaveId:state.pendingSaveId,
        conflict:state.conflict
      }
    }));
  }

  function clearTimer(){
    if(saveTimer!==null){
      clearTimeout(saveTimer);
      saveTimer=null;
    }
  }

  function scheduleSave({immediate=false}={}){
    if(closed||!state.dirty||state.conflict)return;
    clearTimer();
    if(immediate||debounceMs<=0){
      void flush();
      return;
    }
    saveTimer=setTimeout(()=>{
      saveTimer=null;
      void flush();
    },debounceMs);
  }

  async function mutate(mutator,{immediate=false}={}){
    if(state.conflict){
      throw new Error('Resolve the tag conflict before making further tag changes.');
    }
    const next=clonePreferences(state.preferences);
    const result=mutator(next);
    generation++;
    state.preferences=clonePreferences(next);
    state.dirty=true;
    state.pendingSaveId=null;
    state.lastError=null;
    state.status=isOnline()?'dirty':'pending-offline';
    await persist();
    emit();
    if(immediate){
      await flush();
    }else{
      scheduleSave({immediate:false});
    }
    return result;
  }

  async function flush(){
    if(closed||!state.dirty||state.conflict)return snapshot();
    if(inFlight)return inFlight;
    clearTimer();
    if(!isOnline()){
      state.status='pending-offline';
      emit();
      return snapshot();
    }
    const run=(async()=>{
      const sendGen=generation;
      const payload=clonePreferences(state.preferences);
      const baseRevision=state.baseRevision;
      if(!state.pendingSaveId){
        state.pendingSaveId=globalThis.crypto?.randomUUID?.()||('save_'+Date.now()+'_'+Math.random().toString(36).slice(2));
        await persist();
      }
      const saveId=state.pendingSaveId;
      state.status='saving';
      state.lastError=null;
      emit();
      try{
        const ack=await transport.savePreferences({
          base_revision:baseRevision,
          save_id:saveId,
          preferences:payload
        });
        state.revision=ack.revision;
        state.baseRevision=ack.revision;
        state.updatedAt=ack.updated_at;
        state.pendingSaveId=null;
        state.conflict=null;
        state.lastError=null;
        if(generation===sendGen){
          state.preferences=clonePreferences(ack.preferences);
          state.dirty=false;
          state.status='saved';
          await persist();
          emit();
          try{channel?.postMessage({type:'saved',revision:ack.revision});}catch{}
        }else{
          state.dirty=true;
          state.status=isOnline()?'dirty':'pending-offline';
          await persist();
          emit();
          scheduleSave({immediate:false});
        }
      }catch(error){
        if(error?.status===409){
          clearTimer();
          state.conflict={
            message:error.message||'Your tags and favorites were updated on another device.',
            serverRevision:validRev(error.revision)?error.revision:state.revision
          };
          state.pendingSaveId=null;
          state.status='conflict';
          state.lastError=state.conflict.message;
          await persist();
          emit();
          onError(error);
        }else{
          state.status=isOnline()?'error':'pending-offline';
          state.lastError=error?.message||'Could not save tags.';
          await persist();
          emit();
          if(isOnline())onError(error);
        }
      }finally{
        inFlight=null;
      }
      return snapshot();
    })();
    inFlight=run;
    return run;
  }

  if(channel){
    channel.onmessage=event=>{
      if(closed||event?.data?.type!=='saved')return;
      if(!state.dirty&&!state.conflict&&event.data.revision>state.revision){
        void sync();
      }
    };
  }

  async function hydrate(){
    const raw=await db.readAll();
    const stored=raw?.meta?.student_prefs;
    if(stored&&typeof stored==='object'){
      state={
        preferences:clonePreferences(stored.preferences),
        revision:validRev(stored.revision)?stored.revision:0,
        baseRevision:validRev(stored.baseRevision)?stored.baseRevision:(validRev(stored.revision)?stored.revision:0),
        updatedAt:stored.updatedAt??null,
        dirty:Boolean(stored.dirty),
        pendingSaveId:typeof stored.pendingSaveId==='string'?stored.pendingSaveId:null,
        conflict:stored.conflict&&typeof stored.conflict==='object'?{...stored.conflict}:null,
        status:stored.conflict?'conflict':stored.dirty?(isOnline()?'dirty':'pending-offline'):'idle',
        lastError:stored.conflict?.message??null
      };
    }
    hydrated=true;
    emit();
    return snapshot();
  }

  async function sync(){
    if(!hydrated)await hydrate();
    if(closed)return snapshot();
    if(!isOnline()){
      state.status=state.conflict?'conflict':state.dirty?'pending-offline':'offline';
      emit();
      return snapshot();
    }
    if(state.conflict){
      return snapshot();
    }
    if(state.dirty){
      return flush();
    }
    const meta=await transport.readRevision();
    if(meta.revision!==state.revision){
      const remote=await transport.readPreferences();
      if(!state.dirty&&!state.conflict){
        state.preferences=clonePreferences(remote.preferences);
        state.revision=remote.revision;
        state.baseRevision=remote.revision;
        state.updatedAt=remote.updated_at;
        state.pendingSaveId=null;
        state.status='saved';
        state.lastError=null;
        await persist();
        emit();
      }
    }else if(state.status==='offline'){
      state.status='saved';
      emit();
    }
    return snapshot();
  }

  async function discardAndReload(){
    clearTimer();
    const remote=await transport.readPreferences();
    generation++;
    state.preferences=clonePreferences(remote.preferences);
    state.revision=remote.revision;
    state.baseRevision=remote.revision;
    state.updatedAt=remote.updated_at;
    state.dirty=false;
    state.pendingSaveId=null;
    state.conflict=null;
    state.status='saved';
    state.lastError=null;
    await persist();
    emit();
    try{channel?.postMessage({type:'saved',revision:remote.revision});}catch{}
    return snapshot();
  }

  function findTagIdByName(tags,name){
    const lower=name.toLowerCase();
    for(const [id,existing] of Object.entries(tags)){
      if(existing.toLowerCase()===lower)return id;
    }
    return null;
  }

  return {
    hydrate,
    sync,
    flush,
    discardAndReload,
    snapshot,

    async createTag(rawName,{immediate=true}={}){
      const name=normalizeTagName(rawName);
      return mutate(prefs=>{
        if(findTagIdByName(prefs.tags,name))throw new Error(`Tag "${name}" already exists.`);
        const id='t_'+(globalThis.crypto?.randomUUID?.().slice(0,8)||Math.random().toString(36).slice(2,10));
        prefs.tags[id]=name;
        return {id,name};
      },{immediate});
    },

    async renameTag(tagId,rawName,{immediate=true}={}){
      const name=normalizeTagName(rawName);
      return mutate(prefs=>{
        if(!Object.hasOwn(prefs.tags,tagId))throw new Error('Tag not found.');
        const duplicate=findTagIdByName(prefs.tags,name);
        if(duplicate&&duplicate!==tagId)throw new Error(`Tag "${name}" already exists.`);
        prefs.tags[tagId]=name;
        return {id:tagId,name};
      },{immediate});
    },

    async deleteTag(tagId,{immediate=true}={}){
      return mutate(prefs=>{
        if(!Object.hasOwn(prefs.tags,tagId))return false;
        delete prefs.tags[tagId];
        for(const [classId,ids] of Object.entries(prefs.classTags)){
          const filtered=ids.filter(id=>id!==tagId);
          if(filtered.length)prefs.classTags[classId]=filtered;
          else delete prefs.classTags[classId];
        }
        return true;
      },{immediate});
    },

    async setClassTags(classId,tagNames,{immediate=false}={}){
      if(!classId||typeof classId!=='string')throw new Error('Invalid class ID.');
      if(!Array.isArray(tagNames))throw new Error('Tags must be an array.');
      return mutate(prefs=>{
        const nextIds=[];
        const seen=new Set();
        for(const raw of tagNames){
          const name=normalizeTagName(raw);
          let id=findTagIdByName(prefs.tags,name);
          if(!id){
            id='t_'+(globalThis.crypto?.randomUUID?.().slice(0,8)||Math.random().toString(36).slice(2,10));
            prefs.tags[id]=name;
          }
          if(!seen.has(id)){
            seen.add(id);
            nextIds.push(id);
          }
        }
        if(nextIds.length)prefs.classTags[classId]=nextIds;
        else delete prefs.classTags[classId];
        return nextIds;
      },{immediate});
    },

    async setFavorite(classId,favorite,{immediate=false}={}){
      if(!classId||typeof classId!=='string')throw new Error('Invalid class ID.');
      const nextFav=Boolean(favorite);
      return mutate(prefs=>{
        const set=new Set(prefs.favorites);
        if(nextFav)set.add(classId);
        else set.delete(classId);
        prefs.favorites=[...set];
        return nextFav;
      },{immediate});
    },

    close(){
      closed=true;
      clearTimer();
      try{channel?.close?.();}catch{}
      db.close?.();
    }
  };
}
