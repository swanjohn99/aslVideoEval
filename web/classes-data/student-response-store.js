// Local-first IndexedDB store and revision-based sync client for student
// assignment_response_blobs (written responses, video submissions, quiz checkpoints,
// and published teacher feedback).
import {createIndexedClassStorage,classSyncChannelName} from './workspace-store.js';

const API_PREFIX='/api/classes-data/student/responses';
const stableId=()=>globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2);

// Compare inside the storage update because a newer checkpoint can arrive during a save.
function matchesQuizRequest(record,requestId){
  return record?.pending_quiz?.client_request_id===requestId;
}

async function apiJson(fetchImpl,path,options={}){
  const res=await fetchImpl(path,{
    credentials:'same-origin',
    cache:'no-store',
    ...options,
    headers:{'Content-Type':'application/json',...(options.headers||{})}
  });
  const body=await res.json().catch(()=>({}));
  if(!res.ok){
    const errObj=body?.error&&typeof body.error==='object'?body.error:{message:body?.error||'Request failed'};
    throw Object.assign(new Error(errObj.message||'Student response request failed'),errObj,{status:res.status});
  }
  return body;
}

export function createStudentResponseTransport({fetchImpl=globalThis.fetch}={}){
  return {
    async readRevisions(classId=null,{knownRevision=null}={}){
      const query=classId?'?class_id='+encodeURIComponent(classId):
        '?known_revision='+ (Number.isSafeInteger(knownRevision)&&knownRevision>=0?knownRevision:-1);
      const data=await apiJson(fetchImpl,API_PREFIX+'/revisions'+query,{method:'GET'});
      if(data?.unchanged===true&&Number.isSafeInteger(data.sync_revision)&&data.sync_revision===knownRevision){
        const list=[];
        list.sync_revision=data.sync_revision;
        list.unchanged=true;
        return list;
      }
      if(!Array.isArray(data?.responses))throw Error('Invalid student response revision list');
      const list=data.responses;
      if(Number.isSafeInteger(data.sync_revision)&&data.sync_revision>=0)list.sync_revision=data.sync_revision;
      return list;
    },
    async readResponse(assignmentId){
      const data=await apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignmentId),{method:'GET'});
      return data?.response||null;
    },
    async markStarted({assignment_id,class_id,assignment_version}){
      const data=await apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignment_id)+'/start',{
        method:'POST',
        body:JSON.stringify({class_id,assignment_version})
      });
      return data?.response||null;
    },
    async saveResponse(assignmentId,payload){
      return apiJson(fetchImpl,API_PREFIX+'/'+encodeURIComponent(assignmentId),{
        method:'POST',
        body:JSON.stringify(payload)
      });
    }
  };
}

