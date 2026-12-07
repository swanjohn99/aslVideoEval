// Local-first IndexedDB store and revision-based sync client for student
// assignment_response_blobs (written responses, video submissions, quiz checkpoints,
// and published teacher feedback).
import {createIndexedClassStorage} from './workspace-store.js';

const API_PREFIX='/api/classes-data/student/responses';
const stableId=()=>globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2);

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
    async readRevisions(classId=null){
      const query=classId?'?class_id='+encodeURIComponent(classId):'';
      const data=await apiJson(fetchImpl,API_PREFIX+'/revisions'+query,{method:'GET'});
      return Array.isArray(data?.responses)?data.responses:[];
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
  transport=createStudentResponseTransport()
}){
  const db=storage||createIndexedClassStorage(
    {environment:'student-responses',origin,accountId:String(accountId),fixture:'response-blobs',schema:1}
  );
  const startedInSession=new Set();

  async function readRecord(assignmentId){
    const all=await db.readAll();
    return all.classes?.[assignmentId]||null;
  }

  async function writeRecord(assignmentId,updater){
    return db.updateClass(assignmentId,updater);
  }

  async function flushPendingQuiz(assignmentId){
    const record=await readRecord(assignmentId);
    const pending=record?.pending_quiz;
    if(!pending||!Array.isArray(pending.answers)||!pending.answers.length)return record;
    const expected=record?.server?.student_revision??0;
    const receipt=await transport.saveResponse(assignmentId,{
      class_id:pending.class_id,
      assignment_version:pending.assignment_version,
      expected_student_revision:expected,
      client_request_id:pending.client_request_id,
      patch:{quiz:{answers:pending.answers,completed:Boolean(pending.completed)}}
    });
    return writeRecord(assignmentId,prev=>({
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
      pending_quiz:null
    }));
  }

  return {
    async hydrate(){
      const raw=await db.readAll();
      return raw.classes||{};
    },

    async getResponse(assignmentId,{refresh=false}={}){
      if(refresh){
        try{
          const remote=await transport.readResponse(assignmentId);
          if(remote){
            await writeRecord(assignmentId,prev=>({...(prev||{}),server:remote}));
          }
        }catch(error){
          if(error?.status&&error.status<500)throw error;
        }
      }
      return readRecord(assignmentId);
    },

    async sync(classId=null){
      const local=await db.readAll();
      const localMap=local.classes||{};
      const remoteList=await transport.readRevisions(classId);
      let changed=false;

      for(const meta of remoteList){
        const existing=localMap[meta.assignment_id]?.server;
        const upToDate=existing&&
          existing.student_revision===meta.student_revision&&
          existing.teacher_revision===meta.teacher_revision&&
          (existing.published_at??null)===(meta.published_at??null)&&
          Boolean(existing.locked)===Boolean(meta.locked)&&
          existing.assignment_version===meta.assignment_version;
        if(upToDate)continue;
        const full=await transport.readResponse(meta.assignment_id);
        if(full){
          await writeRecord(meta.assignment_id,prev=>({...(prev||{}),server:full}));
          changed=true;
        }
      }

      // Attempt to flush any offline quiz answers queued locally.
      for(const [assignmentId,record] of Object.entries(localMap)){
        if(record?.pending_quiz?.answers?.length){
          try{await flushPendingQuiz(assignmentId);changed=true;}catch{}
        }
      }

      return {responses:(await db.readAll()).classes||{},changed};
    },

    async markStarted({assignment_id,class_id,assignment_version}){
      if(!assignment_id||!class_id||!assignment_version)return null;
      const key=`${assignment_id}:${assignment_version}`;
      const existing=await readRecord(assignment_id);
      if(startedInSession.has(key)||existing?.server?.started_at)return existing?.server||null;
      startedInSession.add(key);
      try{
        const row=await transport.markStarted({assignment_id,class_id,assignment_version});
        if(row){
          await writeRecord(assignment_id,prev=>({
            ...(prev||{}),
            server:{...(prev?.server||{}),...row}
          }));
        }
        return row;
      }catch(error){
        startedInSession.delete(key);
        // Offline start is tolerated for ordinary/quiz assignments; it will be
        // recorded when the student reconnects or submits.
        if(!error?.status)return null;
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
        }
      }));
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
        }
      }));
      return receipt;
    },

    async submitQuizCheckpoint({assignment_id,class_id,assignment_version,question_id,answer,completed=false,answered_at=Date.now()}){
      // Save locally first so offline quiz checkpoints lock and unlock the next segment immediately.
      await writeRecord(assignment_id,prev=>{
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
        await flushPendingQuiz(assignment_id);
        return {synced:true,record:await readRecord(assignment_id)};
      }catch(error){
        // Keep local locked answer if offline or transient 5xx; surface 4xx conflicts.
        if(error?.status&&error.status<500)throw error;
        return {synced:false,offline:true,record:await readRecord(assignment_id)};
      }
    },

    close(){
      db.close?.();
    }
  };
}
