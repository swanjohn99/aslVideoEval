import {workspaceFetch} from '../studio-connectivity.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

const api='/api/classes-data';

async function response(path,options={}){
  const r=await workspaceFetch(api+path,{credentials:'same-origin',cache:'no-store',...options});
  if(!r.ok){
    const e=(await r.json().catch(()=>({}))).error||{};
    throw Object.assign(Error(e.message||'Classes request failed'),e,{status:r.status});
  }
  return r;
}

export async function request(path,options={}){return (await response(path,options)).json();}

// A workspace can serialize a burst of decodes through one module worker.
export function createLibraryDecoder(){
  const session={worker:null};
  let tail=Promise.resolve(),idle;
  return bytes=>{
    const result=tail.then(()=>{
      clearTimeout(idle);
      return inWorker({operation:'decodeLibraryEntry',bytes},[],session);
    });
    tail=result.then(release,release);
    return result;
  };
  function release(){
    idle=setTimeout(()=>{session.worker?.terminate();session.worker=null;},5000);
    /** @type {any} */ (idle)?.unref?.();
  }
}

const defaultWorkerSession={worker:null,url:null};
let defaultWorkerTail=Promise.resolve(),defaultWorkerIdle;

function runInWorker(message,transfer=[],session=null){
  return new Promise((resolve,reject)=>{
    const url=globalThis.location?.pathname.startsWith('/library')
      ?new URL('../library-compression-worker.js',import.meta.url)
      :new URL('./workspace-compression-worker.js',import.meta.url);
    if(session?.worker&&session.url&&session.url!==url.href){
      session.worker.terminate();
      session.worker=null;
      session.url=null;
    }
    const worker=session?.worker||new Worker(url,{type:'module'});
    const finish=(fn,value)=>{
      if(session&&fn===resolve){session.worker=worker;session.url=url.href;}
      else{worker.terminate();if(session){session.worker=null;session.url=null;}}
      fn(value);
    };
    worker.onmessage=({data})=>data.error?finish(reject,Object.assign(Error(data.error.message),{code:data.error.code,status:data.error.status})):finish(resolve,data.result);
    worker.onerror=()=>finish(reject,Error('Workspace compression worker failed'));
    worker.onmessageerror=()=>finish(reject,Error('Invalid compression worker response'));
    try{worker.postMessage(message,transfer);}catch(e){finish(reject,e);}
  });
}

export function inWorker(message,transfer=[],session=null){
  if(session)return runInWorker(message,transfer,session);
  const result=defaultWorkerTail.then(()=>{
    clearTimeout(defaultWorkerIdle);
    return runInWorker(message,transfer,defaultWorkerSession);
  });
  const release=()=>{
    defaultWorkerIdle=setTimeout(()=>{
      defaultWorkerSession.worker?.terminate();
      defaultWorkerSession.worker=null;
      defaultWorkerSession.url=null;
    },5000);
    /** @type {any} */ (defaultWorkerIdle)?.unref?.();
  };
  defaultWorkerTail=result.then(release,release);
  return result;
}

export async function prepareClassSave(record,now=Date.now()) {
  const base_revision=record.revision;
  const save_id=crypto.randomUUID();
  if(record.marked_for_deletion){
    return {class_id:record.class_id,base_revision,save_id,action:'delete'};
  }
  const {teacher_bytes,student_bytes,active,student_asset_ids,student_asset_signature}=await inWorker({operation:'encodeClass',course:record.working,now});
  return {class_id:record.class_id,base_revision,save_id,action:'save',active,teacher_bytes,student_bytes,student_asset_ids:student_asset_ids||[],student_asset_signature};
}

const validRevision=value=>Number.isSafeInteger(value)&&value>=0;

export async function readParticipation(classId,ids){
  return (await response('/teacher/classes/'+encodeURIComponent(classId)+'/participation',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids})
  })).json();
}