export function createStudentResponseStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  storage,
  transport=createStudentResponseTransport(),
  channelFactory=typeof globalThis.BroadcastChannel==='function'?name=>new globalThis.BroadcastChannel(name):null
}){
  const namespace={environment:'student-responses',origin,accountId:String(accountId),fixture:'response-blobs',schema:1};
  const db=storage||createIndexedClassStorage(namespace);
  const startedInSession=new Set();
  const listeners=new Set();
  let syncTail=Promise.resolve(),closed=false,channel=null;
  const emitLocal=detail=>{
    for(const listener of [...listeners]){
      try{listener(detail);}catch(error){console.warn('Student response sync listener:',error?.message||error);}
    }
  };
  const emitChange=detail=>{
    if(closed)return;
    const payload={type:'student-responses-changed',...detail};
    emitLocal({...payload,source:'local'});
    try{channel?.postMessage?.(payload);}catch{}
  };
  try{
    channel=channelFactory?.(classSyncChannelName(namespace))||null;
    channel?.unref?.();
    if(channel)channel.onmessage=event=>{
      if(closed||event?.data?.type!=='student-responses-changed')return;
      emitLocal({...event.data,source:'broadcast'});
    };
  }catch{channel=null;}

  async function readRecord(assignmentId){
    const all=await db.readAll();
    return all.classes?.[assignmentId]||null;
  }

  async function writeRecord(assignmentId,updater){
    return db.updateClass(assignmentId,updater);
  }

  async function flushPendingStart(assignmentId){
    const record=await readRecord(assignmentId);
    const pending=record?.pending_start;
    if(!pending||!pending.class_id||!pending.assignment_version)return {flushed:false,record};
    if(record?.server?.started_at){
      const updated=await writeRecord(assignmentId,prev=>({...(prev||{}),pending_start:null}));
      return {flushed:false,record:updated};
    }
    try{
      const row=await transport.markStarted({
        assignment_id:assignmentId,
        class_id:pending.class_id,
        assignment_version:pending.assignment_version
      });
      const updated=await writeRecord(assignmentId,prev=>({
        ...(prev||{}),
        server:row?{...(prev?.server||{}),...row}:(prev?.server||null),
        pending_start:null
      }));
      return {flushed:Boolean(row),record:updated};
    }catch(error){
      // Clear permanently rejected starts (e.g. version mismatch, closed window,
      // or ineligible student) while preserving any local drafts.
      if(error?.status&&error.status<500){
        const updated=await writeRecord(assignmentId,prev=>({...(prev||{}),pending_start:null}));
        return {flushed:false,rejected:true,error,record:updated};
      }
      throw error;
    }
  }

  async function flushPendingQuiz(assignmentId){
    const record=await readRecord(assignmentId);
    const pending=record?.pending_quiz;
    if(!pending||pending.paused||!Array.isArray(pending.answers)||!pending.answers.length)return {flushed:false,record};
    const expected=record?.server?.student_revision??0;
    try{
      const receipt=await transport.saveResponse(assignmentId,{
        class_id:pending.class_id,
        assignment_version:pending.assignment_version,
        expected_student_revision:expected,
        client_request_id:pending.client_request_id,
        patch:{quiz:{answers:pending.answers,completed:Boolean(pending.completed)}}
      });
      const updated=await writeRecord(assignmentId,prev=>{
        // A later checkpoint can finish while this request is in flight.
        if(!prev || prev.server?.student_revision>receipt.student_revision)return prev;
        return {
          ...prev,
          server:{
            ...(prev?.server||{}),
            assignment_id:receipt.assignment_id,
            class_id:receipt.class_id,
            assignment_version:receipt.assignment_version,
            started_at:receipt.started_at,
            submitted_at:receipt.submitted_at,
            student_revision:receipt.student_revision,
            locked:receipt.locked,
            submitted_data:receipt.submitted_data
          },
          pending_start:null,
          pending_quiz:matchesQuizRequest(prev,pending.client_request_id)?null:prev.pending_quiz
        };
      });
      return {flushed:true,record:updated};
    }catch(error){
      // Keep the original identity and answers until the student reviews the conflict.
      if(error?.status&&error.status<500){
        const updated=await writeRecord(assignmentId,prev=>matchesQuizRequest(prev,pending.client_request_id)?
          {...prev,pending_quiz:{...pending,paused:error.code||'REJECTED'}}:prev);
        return {flushed:false,rejected:true,error,record:updated};
      }
      throw error;
    }
  }

  return {
    subscribe(listener){
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    },

    async trackUpload(assignmentId,upload){
      await writeRecord(assignmentId,prev=>({...prev,uploads:[...(prev?.uploads||[]),upload]}));
    },

    async finishUpload(assignmentId,jobId,work){
      await writeRecord(assignmentId,prev=>({...prev,
        uploads:(prev?.uploads||[]).filter(upload=>upload.jobId!==jobId),
        ...(work?{review:[...(prev?.review||[]),work]}:{})}));
      if(work)emitChange({assignmentIds:[assignmentId],reason:'review'});
    },

    async keepForReview(assignmentId,work){
      await writeRecord(assignmentId,prev=>({...prev,review:[...(prev?.review||[]),work]}));
      emitChange({assignmentIds:[assignmentId],reason:'review'});
    },

    async pauseForReview(assignmentId,requestId){
      await writeRecord(assignmentId,prev=>{
        if(!prev?.pending_quiz||!matchesQuizRequest(prev,requestId))return prev;
        return {...prev,pending_quiz:null,review:[...(prev.review||[]),{...prev.pending_quiz,kind:'Quiz'}]};
      });
    },

    async getKnownSyncRevision(){
      const local=await db.readAll();
      const rev=local.meta?.response_sync_revision;
      return Number.isSafeInteger(rev)&&rev>=0?rev:null;
    },

    async hydrate(){
      const raw=await db.readAll();
      return raw.classes||{};
    },

    async getResponse(assignmentId,{refresh=false}={}){
      if(refresh){
        try{
          const previous=await readRecord(assignmentId);
          const remote=await transport.readResponse(assignmentId);
          if(remote){
            await writeRecord(assignmentId,prev=>({...(prev||{}),server:remote,pending_start:remote.started_at?null:(prev?.pending_start??null)}));
            if(JSON.stringify(previous?.server||null)!==JSON.stringify(remote)){
              emitChange({assignmentIds:[assignmentId],reason:'refresh'});
            }
          }
        }catch(error){
          if(error?.status&&error.status<500)throw error;
        }
      }
      return readRecord(assignmentId);
    },

    sync(classId=null){
      // Serialize overlapping focus/navigation syncs; a queued sync can cheaply
      // short-circuit after the preceding sync persists its revision.
      const task=syncTail.then(async()=>{
      const local=await db.readAll();
      const localMap=local.classes||{};
      const knownRevision=classId?null:local.meta?.response_sync_revision;
      const remoteList=await transport.readRevisions(classId,{knownRevision});
      if(!Array.isArray(remoteList))throw Error('Invalid student response revision list');
      let changed=false,complete=true;
      const changedIds=new Set();
      const rejected=[];

      for(const meta of remoteList){
        const existing=localMap[meta.assignment_id]?.server;
        const upToDate=existing&&
          existing.student_revision===meta.student_revision&&
          (meta.published_feedback_revision===undefined
            ? existing.teacher_revision===meta.teacher_revision
            : existing.published_feedback_revision===meta.published_feedback_revision)&&
          existing.class_id===meta.class_id&&
          (existing.started_at??null)===(meta.started_at??null)&&
          (existing.submitted_at??null)===(meta.submitted_at??null)&&
          (existing.published_at??null)===(meta.published_at??null)&&
          Boolean(existing.locked)===Boolean(meta.locked)&&
          existing.assignment_version===meta.assignment_version;
        if(upToDate){
          if(meta.started_at&&localMap[meta.assignment_id]?.pending_start){
            await writeRecord(meta.assignment_id,prev=>({...(prev||{}),pending_start:null}));
          }
          continue;
        }
        const full=await transport.readResponse(meta.assignment_id);
        if(full){
          await writeRecord(meta.assignment_id,prev=>({...(prev||{}),server:full,pending_start:full.started_at?null:(prev?.pending_start??null)}));
          changed=true;
          changedIds.add(meta.assignment_id);
        }else{
          // The list changed concurrently, or the blob could not be retrieved.
          // Do not acknowledge the revision; retry next sync.
          complete=false;
        }
      }

      if(!classId&&complete&&!remoteList.unchanged){
        // Clear locally cached server snapshots when an assignment response was
        // permanently deleted on the server, while keeping unsent written drafts
        // and unstarted offline pending_start/pending_quiz items for flush below.
        const remoteIds=new Set(remoteList.map(meta=>meta.assignment_id));
        const pruneMap=(await db.readAll()).classes||{};
        for(const [assignmentId,record] of Object.entries(pruneMap)){
          if(remoteIds.has(assignmentId))continue;
          if(record?.server){
            await writeRecord(assignmentId,prev=>{
              if(!prev)return null;
              const {server,...localWork}=prev;
              return Object.keys(localWork).length?localWork:null;
            });
            changed=true;
            changedIds.add(assignmentId);
          }
        }
        if(Number.isSafeInteger(remoteList.sync_revision)&&remoteList.sync_revision>=0){
          await db.updateMeta(meta=>({...meta,response_sync_revision:remoteList.sync_revision}));
        }
      }

      // Flush any offline start signals queued locally before flushing quiz checkpoints.
      const latestMap=(await db.readAll()).classes||{};
      for(const [assignmentId,record] of Object.entries(latestMap)){
        if(record?.pending_start&&(!classId||record.pending_start.class_id===classId)){
          try{
            const res=await flushPendingStart(assignmentId);
            if(res.flushed){changed=true;changedIds.add(assignmentId);}
            else if(res.rejected){changed=true;changedIds.add(assignmentId);rejected.push({assignment_id:assignmentId,error:res.error});}
          }catch{}
        }
        if(record?.pending_quiz?.answers?.length&&(!classId||record.pending_quiz.class_id===classId)){
          try{
            const res=await flushPendingQuiz(assignmentId);
            if(res.flushed){changed=true;changedIds.add(assignmentId);}
            else if(res.rejected){changed=true;changedIds.add(assignmentId);rejected.push({assignment_id:assignmentId,error:res.error});}
          }catch{}
        }
      }

      const resultMap=(await db.readAll()).classes||{};
      if(changed&&changedIds.size){
        emitChange({assignmentIds:[...changedIds],reason:'sync'});
      }
      return {responses:resultMap,changed,rejected};
      });
      syncTail=task.catch(()=>{});
      return task;
    },

    async markStarted({assignment_id,class_id,assignment_version}){
      if(!assignment_id||!class_id||!assignment_version)return null;
      const key=`${assignment_id}:${assignment_version}`;
      const existing=await readRecord(assignment_id);
      if(existing?.server?.started_at)return existing.server;
      if(startedInSession.has(key))return existing?.server||null;
      startedInSession.add(key);
      try{
        const row=await transport.markStarted({assignment_id,class_id,assignment_version});
        if(row){
          await writeRecord(assignment_id,prev=>({
            ...(prev||{}),
            server:{...(prev?.server||{}),...row},
            pending_start:null
          }));
          emitChange({assignmentIds:[assignment_id],reason:'mutation'});
        }
        return row;
      }catch(error){
        startedInSession.delete(key);
        // Offline or transient 5xx: persist pending_start in IndexedDB so sync()
        // flushes it automatically upon reconnect.
        if(!error?.status||error.status>=500){
          await writeRecord(assignment_id,prev=>{
            if(prev?.server?.started_at)return prev;
            return {
              ...(prev||{}),
              pending_start:{
                class_id,
                assignment_version,
                started_at:prev?.pending_start?.started_at||Date.now()
              }
            };
          });
          return null;
        }
        throw error;
      }
    },

    async submitWritten({assignment_id,class_id,assignment_version,text,expected_student_revision=null,client_request_id=stableId()}){
      const record=await readRecord(assignment_id);
      const expected=expected_student_revision!==null?expected_student_revision:(record?.server?.student_revision??0);
      const receipt=await transport.saveResponse(assignment_id,{
        class_id,
        assignment_version,
        expected_student_revision:expected,
        client_request_id,
        patch:{written:{text}}
      });
      await writeRecord(assignment_id,prev=>({
        ...(prev||{}),
        server:{
          ...(prev?.server||{}),
          assignment_id:receipt.assignment_id,
          class_id:receipt.class_id,
          assignment_version:receipt.assignment_version,
          started_at:receipt.started_at,
          submitted_at:receipt.submitted_at,
          student_revision:receipt.student_revision,
          locked:receipt.locked,
          submitted_data:receipt.submitted_data
        },
        pending_start:null
      }));
      emitChange({assignmentIds:[assignment_id],reason:'mutation'});
      return receipt;
    },

    async submitVideo({assignment_id,class_id,assignment_version,asset_id,recording_source='uploaded',expected_student_revision=null,client_request_id=stableId()}){
      const record=await readRecord(assignment_id);
      const expected=expected_student_revision!==null?expected_student_revision:(record?.server?.student_revision??0);
      const receipt=await transport.saveResponse(assignment_id,{
        class_id,
        assignment_version,
        expected_student_revision:expected,
        client_request_id,
        patch:{video:{asset_id,recording_source}}
      });
      await writeRecord(assignment_id,prev=>({
        ...(prev||{}),
        server:{
          ...(prev?.server||{}),
          assignment_id:receipt.assignment_id,
          class_id:receipt.class_id,
          assignment_version:receipt.assignment_version,
          started_at:receipt.started_at,
          submitted_at:receipt.submitted_at,
          student_revision:receipt.student_revision,
          locked:receipt.locked,
          submitted_data:receipt.submitted_data
        },
        pending_start:null
      }));
      emitChange({assignmentIds:[assignment_id],reason:'mutation'});
      return receipt;
    },

    async submitQuizCheckpoint({assignment_id,class_id,assignment_version,question_id,answer,completed=false,answered_at=Date.now()}){
      // Save locally first so offline quiz checkpoints lock and unlock the next segment immediately.
      await writeRecord(assignment_id,prev=>{
        if(prev?.pending_quiz&&(prev.pending_quiz.paused||prev.pending_quiz.assignment_version!==assignment_version))
          throw Error('Your earlier answers are saved. Contact your teacher and review your saved work first.');
        const existingPending=prev?.pending_quiz?.answers||[];
        const nextPending=existingPending.some(a=>a.question_id===question_id)
          ?existingPending
          :[...existingPending,{question_id,answer:String(answer).trim(),answered_at}];
        return {
          ...(prev||{}),
          pending_quiz:{
            class_id,
            assignment_version,
            client_request_id:stableId(),
            answers:nextPending,
            completed:Boolean(completed||prev?.pending_quiz?.completed)
          }
        };
      });
      try{
        const flushed=await flushPendingQuiz(assignment_id);
        if(flushed?.rejected)throw flushed.error;
        emitChange({assignmentIds:[assignment_id],reason:'mutation'});
        return {synced:true,record:await readRecord(assignment_id)};
      }catch(error){
        // Keep local locked answer if offline or transient 5xx; surface 4xx conflicts.
        if(error?.status&&error.status<500)throw error;
        emitChange({assignmentIds:[assignment_id],reason:'mutation'});
        return {synced:false,offline:true,record:await readRecord(assignment_id)};
      }
    },

    close(){
      if(closed)return;
      closed=true;
      listeners.clear();
      channel?.close?.();
      db.close?.();
    }
  };
}
