// Shared, account-scoped Studio discussion synchronization for tabs and media worker.
// Classes instructional content stays in the class store, never in this cache.
import {createIndexedClassStorage,createMemoryClassStorage,classSyncChannelName} from './workspace-store.js';

const targetOf=path=>{
  const url=new URL(path,'http://local');
  const match=/^\/api\/classes-data\/lessons\/([^/]+)\/(.+)$/.exec(url.pathname);
  if(!match)return null;
  return {lesson:decodeURIComponent(match[1]),suffix:match[2],classId:url.searchParams.get('class_id'),private:url.searchParams.get('private')==='1'};
};
const keyOf=(lesson,classId)=>JSON.stringify([classId,lesson]);
const threadMap=state=>new Map((state?.student_threads||[]).map(t=>[t.student_id,t]));
const sameThread=(a,b)=>a&&a.student_revision===b.student_revision&&a.teacher_revision===b.teacher_revision;
const accessError=e=>[401,403,404].includes(e?.status);
const offlineError=e=>e instanceof TypeError&&!e.status;
const stateMatches=(state,meta)=>state&&state.comments_private===meta.comments_private;
const validMeta=meta=>Array.isArray(meta?.student_revisions)&&Number.isSafeInteger(meta.teacher_revision)&&typeof meta.comments_private==='boolean';