export function createPreviewTransport(){
  return {
    readParticipation,
    async readServerTime(){
      const r=await workspaceFetch('/api/release',{cache:'no-store',credentials:'same-origin'});
      if(!r.ok)throw Error('Could not verify server time. Try again or work offline.');
      const {server_now}=await r.json();
      if(!Number.isSafeInteger(server_now)||server_now<=0)throw Error('Server time unavailable. Refresh to update ClipResponse.');
      return server_now;
    },
    async readRevisions({active}={}){
      const suffix=active===1?'?active=1':active===0?'?active=0':'';
      const data=await request('/teacher/classes/revisions'+suffix);
      if(!Array.isArray(data?.classes))throw Error('Invalid class revision metadata');
      const list=data.classes.map(item=>{
        if(typeof item?.class_id!=='string'||!validRevision(item.revision))throw Error('Invalid class revision entry');
        return {
          class_id:item.class_id,
          active:item.active===0?0:1,
          revision:item.revision,
          student_revision:validRevision(item.student_revision)?item.student_revision:0,
          updated_at:item.updated_at??null,
          member_count:validRevision(item.member_count)?item.member_count:0,
          ...(item.activity&&typeof item.activity==='object'?{activity:item.activity}:{}),
          ...(item.assignment_access&&typeof item.assignment_access==='object'?{assignment_access:item.assignment_access}:{})
        };
      });
      if(validRevision(data.library_revision))list.library_revision=data.library_revision;
      if(validRevision(data.assets_revision))list.assets_revision=data.assets_revision;
      if(validRevision(data.inactive_classes_revision))list.inactive_classes_revision=data.inactive_classes_revision;
      return list;
    },
    async readActivity({activeOnly=false}={}){
      const data=await request('/teacher/activity'+(activeOnly?'?active=1':''));
      return data?.classes&&typeof data.classes==='object'?data.classes:{};
    },
    async readClass(classId){
      const res=await workspaceFetch(api+'/teacher/classes/'+encodeURIComponent(classId),{credentials:'same-origin',cache:'no-store'});
      if(res.status===404)return null;
      if(!res.ok){
        const e=(await res.json().catch(()=>({}))).error||{};
        throw Object.assign(Error(e.message||'Classes class load failed'),e,{status:res.status});
      }
      const revision=Number(res.headers.get('X-Class-Revision'));
      const active=Number(res.headers.get('X-Class-Active')??'1');
      const student_revision=Number(res.headers.get('X-Student-Revision')??'0');
      if(!res.headers.has('X-Class-Revision')||!validRevision(revision)||revision<1)throw Error('Invalid class revision');
      const bytes=await readBounded(res.body,MAX_PART_SIZE);
      const course=await inWorker({operation:'decodeClass',bytes},[bytes.buffer]);
      if(course.id!==classId)throw Error('Downloaded class ID mismatch');
      return {class_id:classId,active:active===0?0:1,revision,student_revision:validRevision(student_revision)?student_revision:0,course:{...course,revision}};
    },
    async readInvitation(classId){
      return request('/teacher/classes/'+encodeURIComponent(classId)+'/invitation');
    },
    async readMembers(classId){
      return request('/teacher/classes/'+encodeURIComponent(classId)+'/members');
    },
    async removeMembers(classId,selection){
      const payload=Array.isArray(selection)
        ? {membership_ids:selection}
        : {
            ...(Array.isArray(selection?.membership_ids)?{membership_ids:selection.membership_ids}:{}),
            ...(Array.isArray(selection?.user_ids)?{user_ids:selection.user_ids}:{})
          };
      return (await response('/teacher/classes/'+encodeURIComponent(classId)+'/members',{
        method:'DELETE',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(payload)
      })).json();
    },
    async restoreMembers(classId,userIds){
      return (await response('/teacher/classes/'+encodeURIComponent(classId)+'/members/restore',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({user_ids:userIds})
      })).json();
    },
    async readAssignmentAccess(classId,assignmentId){
      return request('/teacher/classes/'+encodeURIComponent(classId)+'/assignments/'+encodeURIComponent(assignmentId)+'/access');
    },
    async updateAssignmentAccess(classId,assignmentId,body){
      return (await response('/teacher/classes/'+encodeURIComponent(classId)+'/assignments/'+encodeURIComponent(assignmentId)+'/access',{
        method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body)
      })).json();
    },
    async readAssignmentAccommodations(classId,assignmentId){
      return request('/teacher/classes/'+encodeURIComponent(classId)+'/assignments/'+encodeURIComponent(assignmentId)+'/accommodations');
    },
    async saveAssignmentAccommodation(classId,assignmentId,userId,body){
      return (await response('/teacher/classes/'+encodeURIComponent(classId)+'/assignments/'+encodeURIComponent(assignmentId)+'/accommodations/'+encodeURIComponent(userId),{
        method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body)
      })).json();
    },
    async commitClass(req){
      const path='/teacher/classes/'+encodeURIComponent(req.class_id);
      if(req.action==='delete'){
        return (await response(path,{
          method:'DELETE',
          headers:{'X-Base-Revision':String(req.base_revision),'X-Save-Id':req.save_id}
        })).json();
      }
      return (await response(path,classSaveOptions(req))).json();
    }
  };
}

// Studio may retry a frozen Classes outbox, including its access operation tail.
export function classSaveOptions(req){
  const studentLen=req.student_bytes?req.student_bytes.byteLength:0;
  const assetIds=Array.isArray(req.student_asset_ids)&&req.student_asset_ids.length?req.student_asset_ids:null;
  const assetBytes=assetIds?new TextEncoder().encode(JSON.stringify(assetIds)):null;
  const parts=[req.teacher_bytes];
  if(studentLen)parts.push(req.student_bytes);
  if(assetBytes)parts.push(assetBytes);
  const sync=req.sync_ops?new TextEncoder().encode(JSON.stringify(req.sync_ops)):null;
  if(sync)parts.push(sync);
  return {
    method:'POST',
    headers:{
      'Content-Type':'application/octet-stream',
      'X-Base-Revision':String(req.base_revision),
      'X-Save-Id':req.save_id,
      'X-Class-Active':String(req.active===0?0:1),
      'X-Teacher-Byte-Length':String(req.teacher_bytes.byteLength),
      'X-Student-Byte-Length':String(studentLen),
      ...(sync?{'X-Sync-Ops-Byte-Length':String(sync.byteLength)}:{}),
      ...(assetBytes?{'X-Student-Assets-Byte-Length':String(assetBytes.byteLength)}:{}),
      ...(req.student_asset_signature?{'X-Student-Assets-Signature':req.student_asset_signature}:{})
    },
    body:new Blob(parts)
  };
}