export function createCommentController({accountId,isTeacher,request,storage,origin=globalThis.location?.origin||'http://localhost',channelFactory=typeof BroadcastChannel==='function'?name=>new BroadcastChannel(name):null,locks=globalThis.navigator?.locks,online=()=>globalThis.navigator?.onLine!==false}){
  if(!accountId)throw Error('Authenticated comment scope required');
  const namespace={environment:'studio-comments',origin,accountId:String(accountId),fixture:isTeacher?'teacher':'student',schema:1};
  const db=storage||(globalThis.indexedDB?createIndexedClassStorage(namespace):createMemoryClassStorage());
  const channel=channelFactory?.(classSyncChannelName(namespace));
  const subscribers=new Set(),tails=new Map(),verified=new Map(),inFlight=new Map();
  let closed=false;
  const notify=key=>{if(!closed)channel?.postMessage({key});};
  if(channel)channel.onmessage=({data})=>{if(!closed&&typeof data?.key==='string'){verified.delete(data.key);for(const fn of subscribers)fn(data.key);}};
  function serialized(key,fn){
    const previous=tails.get(key)||Promise.resolve();
    const task=previous.catch(()=>{}).then(()=>{
      if(closed)throw Error('Comment controller closed');
      return locks?.request?locks.request(classSyncChannelName(namespace)+':'+key,fn):fn();
    });
    tails.set(key,task);
    void task.finally(()=>{if(tails.get(key)===task)tails.delete(key);}).catch(()=>{});
    return task;
  }
  const read=key=>db.readClass(key);
  const put=(key,state)=>db.updateClass(key,()=>state);
  async function synchronize(path,key,{local=false,force=false,manifest=null}={}){
    let cached=await read(key);
    const target=targetOf(path);
    // A private assignment must never hydrate an older public scope.
    if(target.private&&cached&&!cached.comments_private){await put(key,null);cached=null;}
    if(local&&cached)return {state:cached,changed:false};
    const hasManifest=Boolean(manifest&&validMeta(manifest)&&manifest.lesson_id===target.lesson&&manifest.class_id===target.classId);
    if(!force&&!hasManifest&&isTeacher&&cached&&Date.now()-(verified.get(key)||0)<5000)return {state:cached,changed:false};
    if(!online()&&!hasManifest&&cached)return {state:cached,changed:false};
    const query=path.indexOf('?');
    const revisionPath=path.slice(0,query)+'/revisions'+path.slice(query);
    // Cold load takes one request. Warm load reads metadata (or uses sync manifest) before any BLOB.
    try{
      if(!cached){
        const state=await request(path);
        await put(key,state);
        verified.set(key,Date.now());
        return {state,changed:true};
      }
      const meta=hasManifest?manifest:await request(revisionPath);
      if(!validMeta(meta))throw Error('Invalid comment revision metadata');
      if(!stateMatches(cached,meta)){
        // Never render the formerly public dataset after a private scope change.
        await put(key,null);
        cached=null;
        const state=await request(path);
        await put(key,state);
        verified.set(key,Date.now());
        return {state,changed:true};
      }
      const old=threadMap(cached);
      const changedIds=meta.student_revisions.filter(t=>!sameThread(old.get(t.student_id),t)).map(t=>t.student_id);
      const teacherChanged=cached.teacher_revision!==meta.teacher_revision;
      const lockChanged=Boolean(cached.locked)!==Boolean(meta.locked);
      const removedThreads=(cached.student_threads||[]).length!==meta.student_revisions.length||
        meta.student_revisions.some(t=>!old.has(t.student_id));
      const reviewChanged=isTeacher&&meta.student_revisions.some(t=>{
        const prev=old.get(t.student_id);
        return prev&&(prev.reviewed_at??null)!==(t.reviewed_at??null);
      });
      const anyChanged=lockChanged||teacherChanged||changedIds.length>0||removedThreads||reviewChanged;
      if(!anyChanged){
        verified.set(key,Date.now());
        return {state:cached,changed:false};
      }
      let state=cached;
      if(changedIds.length||teacherChanged){
        if(changedIds.length>50){
          state=await request(path);
          await put(key,state);
          verified.set(key,Date.now());
          return {state,changed:true};
        }
        const partial=await request(path+'&teacher='+(teacherChanged?'1':'0')+'&student_ids='+encodeURIComponent(changedIds.join(',')));
        if(!stateMatches(partial,meta)||partial.teacher_revision!==meta.teacher_revision){
          await put(key,null);
          cached=null;
          state=await request(path);
          await put(key,state);
          verified.set(key,Date.now());
          return {state,changed:true};
        }
        const downloaded=threadMap(partial);
        // A concurrent change may race the manifest. Never label stale data with
        // the new revision or silently retain a missing changed thread.
        if(changedIds.some(id=>!downloaded.has(id))||
           meta.student_revisions.some(t=>downloaded.has(t.student_id)&&!sameThread(downloaded.get(t.student_id),t))){
          state=await request(path);
          await put(key,state);
          verified.set(key,Date.now());
          return {state,changed:true};
        }
        for(const [id,t] of downloaded)old.set(id,t);
        state={...cached,teacher_revision:partial.teacher_revision,
          ...(teacherChanged?{teacher_comments:partial.teacher_comments,teacher_id:partial.teacher_id,teacher_name:partial.teacher_name}:{})};
      }
      state={...state,locked:Boolean(meta.locked),student_threads:meta.student_revisions.map(t=>{
        const record=old.get(t.student_id);
        return {...record,...(isTeacher?{reviewed_at:t.reviewed_at??null}:{})};
      })};
      await put(key,state);
      verified.set(key,Date.now());
      return {state,changed:true};
    }catch(e){
      verified.delete(key);
      if(accessError(e)){await put(key,null);if(cached)notify(key);}
      if(!cached)e.cacheInvalidated=true;
      // Only a network failure permits the existing offline-access behavior.
      else if(offlineError(e)&&cached&&(await read(key)))return {state:cached,changed:false};
      throw e;
    }
  }
  function runSync(path,options={}){
    const target=targetOf(path);
    if(!target?.classId||target.suffix!=='comments')throw Error('Invalid comment destination');
    const key=keyOf(target.lesson,target.classId);
    const hasManifest=Boolean(options.manifest&&validMeta(options.manifest));
    if(hasManifest)return serialized(key,()=>synchronize(path,key,options));
    const flightKey=JSON.stringify([path,Boolean(options.local),Boolean(options.force)]);
    if(inFlight.has(flightKey))return inFlight.get(flightKey);
    const task=serialized(key,()=>synchronize(path,key,options));
    inFlight.set(flightKey,task);
    void task.finally(()=>{if(inFlight.get(flightKey)===task)inFlight.delete(flightKey);}).catch(()=>{});
    return task;
  }
  function load(path,options={}){
    return runSync(path,options).then(res=>res.state);
  }
  function sync(path,options={}){
    return runSync(path,options);
  }
  async function applyAck(key,target,body,ack){
    if(ack.replayed){verified.delete(key);await put(key,null);return;}
    await db.updateClass(key,current=>{
      if(!current)return null;
      const next=structuredClone(current);
      if(target.suffix==='teacher-comments'){
        if(next.teacher_revision!==body.expected_revision||!Array.isArray(ack.comments)||ack.comments_private!==next.comments_private)return null;
        next.teacher_comments=ack.comments;next.teacher_revision=ack.revision;return next;
      }
      const match=/^student-comments\/([^/]+)\/(replies|review|evaluations)$/.exec(target.suffix);
      const studentId=match?decodeURIComponent(match[1]):String(accountId);
      let thread=next.student_threads.find(t=>t.student_id===studentId);
      if(target.suffix==='student-comments'){
        if((thread?.student_revision||0)!==body.expected_student_revision||!Array.isArray(ack.comments))return null;
        if(!thread){thread={student_id:studentId,student_revision:0,teacher_revision:0,comments:[],teacher_replies:[]};next.student_threads.push(thread);}
        thread.comments=ack.comments;thread.student_revision=ack.student_revision;
      }else if(match?.[2]==='replies'){
        if(!thread||thread.teacher_revision!==body.expected_teacher_revision||!Array.isArray(ack.replies))return null;
        thread.teacher_replies=ack.replies;thread.teacher_revision=ack.teacher_revision;
      }else if(match?.[2]==='evaluations'){
        if(!thread||thread.teacher_revision!==body.expected_teacher_revision||!Array.isArray(ack.teacher_evaluations))return null;
        thread.teacher_evaluations=ack.teacher_evaluations;thread.teacher_revision=ack.teacher_revision;
      }else if(match?.[2]==='review'){
        if(!thread||thread.student_revision!==body.expected_student_revision)return null;
        thread.reviewed_at=ack.reviewed_at;
      }
      return next;
    });
  }
  async function send(path,options={}){
    const target=targetOf(path);
    if(!target)return request(path,options);
    if(target.suffix==='comments'&&(!options.method||options.method==='GET'))return load(path);
    if(options.method!=='POST'||!(/^(teacher-comments|student-comments|student-comments\/[^/]+\/(replies|review|evaluations))$/.test(target.suffix)))return request(path,options);
    const body=JSON.parse(options.body),key=keyOf(target.lesson,body.class_id);
    return serialized(key,async()=>{
      let ack;
      try{ack=await request(path,options);}
      catch(e){if(accessError(e)||e.status===409){verified.delete(key);await put(key,null);notify(key);}throw e;}
      verified.delete(key);
      await applyAck(key,target,body,ack);
      notify(key);
      return ack;
    });
  }
  return {load,sync,request:send,
    subscribe(fn){subscribers.add(fn);return ()=>subscribers.delete(fn);},
    matches(path,key){const t=targetOf(path);return Boolean(t&&keyOf(t.lesson,t.classId)===key);},
    invalidate(path){const t=targetOf(path);if(!t?.classId)return Promise.resolve();const key=keyOf(t.lesson,t.classId);verified.delete(key);return serialized(key,()=>put(key,null));},
    close(){closed=true;subscribers.clear();channel?.close();db.close();}
  };
}
